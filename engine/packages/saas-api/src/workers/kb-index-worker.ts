import Database from 'better-sqlite3';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import { assertPublicUrl } from '@conversation-engine/saas-core';
import {
  KnowledgePipeline, ContentNormalizer, ContentChunker,
  createEmbeddingProviderFromEnv,
  SqliteVectorStore, SqliteKnowledgeStore,
  WebsiteCrawler, HtmlParser, TextParser, MarkdownParser, FaqParser,
} from '@conversation-engine/knowledge-pipeline';
import type { ParsedDocument } from '@conversation-engine/knowledge-pipeline';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { KbJobQueue, attemptFence, type KbJob } from './kb-job-queue';
import { recordBackgroundJobTick, recordBackgroundJobCleanup } from '../utils/background-jobs';
import { persistCrawledPages, embeddingProviderFromEnv, embeddingModelLabel, sweepStaleCrawlPagesDetailed, sweepBlockReason, sweepBlockedWarning, sweepMassDeleteWarning, SWEEP_FAILED_WARNING } from '../utils/knowledge-indexing';

/** Deterministic crawl failure: retrying will not produce chunks. */
export class ZeroChunksError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZeroChunksError';
  }
}

const baseLogger = createLogger('saas-api:kb-index-worker');

// ─── Configuration ────────────────────────────────────────────────

/** Env number with fallback + clamp: a typo'd value (NaN/0/negative)
 *  must not silently break polling, concurrency, or the job timeout.
 *  Signed-integer only (ops 1232): parseInt truncated '180s' to 180
 *  (then clamped to the 10s floor) instead of the 180s default, and
 *  preflight never mentioned these names. Junk now falls back;
 *  clean out-of-range integers still clamp. validate-env mirrors. */
export function parseWorkerEnvInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const v = (raw || '').trim();
  if (!/^-?\d+$/.test(v)) return fallback;
  const parsed = Number(v);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

const POLL_INTERVAL_MS = parseWorkerEnvInt(process.env.KB_WORKER_POLL_INTERVAL_MS, 15_000, 1_000, 300_000);
const MAX_CONCURRENCY = parseWorkerEnvInt(process.env.KB_WORKER_MAX_CONCURRENCY, 2, 1, 16);
const JOB_TIMEOUT_MS = parseWorkerEnvInt(process.env.KB_WORKER_JOB_TIMEOUT_MS, 180_000, 10_000, 1_800_000); // 3 min per job

// ─── Worker Dependencies ─────────────────────────────────────────

export interface KbIndexWorkerDeps {
  /** Primary SaaS database (PostgreSQL in prod, SQLite locally). */
  db: SqlDatabase;
  /**
   * Dedicated SQLite for the knowledge-pipeline vector/knowledge stores.
   * Only present when the primary db is PostgreSQL.
   */
  knowledgeDb?: SqlDatabase;
  embeddingApiKey?: string;
  embeddingDimension?: number;
  /** Per-job timeout override (tests / ops); default env or 3 min. */
  jobTimeoutMs?: number;
}

// ─── Worker Class ─────────────────────────────────────────────────

/**
 * Background worker that polls `kb_jobs` for pending crawl jobs and
 * processes them: scrape → chunk → embed → store in kb_chunks.
 *
 * Survives process restarts (Render dyno cycling) because jobs are
 * persisted in PostgreSQL.
 */
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
// Failed cleanup retries with bounded backoff (ops 1653) instead of
// waiting for the next daily tick: 1h, 2h, 4h, then capped at 6h.
const CLEANUP_RETRY_BASE_MS = 60 * 60 * 1000;
const CLEANUP_RETRY_CAP_MS = 6 * 60 * 60 * 1000;
const JOB_RETENTION_DAYS = 30;

export class KbIndexWorker {
  private queue: KbJobQueue;
  private deps: KbIndexWorkerDeps;
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveCleanupFailures = 0;
  private activeJobs = new Map<string, AbortController>();
  private consecutivePollFailures = 0;

  constructor(deps: KbIndexWorkerDeps) {
    this.deps = deps;
    this.queue = new KbJobQueue(deps.db);
  }

