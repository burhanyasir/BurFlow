import Database from 'better-sqlite3';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import { assertPublicUrl } from '@conversation-engine/saas-core';
import {
  KnowledgePipeline, ContentNormalizer, ContentChunker,
  MockEmbeddingProvider, OpenAIEmbeddingProvider,
  SqliteVectorStore, SqliteKnowledgeStore,
  WebsiteCrawler, HtmlParser, TextParser, MarkdownParser, FaqParser,
} from '@conversation-engine/knowledge-pipeline';
import type { ParsedDocument } from '@conversation-engine/knowledge-pipeline';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { KbJobQueue, type KbJob } from './kb-job-queue';
import { persistCrawledPages, embeddingProviderFromEnv, sweepStaleCrawlPagesDetailed, sweepBlockReason, sweepBlockedWarning, sweepMassDeleteWarning, SWEEP_FAILED_WARNING } from '../utils/knowledge-indexing';

/** Deterministic crawl failure: retrying will not produce chunks. */
export class ZeroChunksError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZeroChunksError';
  }
}

const baseLogger = createLogger('saas-api:kb-index-worker');

// ─── Configuration ────────────────────────────────────────────────

const POLL_INTERVAL_MS = parseInt(process.env.KB_WORKER_POLL_INTERVAL_MS || '15000', 10);
const MAX_CONCURRENCY = parseInt(process.env.KB_WORKER_MAX_CONCURRENCY || '2', 10);
const JOB_TIMEOUT_MS = parseInt(process.env.KB_WORKER_JOB_TIMEOUT_MS || '180000', 10); // 3 min per job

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
const JOB_RETENTION_DAYS = 30;

export class KbIndexWorker {
  private queue: KbJobQueue;
  private deps: KbIndexWorkerDeps;
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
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
    createContextLogger(baseLogger).info(
      { pollInterval: POLL_INTERVAL_MS, maxConcurrency: MAX_CONCURRENCY },
      'KB index worker started',
    );
    this.poll();

    // Run cleanup once on boot, then every 24 hours
    this.runCleanup();
    this.cleanupTimer = setInterval(() => this.runCleanup(), CLEANUP_INTERVAL_MS);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    // Abort any in-flight jobs
    for (const [jobId, ac] of this.activeJobs) {
      ac.abort();
      createContextLogger(baseLogger).info({ jobId }, 'Aborted in-flight job during shutdown');
    }
    this.activeJobs.clear();
    createContextLogger(baseLogger).info('KB index worker stopped');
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
    try {
      const deleted = this.queue.purgeOldJobs(JOB_RETENTION_DAYS);
      if (deleted > 0) {
        createContextLogger(baseLogger).info({ deleted, retentionDays: JOB_RETENTION_DAYS }, 'kb_jobs cleanup completed');
      }
    } catch (err) {
      createContextLogger(baseLogger).error({ err }, 'kb_jobs cleanup failed');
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
      while (this.activeJobs.size < MAX_CONCURRENCY) {
        const job = this.queue.claimNext();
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

    const timeout = setTimeout(() => ac.abort(), JOB_TIMEOUT_MS);

    try {
      log.info({ jobId: job.id, tenantId: job.tenantId, url: job.websiteUrl }, 'Processing crawl job');

      const result = await Promise.race([
        this.executeCrawlJob(job, ac.signal),
        this.waitForAbort(ac.signal, job.id),
      ]);

      clearTimeout(timeout);
      this.activeJobs.delete(job.id);

      if (ac.signal.aborted) {
        this.queue.markFailed(job.id, 'Job timed out');
        return;
      }

      this.queue.markCompleted(job.id, result);
      log.info({ jobId: job.id, chunkCount: result.chunkCount }, 'Job completed successfully');
    } catch (err: any) {
      clearTimeout(timeout);
      this.activeJobs.delete(job.id);

      const msg = err?.message || String(err);
      log.error({ jobId: job.id, err: msg }, 'Job failed');
      this.queue.markFailed(job.id, msg.slice(0, 2000), {
        permanent: err instanceof ZeroChunksError,
      });
    }
  }

  private async waitForAbort(signal: AbortSignal, jobId: string): Promise<never> {
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        reject(new Error(`Job ${jobId} aborted`));
      }, { once: true });
    });
  }

  /**
   * Core crawl → chunk → embed → store pipeline.
   * Extracted from knowledge.ts POST /crawl background logic.
   */
  private async executeCrawlJob(
    job: KbJob,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const log = createContextLogger(baseLogger);
    const tenantId = job.tenantId;
    const url = job.websiteUrl!;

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
        });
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
    });

    // 3. Process through the pipeline (chunk + embed + snapshot store).
    // Each page is enqueued under its OWN url/content — previously every
    // page was enqueued with the root URL, so the content-hash dedupe
    // collapsed the whole crawl into a single document.
    const pipeline = this.createPipeline();
    let processed = 0;
    let failed = 0;

    for (const doc of docs) {
      if (signal.aborted) throw new Error('Job aborted during processing');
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
      });
    }

    // 4. Persist ~1200-char chunks (with embeddings when a real provider
    // is configured) to kb_chunks on the primary database, replacing
    // each page's previous chunks by sourceUrl.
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
    const dimension = this.deps.embeddingDimension || 512;
    const apiKey = process.env.OPENROUTER_API_KEY || this.deps.embeddingApiKey;
    const apiUrl = process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1/embeddings' : undefined;
    const embedder = apiKey
      ? new OpenAIEmbeddingProvider(apiKey, 'text-embedding-3-small', 30000, apiUrl)
      : new MockEmbeddingProvider(dimension);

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
