import { createLogger } from '@conversation-engine/logger';
import { KnowledgePipeline, WebsiteCrawler } from '@conversation-engine/knowledge-pipeline';
import { KnowledgeAdminStore } from './knowledge-admin-store';

const logger = createLogger('knowledge-worker');

export interface KnowledgeWorkerConfig {
  pollIntervalMs: number;
  maxConcurrency: number;
  /** Lease for a claimed document: intermediate statuses older than
   *  this are reclaimed to 'queued' (crash/deploy mid-processing). */
  staleProcessingMs: number;
}

const DEFAULT_CONFIG: KnowledgeWorkerConfig = {
  pollIntervalMs: 5000,
  maxConcurrency: 3,
  staleProcessingMs: 30 * 60 * 1000,
};

const INTERMEDIATE_STATUSES = ['processing', 'parsing', 'normalizing', 'chunking', 'embedding', 'indexed'];

export class KnowledgeWorker {
  private pipeline: KnowledgePipeline;
  private adminStore: KnowledgeAdminStore;
  private config: KnowledgeWorkerConfig;
  private activeJobs = 0;
  /** Ops 0753 job-level wedge visibility: documentId -> dispatch
   *  time. Recorded at claim/dispatch ONLY — a poll (incl. the
   *  saturated heartbeat) must never refresh it, or a hung
   *  processItem would mask itself forever behind a fresh poll
   *  tick (ops-0653 covers the loop; this covers the job). The
   *  stale-lease reclaim below already skips in-flight rows, so a
   *  wedged job otherwise holds its slot invisibly. */
  private inFlight = new Map<string, number>();
  private running = false;
  /** Ops 0653 heartbeat: seeded at start(), then set only when a
   *  poll completes — a throwing poll records nothing so the
   *  failure ages into stale in /api/health instead of masking. */
  private lastTickAtMs: number | null = null;
  /** Ops 0753: set only when a job actually settles (success or
   *  failure — processItem catches internally, so settle means the
   *  slot freed). A wedged job records no completion. */
  private lastJobCompletedAtMs: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private contentStore = new Map<string, { content: Buffer | string; chunkingConfig?: any; embeddingConfig?: any }>();