  // ── Lifecycle ─────────────────────────────────────────────────

  start(): void {
    if (this.running) return;
    this.running = true;
    // Heartbeat seed (ops 1553): a worker whose claim cycle fails
    // from boot ages into stale instead of null = never stale.
    recordBackgroundJobTick('kbIndex');
    createContextLogger(baseLogger).info(
      { pollInterval: POLL_INTERVAL_MS, maxConcurrency: MAX_CONCURRENCY },
      'KB index worker started',
    );
    this.poll();

    // Run cleanup once on boot; runCleanup reschedules itself —
    // daily after success, bounded-backoff retry after failure.
    this.runCleanup();
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    // Abort any in-flight jobs. Reason 'shutdown' lets processJob
    // release the job without burning a retry. activeJobs is NOT
    // cleared here: each entry is removed by processJob only when
    // the underlying work has actually settled, so status/concurrency
    // accounting stays honest while zombies wind down.
    for (const [jobId, ac] of this.activeJobs) {
      ac.abort('shutdown');
      createContextLogger(baseLogger).info({ jobId }, 'Aborted in-flight job during shutdown');
    }
    createContextLogger(baseLogger).info('KB index worker stopped');
  }

  /** Health probe (ops 0553): flag only, no queue-stats DB read. */
  isRunning(): boolean {
    return this.running;
  }

  getStatus(): { running: boolean; activeJobs: number; queueStats: ReturnType<KbJobQueue['getStats']> } {
    return {
      running: this.running,
      activeJobs: this.activeJobs.size,
      queueStats: this.queue.getStats(),
    };
  }

  getQueue(): KbJobQueue {
    return this.queue;
  }

  // ── Cleanup ──────────────────────────────────────────────────

  private runCleanup(): void {
    // Ops 1653: failure was log-only with the next attempt a full
    // day away, so a cleanup-specific failure (DELETE denied /
    // timing out while claims still enumerate, DB not ready at
    // boot) left rows accumulating past retention with health
    // green. Record every outcome for /health/detailed
    // (cleanupFailingJobs degrades at 3 consecutive failures) and
    // retry with bounded backoff; success returns to daily.
    let nextDelayMs = CLEANUP_INTERVAL_MS;
    try {
      const deleted = this.queue.purgeOldJobs(JOB_RETENTION_DAYS);
      this.consecutiveCleanupFailures = 0;
      recordBackgroundJobCleanup('kbIndex', true);
      if (deleted > 0) {
        createContextLogger(baseLogger).info({ deleted, retentionDays: JOB_RETENTION_DAYS }, 'kb_jobs cleanup completed');
      }
    } catch (err) {
      this.consecutiveCleanupFailures += 1;
      recordBackgroundJobCleanup('kbIndex', false);
      nextDelayMs = Math.min(
        CLEANUP_RETRY_CAP_MS,
        CLEANUP_RETRY_BASE_MS * 2 ** (this.consecutiveCleanupFailures - 1),
      );
      createContextLogger(baseLogger).error(
        { err, consecutiveCleanupFailures: this.consecutiveCleanupFailures, nextCleanupMs: nextDelayMs },
        'kb_jobs cleanup failed — retrying with backoff',
      );
    }
    if (this.running) {
      this.cleanupTimer = setTimeout(() => this.runCleanup(), nextDelayMs);
      if (this.cleanupTimer.unref) this.cleanupTimer.unref();
    }
  }

  // ── Poll Loop ─────────────────────────────────────────────────

  private poll(): void {
    if (!this.running) return;

    let delay = POLL_INTERVAL_MS;
    try {
      // Lease reclaim: a crashed/deployed worker must not leave jobs
      // 'running' forever (which also blocks re-enqueue via dedupe).
      try { this.queue.reclaimStaleRunning(); } catch { /* claim below surfaces DB errors */ }
      // Tick heartbeat (ops 0632, semantics ops 1553): only once a
      // claim cycle enumerates kb_jobs, or while both slots are busy
      // with in-flight crawls (their pile-up is the backlog probe's
      // signal, ops 1432). The old poll-begin heartbeat refreshed
      // through every failing claim — backoff caps at 5min, under
      // the 15min stale threshold — so a dead DB read healthy.
      let heartbeated = false;
      const heartbeat = () => {
        if (!heartbeated) { heartbeated = true; recordBackgroundJobTick('kbIndex'); }
      };
      if (this.activeJobs.size >= MAX_CONCURRENCY) heartbeat();
      while (this.activeJobs.size < MAX_CONCURRENCY) {
        const job = this.queue.claimNext();
        heartbeat();
        if (!job) break;

        // Fire-and-forget with independent error handling
        this.processJob(job).catch((err) => {
          createContextLogger(baseLogger).error({ err, jobId: job.id }, 'Unhandled error in processJob');
        });
      }
      this.consecutivePollFailures = 0;
    } catch (err) {
      // Circuit breaker: claimNext is a sync DB call — during a Postgres
      // stall each poll froze the whole server for the 10s op watchdog,
      // every 5s, starving chat. Back off exponentially (cap 5 min) so
      // the visitor path keeps the event loop while the DB recovers.
      this.consecutivePollFailures += 1;
      delay = Math.min(300_000, POLL_INTERVAL_MS * 2 ** Math.min(this.consecutivePollFailures, 6));
      createContextLogger(baseLogger).error(
        { err, consecutivePollFailures: this.consecutivePollFailures, nextPollMs: delay },
        'Poll cycle error — backing off',
      );
    }

    this.pollTimer = setTimeout(() => this.poll(), delay);
    if (this.pollTimer.unref) this.pollTimer.unref(); // Don't block process exit
  }

  // ── Job Processing ────────────────────────────────────────────

  private async processJob(job: KbJob): Promise<void> {
    const log = createContextLogger(baseLogger);
    const ac = new AbortController();
    this.activeJobs.set(job.id, ac);
    const fence = attemptFence(job);
    const timeoutMs = this.deps.jobTimeoutMs ?? JOB_TIMEOUT_MS;
    const timeout = setTimeout(() => ac.abort('timeout'), timeoutMs);
    if (timeout.unref) timeout.unref();

    try {
      log.info({ jobId: job.id, tenantId: job.tenantId, url: job.websiteUrl }, 'Processing crawl job');

      // No Promise.race against the abort: the previous race marked
      // the job failed (retry scheduled) and released the concurrency
      // slot while the crawl kept running as a zombie, later
      // persisting/sweeping knowledge concurrently with its own
      // retry. The signal now reaches the crawler fetches, and we
      // await the work until it actually settles before recording
      // any outcome or freeing the slot — a retry can therefore
      // never overlap the attempt it replaces.
      const result = await this.executeCrawlJob(job, ac.signal);

      if (ac.signal.aborted) {
        this.recordAbort(job, ac.signal, timeoutMs);
        return;
      }

      const applied = this.queue.markCompleted(job.id, result, fence);
      if (applied) {
        log.info({ jobId: job.id, chunkCount: result.chunkCount }, 'Job completed successfully');
      } else {
        log.warn({ jobId: job.id }, 'Job finished but attempt was superseded — completion not recorded');
      }
    } catch (err: any) {
      if (ac.signal.aborted) {
        this.recordAbort(job, ac.signal, timeoutMs);
        return;
      }
      const msg = err?.message || String(err);
      log.error({ jobId: job.id, err: msg }, 'Job failed');
      this.queue.markFailed(job.id, msg.slice(0, 2000), {
        permanent: err instanceof ZeroChunksError,
        fence,
      });
    } finally {
      clearTimeout(timeout);
      // Slot freed only after the underlying work settled (above).
      this.activeJobs.delete(job.id);
    }
  }