  constructor(
    pipeline: KnowledgePipeline,
    adminStore: KnowledgeAdminStore,
    config?: Partial<KnowledgeWorkerConfig>,
  ) {
    this.pipeline = pipeline;
    this.adminStore = adminStore;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  registerContent(documentId: string, content: Buffer | string, chunkingConfig?: any, embeddingConfig?: any): void {
    this.contentStore.set(documentId, { content, chunkingConfig, embeddingConfig });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTickAtMs = Date.now(); // seed: a first poll that throws still ages into stale
    logger.info({ pollIntervalMs: this.config.pollIntervalMs, maxConcurrency: this.config.maxConcurrency }, 'Knowledge worker started');
    // poll() is async with DB access: a bare call turns one transient
    // DB failure into an unhandled rejection, which (Node default)
    // kills the orchestrator — and the supervisor then took the whole
    // API down with it, so visitors got a proxy 502 mid-conversation.
    const safePoll = (): void => {
      void this.poll().catch((err) => logger.error({ err }, 'Knowledge poll failed'));
    };
    this.pollTimer = setInterval(safePoll, this.config.pollIntervalMs);
    safePoll(); // Immediate first poll
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    logger.info('Knowledge worker stopped');
  }

  private async poll(): Promise<void> {
    if (!this.running) return;
    if (this.activeJobs >= this.config.maxConcurrency) {
      // Saturated is alive: jobs are in flight, the loop is ticking.
      this.lastTickAtMs = Date.now();
      return;
    }

    const db = (this.pipeline as any).db as any;
    if (!db) return; // broken wiring: no heartbeat, ages into stale

    // Reclaim documents stranded in an intermediate status by a
    // crash/deploy (bg-jobs P1-2): without this they are never
    // re-polled. Rows this process is actively working on are
    // excluded; the lease covers other processes.
    const staleBefore = new Date(Date.now() - this.config.staleProcessingMs).toISOString();
    const placeholders = INTERMEDIATE_STATUSES.map(() => '?').join(',');
    const stale = db.prepare(
      `SELECT document_id FROM knowledge_queue WHERE status IN (${placeholders}) AND updated_at <= ?`
    ).all(...INTERMEDIATE_STATUSES, staleBefore) as any[];
    for (const row of stale) {
      if (this.inFlight.has(row.document_id)) continue;
      db.prepare(
        `UPDATE knowledge_queue SET status = 'queued', error = NULL, updated_at = ?
         WHERE document_id = ? AND status IN (${placeholders}) AND updated_at <= ?`
      ).run(new Date().toISOString(), row.document_id, ...INTERMEDIATE_STATUSES, staleBefore);
    }

    // Find next queued document across all tenants
    const rows = db.prepare(
      "SELECT document_id, tenant_id, source_type, original_name FROM knowledge_queue WHERE status = 'queued' ORDER BY queued_at ASC LIMIT ?"
    ).all(this.config.maxConcurrency - this.activeJobs) as any[];

    for (const row of rows) {
      // Atomic claim BEFORE any work (bg-jobs P1-2): the row used to
      // stay 'queued' during the up-to-30s URL crawl, so the 5s poll
      // re-selected and re-crawled the same document repeatedly.
      const claim = db.prepare(
        "UPDATE knowledge_queue SET status = 'processing', updated_at = ? WHERE document_id = ? AND status = 'queued'"
      ).run(new Date().toISOString(), row.document_id);
      if (claim.changes === 0) continue; // another poll/process won
      this.activeJobs++;
      this.inFlight.set(row.document_id, Date.now());
      void this.processItem(row)
        .catch((err) => logger.error({ err, documentId: row.document_id }, 'Knowledge item failed'))
        .finally(() => {
          this.activeJobs--;
          this.inFlight.delete(row.document_id);
          this.lastJobCompletedAtMs = Date.now();
        });
    }
    // Poll completed (claims dispatched): heartbeat. Any throw above
    // skips this, so a persistently failing poll reads stale.
    this.lastTickAtMs = Date.now();
  }

  private async processItem(row: any): Promise<void> {
    const { document_id: documentId, tenant_id: tenantId, source_type: sourceType, original_name: originalName } = row;

    try {
      this.adminStore.upsertDocument({
        documentId,
        tenantId,
        originalName,
        sourceType,
        title: sourceType === 'url' ? new URL(originalName).hostname : originalName.replace(/\.\w+$/, ''),
        status: 'processing',
      });

      if (sourceType === 'url') {
        await this.processUrlItem(documentId, tenantId, originalName);
      } else {
        const stored = this.contentStore.get(documentId);
        if (!stored) {
          // Content lives only in memory; after a restart it is gone
          // for good. Fail terminally with a visible error instead of
          // warn-looping every 5s forever and head-of-line blocking
          // newer documents (bg-jobs P1-2).
          const message = 'Uploaded content is no longer available (the server restarted before processing finished). Please upload the document again.';
          const db = (this.pipeline as any).db as any;
          db?.prepare(
            "UPDATE knowledge_queue SET status = 'failed', error = ?, updated_at = ? WHERE document_id = ? AND status = 'processing'"
          ).run(message, new Date().toISOString(), documentId);
          logger.warn({ documentId }, 'No content registered for queued document; marked failed');
          throw new Error(message);
        }
        const result = await this.pipeline.processDocument(documentId, stored.content, stored.chunkingConfig, stored.embeddingConfig, { claimed: true, tenantId });

        this.adminStore.upsertDocument({
          documentId,
          tenantId,
          originalName,
          sourceType,
          title: originalName.replace(/\.\w+$/, ''),
          status: 'published',
          chunkCount: result.chunks.length,
        });

        logger.info({ documentId, tenantId, chunks: result.chunks.length, knowledgeVersion: result.knowledgeVersion }, 'Document processed successfully');
      }
    } catch (err: any) {
      logger.error({ documentId, tenantId, err: err.message }, 'Document processing failed');
      // Terminal-fail the queue row if it is still in an intermediate
      // state (e.g. URL crawl threw before the pipeline could mark
      // it): otherwise it sits in 'processing' until lease reclaim
      // and then loops. Never clobber published/failed rows.
      try {
        const db = (this.pipeline as any).db as any;
        const placeholders = INTERMEDIATE_STATUSES.map(() => '?').join(',');
        db?.prepare(
          `UPDATE knowledge_queue SET status = 'failed', error = ?, updated_at = ?
           WHERE document_id = ? AND status IN (${placeholders})`
        ).run(String(err?.message || err).slice(0, 500), new Date().toISOString(), documentId, ...INTERMEDIATE_STATUSES);
      } catch { /* best-effort; lease reclaim is the backstop */ }

      this.adminStore.upsertDocument({
        documentId,
        tenantId,
        originalName,
        sourceType,
        title: sourceType === 'url' ? new URL(originalName).hostname : originalName.replace(/\.\w+$/, ''),
        status: 'warning',
        error: err.message,
      });
    } finally {
      this.contentStore.delete(documentId);
    }
  }

  private async processUrlItem(documentId: string, tenantId: string, url: string): Promise<void> {
    const crawler = new WebsiteCrawler();
    const CRAWL_TIMEOUT_MS = 30_000;

    const crawlPromise = crawler.crawl(url, tenantId, { maxDepth: 2, maxPages: 10, respectRobotsTxt: true, useSitemap: true });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Crawl timed out after ${CRAWL_TIMEOUT_MS}ms`)), CRAWL_TIMEOUT_MS)
    );

    const docs = await Promise.race([crawlPromise, timeoutPromise]);

    if (!docs || docs.length === 0) {
      throw new Error(`No content could be crawled from ${url}`);
    }

    logger.info({ documentId, tenantId, url, pages: docs.length }, 'Crawl completed, processing documents');

    for (const doc of docs) {
      try {
        await this.pipeline.processParsedDocument(documentId, doc, undefined, undefined, { claimed: true, tenantId });
      } catch (err: any) {
        logger.warn({ documentId, tenantId, url: doc.metadata?.sourceUrl, err: err.message }, 'Failed to process crawled page, continuing');
      }
    }

    this.adminStore.upsertDocument({
      documentId,
      tenantId,
      originalName: url,
      sourceType: 'url',
      title: new URL(url).hostname,
      status: 'published',
      chunkCount: docs.length,
    });

    logger.info({ documentId, tenantId, url, pages: docs.length }, 'URL crawl processed successfully');
  }

  getStatus(): {
    running: boolean; activeJobs: number; queuedCount: number; lastTickAtMs: number | null;
    oldestActiveJobStartedAtMs: number | null; stuckJobCount: number; lastJobCompletedAtMs: number | null;
    oldestQueuedAtMs: number | null;
  } {
    const db = (this.pipeline as any).db as any;
    // -1 = count unavailable (queue table/DB broken). getStatus feeds
    // /api/health: it must report degraded state, never throw the
    // health endpoint into a 500 that hides every other check.
    let queuedCount = -1;
    // Ops 0832 backlog age: when the oldest queued row entered
    // 'queued'. updated_at (not queued_at) so a stale-lease reclaim
    // restarts the wait clock instead of tripping the backlog signal
    // instantly on an ancient queued_at. Same throw-free contract:
    // broken table reads queuedCount=-1 + null age.
    let oldestQueuedAtMs: number | null = null;
    if (db) {
      try {
        const row = db.prepare(
          "SELECT COUNT(*) as c, MIN(updated_at) as oldest FROM knowledge_queue WHERE status = 'queued'",
        ).get() as any;
        queuedCount = row?.c || 0;
        const parsed = typeof row?.oldest === 'string' ? Date.parse(row.oldest) : NaN;
        oldestQueuedAtMs = Number.isFinite(parsed) ? parsed : null;
      } catch { queuedCount = -1; oldestQueuedAtMs = null; }
    }
    // Ops 0753: in-memory only, so a broken queue table cannot throw
    // here either. A job is stuck past the stale-processing lease —
    // the bound past which this worker already treats a row as
    // stranded; in-flight rows are exempt from reclaim, so without
    // this a hung job holds its slot forever behind a fresh poll.
    const now = Date.now();
    let oldestActiveJobStartedAtMs: number | null = null;
    let stuckJobCount = 0;
    for (const startedAtMs of this.inFlight.values()) {
      if (oldestActiveJobStartedAtMs === null || startedAtMs < oldestActiveJobStartedAtMs) {
        oldestActiveJobStartedAtMs = startedAtMs;
      }
      if (now - startedAtMs > this.config.staleProcessingMs) stuckJobCount++;
    }
    return {
      running: this.running, activeJobs: this.activeJobs, queuedCount, lastTickAtMs: this.lastTickAtMs,
      oldestActiveJobStartedAtMs, stuckJobCount, lastJobCompletedAtMs: this.lastJobCompletedAtMs,
      oldestQueuedAtMs,
    };
  }
}