  /** Outcome for an aborted attempt, fenced on this attempt only. */
  private recordAbort(job: KbJob, signal: AbortSignal, timeoutMs: number): void {
    const log = createContextLogger(baseLogger);
    const fence = attemptFence(job);
    if (signal.reason === 'shutdown') {
      // Deploy/restart is not a job failure: release for immediate
      // resume without burning a retry attempt.
      const released = this.queue.releaseForShutdown(job.id, fence);
      log.info({ jobId: job.id, released }, 'Job interrupted by shutdown — released without retry burn');
      return;
    }
    const secs = Math.round(timeoutMs / 1000);
    log.error({ jobId: job.id, timeoutMs }, 'Job timed out — crawl aborted, recording failure after settle');
    this.queue.markFailed(
      job.id,
      `Job timed out after ${secs}s; crawl was aborted before completing. ` +
      'The site may be slow or blocking crawlers — it will retry with backoff.',
      { fence },
    );
  }

  /**
   * Core crawl → chunk → embed → store pipeline.
   * Extracted from knowledge.ts POST /crawl background logic.
   */
  protected async executeCrawlJob(
    job: KbJob,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const log = createContextLogger(baseLogger);
    const tenantId = job.tenantId;
    const url = job.websiteUrl!;
    const fence = attemptFence(job);
    // Fence every knowledge write: if this attempt timed out, was
    // shut down, or its lease was reclaimed and a retry claimed the
    // job, this (zombie) attempt must not persist or sweep.
    const assertCurrentAttempt = (phase: string) => {
      if (signal.aborted) throw new Error(`Job aborted before ${phase}`);
      if (!this.queue.isCurrentAttempt(job.id, fence)) {
        throw new Error(`Job attempt superseded before ${phase}; discarding stale crawl results`);
      }
    };

    // 1. Validate URL
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error(`Invalid URL: ${url}`);
    }
    if (!parsedUrl.protocol.startsWith('http')) {
      throw new Error(`URL must use http/https protocol: ${url}`);
    }
    // SSRF: this URL is tenant-supplied at signup. Block private literal
    // hosts and public names resolving to private addresses before the
    // crawler touches it. (Redirect hops inside WebsiteCrawler remain
    // literal-checked there; see ssrf-guard residual-risk note.)
    await assertPublicUrl(parsedUrl, {
      allowPrivateHosts: process.env.NODE_ENV === 'development'
        || process.env.ALLOW_LOCALHOST_CRAWL === 'true',
    });

    // 2. Crawl the website. Locale/currency come from the job payload
    // when set at enqueue time, else deployment defaults.
    const payload = (job.payload || {}) as Record<string, unknown>;
    const crawler = new WebsiteCrawler();
    const crawlWarnings: string[] = [];
    const docs = await crawler.crawl(url, tenantId, {
      signal,
      onWarning: (warning: string) => { crawlWarnings.push(warning); },
      respectRobotsTxt: true,
      maxDepth: job.maxDepth,
      maxPages: job.maxPages,
      useSitemap: true,
      locale: typeof payload.locale === 'string' ? payload.locale : process.env.CRAWL_LOCALE,
      currency: typeof payload.currency === 'string' ? payload.currency : process.env.CRAWL_CURRENCY,
      onProgress: (pagesCrawled: number, queueRemaining: number) => {
        this.queue.updateProgress(job.id, {
          phase: 'crawling', pagesCrawled, queueRemaining, chunksStored: 0,
        }, fence);
      },
    });

    if (signal.aborted) throw new Error('Job aborted during crawl');
    if (!docs || docs.length === 0) {
      throw new ZeroChunksError(
        `Crawl of ${url} produced 0 chunks: no readable pages were found. ` +
        'Check the URL is public and not blocking crawlers, then retry.',
      );
    }

    log.info({ jobId: job.id, pagesFound: docs.length }, 'Crawl complete, processing pages');
    this.queue.updateProgress(job.id, {
      phase: 'indexing', pagesCrawled: docs.length, queueRemaining: 0, chunksStored: 0,
    }, fence);

    // 3. Process through the pipeline (chunk + embed + snapshot store).
    // Each page is enqueued under its OWN url/content — previously every
    // page was enqueued with the root URL, so the content-hash dedupe
    // collapsed the whole crawl into a single document.
    const pipeline = this.createPipeline();
    let processed = 0;
    let failed = 0;

    for (const doc of docs) {
      assertCurrentAttempt('indexing');
      const sourceUrl = (doc.metadata?.sourceUrl as string) || url;
      try {
        // Hash the page content (not just its URL) so a changed page
        // reprocesses on rescan while an unchanged one dedupes.
        const docId = await pipeline.enqueue(tenantId, 'url', doc.title || sourceUrl, doc.content);
        await pipeline.processParsedDocument(docId, doc);
        processed++;
      } catch (err: any) {
        failed++;
        log.warn({ jobId: job.id, err: err?.message, sourceUrl }, 'Failed to process page');
      }
      // Heartbeat: bump updated_at so the lease reclaimer never steals
      // a long indexing phase from this live worker.
      this.queue.updateProgress(job.id, {
        phase: 'indexing', pagesCrawled: docs.length, queueRemaining: 0,
        chunksStored: 0, pagesProcessed: processed + failed,
      }, fence);
    }

    // 4. Persist ~1200-char chunks (with embeddings when a real provider
    // is configured) to kb_chunks on the primary database, replacing
    // each page's previous chunks by sourceUrl. Fenced: a timed-out /
    // superseded attempt discards its crawl instead of writing it.
    assertCurrentAttempt('persist');
    const persisted = await persistCrawledPages({
      db: this.deps.db,
      tenantId,
      pages: docs.map((doc) => ({
        content: doc.content,
        title: doc.title || '',
        sourceUrl: (doc.metadata?.sourceUrl as string) || url,
        metadata: doc.metadata?.kind ? { kind: doc.metadata.kind } : undefined,
      })),
      embedTexts: embeddingProviderFromEnv(this.deps.embeddingApiKey),
      embeddingModel: embeddingModelLabel(this.deps.embeddingApiKey) || undefined,
      crawledBy: 'kb-index-worker',
      jobId: job.id,
    });

    if (persisted.chunksStored === 0) {
      throw new ZeroChunksError(
        `Crawl of ${url} produced 0 chunks from ${docs.length} page(s): ` +
        'pages had no indexable text. The assistant has no knowledge from this site yet.',
      );
    }

    // Deleted pages must stop answering after a rescan — but absence
    // only proves deletion on a FULL crawl. A single-document retry
    // (maxDepth 1 / maxPages 5 for one page), a page-capped crawl, or
    // one with failures must never sweep: unseen pages are unreached,
    // not deleted, and sweeping would wipe the site's knowledge.
    let pagesSwept = 0;
    let sweepWarning: string | undefined;
    const sweepBlocked = sweepBlockReason({
      payload, crawlUrl: url, maxDepth: job.maxDepth, maxPages: job.maxPages,
      docsSeen: docs.length, pagesFailed: failed,
    });
    if (sweepBlocked) {
      log.info({ jobId: job.id, sweepBlocked }, 'Stale crawl sweep skipped');
      sweepWarning = sweepBlockedWarning(sweepBlocked);
    } else if (signal.aborted || !this.queue.isCurrentAttempt(job.id, fence)) {
      // Persist finished but the attempt was superseded meanwhile:
      // sweeping from a stale page list could delete pages the
      // current attempt just stored. Skip; the retry sweeps.
      log.warn({ jobId: job.id }, 'Stale crawl sweep skipped — attempt superseded after persist');
      sweepWarning = 'Stale-page sweep skipped because this crawl attempt was superseded; the retry will reconcile deleted pages.';
    } else {
      try {
        const sweep = sweepStaleCrawlPagesDetailed(this.deps.db, tenantId, url,
          docs.map((doc) => (doc.metadata?.sourceUrl as string) || url),
          { explicitFullCrawl: payload.fullCrawl === true });
        pagesSwept = sweep.swept;
        if (sweep.blockedByMassDeleteGuard && sweep.staleFound > 0) {
          sweepWarning = sweepMassDeleteWarning(sweep.staleFound);
        }
      } catch (err: any) {
        log.warn({ jobId: job.id, err: err?.message }, 'Stale crawl sweep failed');
        sweepWarning = SWEEP_FAILED_WARNING;
      }
    }
    const warnings = [...crawlWarnings, ...(sweepWarning ? [sweepWarning] : [])];
    try {
      const { clearTenantKnowledgeCache } = await import('../orchestrator/knowledge-base-db-provider');
      clearTenantKnowledgeCache(tenantId);
    } catch {}

    // 5. Generate and store starter options
    const starterOptions = this.generateStarterOptions(docs);

    return {
      pagesCrawled: docs.length,
      pagesProcessed: processed,
      pagesFailed: failed,
      pagesStored: persisted.pagesStored,
      chunksStored: persisted.chunksStored,
      chunkCount: persisted.chunksStored,
      embeddedChunks: persisted.embeddedChunks,
      totalDocs: docs.length,
      pagesSwept,
      sweepBlocked,
      sweepWarning,
      warnings,
      // Single user-facing warning (kb-status progress / onboarding poll).
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
      starterOptions,
      completedAt: new Date().toISOString(),
    };
  }

  // ── Pipeline Factory ──────────────────────────────────────────

  private createPipeline(): KnowledgePipeline {
    const dimension = this.deps.embeddingDimension || 1536;
    // Real provider when configured; keyword-only, never mock.
    const embedder = createEmbeddingProviderFromEnv(this.deps.embeddingApiKey);

    const knowledgeRawDb = this.deps.knowledgeDb
      ? (this.deps.knowledgeDb as unknown as Database.Database)
      : (this.deps.db as unknown as Database.Database);

    const vectorStore = new SqliteVectorStore(knowledgeRawDb, dimension);
    const knowledgeStore = new SqliteKnowledgeStore(knowledgeRawDb);

    const pipeline = new KnowledgePipeline(
      new ContentNormalizer(),
      new ContentChunker(),
      embedder,
      vectorStore,
      knowledgeStore,
      knowledgeRawDb,
    );

    pipeline.registerParser(new TextParser());
    pipeline.registerParser(new MarkdownParser());
    pipeline.registerParser(new HtmlParser());
    pipeline.registerParser(new FaqParser());

    return pipeline;
  }

  // ── Starter Options ───────────────────────────────────────────

  private generateStarterOptions(docs: ParsedDocument[]): string[] {
    const options: string[] = [];
    const urls = docs.map(d => (d.metadata?.sourceUrl as string || '').toLowerCase());
    const titles = docs.map(d => (d.title || '').toLowerCase());
    const allContent = docs.map(d => (d.content || '').toLowerCase()).join(' ');

    const hasPricing = urls.some(u => u.includes('pricing')) || titles.some(t => t.includes('pricing'));
    const hasServices = urls.some(u => u.includes('service')) || titles.some(t => t.includes('service')) || allContent.includes('our services');
    const hasContact = urls.some(u => u.includes('contact')) || titles.some(t => t.includes('contact'));

    const isDental = allContent.includes('dentist') || allContent.includes('dental') || allContent.includes('smile');
    const isRestaurant = allContent.includes('menu') || allContent.includes('reservation') || allContent.includes('restaurant');
    const isSaaS = allContent.includes('saas') || allContent.includes('subscription') || allContent.includes('api');

    if (isDental) {
      if (hasServices) options.push('What services do you offer?');
      if (hasPricing) options.push('How much does it cost?');
      options.push('Book an appointment');
    } else if (isRestaurant) {
      options.push('View the menu');
      options.push('Make a reservation');
    } else if (isSaaS) {
      if (hasPricing) options.push('Compare pricing plans');
      options.push('Schedule a demo');
    } else {
      if (hasPricing) options.push('Show me pricing');
      if (hasServices) options.push('What do you offer?');
      if (hasContact) options.push('How can I contact you?');
    }

    while (options.length < 3) {
      const defaults = ['What services do you offer?', 'How can I contact you?', 'Tell me about your business'];
      for (const d of defaults) {
        if (options.length >= 3) break;
        if (!options.includes(d)) options.push(d);
      }
    }

    return options.slice(0, 3);
  }
}
