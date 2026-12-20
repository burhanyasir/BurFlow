import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { WebsiteCrawler } from '@conversation-engine/knowledge-pipeline';
import { KbJobQueue, attemptFence, type KbJob } from '../workers/kb-job-queue';
import { KbIndexWorker, parseWorkerEnvInt } from '../workers/kb-index-worker';

// Background-jobs P1-3: KB job timeout must not leave a zombie crawl
// that writes after being marked failed/retried; shutdown abort must
// not burn a retry (P2-6 slice); worker env numbers are validated.

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE kb_jobs (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT 'crawl',
      status TEXT NOT NULL DEFAULT 'pending', website_url TEXT,
      max_depth INTEGER NOT NULL DEFAULT 2, max_pages INTEGER NOT NULL DEFAULT 20,
      payload TEXT DEFAULT '{}', result TEXT, error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0, max_retries INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT, started_at TEXT, completed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

const STARTED = '2026-12-20T10:00:00.000Z';

function insertRunning(db: Database.Database, id = 'job-1', retryCount = 0): KbJob {
  db.prepare(
    `INSERT INTO kb_jobs (id, tenant_id, status, website_url, retry_count, started_at, created_at, updated_at)
     VALUES (?, 'tenant-1', 'running', 'https://shop.example/', ?, ?, ?, ?)`,
  ).run(id, retryCount, STARTED, STARTED, STARTED);
  return new KbJobQueue(db as never).getById(id)!;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('KbJobQueue attempt fence', () => {
  let db: Database.Database;
  let queue: KbJobQueue;
  beforeEach(() => {
    db = makeDb();
    queue = new KbJobQueue(db as never);
  });

  it('isCurrentAttempt only matches the live claim', () => {
    const job = insertRunning(db);
    expect(queue.isCurrentAttempt(job.id, attemptFence(job))).toBe(true);
    expect(queue.isCurrentAttempt(job.id, { startedAt: STARTED, retryCount: 1 })).toBe(false);
    expect(queue.isCurrentAttempt(job.id, { startedAt: '2026-12-20T11:00:00.000Z', retryCount: 0 })).toBe(false);
  });

  it('zombie attempt cannot heartbeat, complete, or fail its replacement', () => {
    const zombie = insertRunning(db);
    const zombieFence = attemptFence(zombie);
    // Lease reclaim + retry claim: retry_count bumped, started_at rewritten.
    db.prepare(
      `UPDATE kb_jobs SET retry_count = 1, started_at = '2026-12-20T10:20:00.000Z', updated_at = '2026-12-20T10:20:00.000Z' WHERE id = ?`,
    ).run(zombie.id);

    queue.updateProgress(zombie.id, { phase: 'crawling' }, zombieFence);
    expect(queue.markCompleted(zombie.id, { chunkCount: 9 }, zombieFence)).toBe(false);
    expect(queue.markFailed(zombie.id, 'zombie failure', { fence: zombieFence })).toBe(false);
    expect(queue.releaseForShutdown(zombie.id, zombieFence)).toBe(false);

    const row = queue.getById(zombie.id)!;
    expect(row.status).toBe('running'); // replacement attempt untouched
    expect(row.retryCount).toBe(1);
    expect(row.updatedAt).toBe('2026-12-20T10:20:00.000Z'); // no zombie heartbeat
    expect(row.result).toBeNull();
    expect(row.errorMessage).toBeNull();
  });

  it('releaseForShutdown requeues due immediately without burning a retry', () => {
    const job = insertRunning(db, 'job-1', 1);
    expect(queue.releaseForShutdown(job.id, attemptFence(job))).toBe(true);
    const row = queue.getById(job.id)!;
    expect(row.status).toBe('pending');
    expect(row.retryCount).toBe(1); // unchanged
    expect(row.startedAt).toBeNull();
    expect(row.nextRetryAt).toBeTruthy();
    expect(row.errorMessage).toMatch(/shutdown/i);
  });
});

describe('KbIndexWorker zombie prevention', () => {
  it('timeout: slot held and outcome recorded only after work settles', async () => {
    const db = makeDb();
    const job = insertRunning(db);
    let settled = false;
    class SlowWorker extends KbIndexWorker {
      protected async executeCrawlJob(_job: KbJob, signal: AbortSignal) {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        await sleep(60); // winding down after abort (zombie window)
        settled = true;
        return { chunkCount: 5 };
      }
    }
    const worker = new SlowWorker({ db: db as never, jobTimeoutMs: 30 });
    const done = (worker as never as { processJob(j: KbJob): Promise<void> }).processJob(job);

    await sleep(55); // past the 30ms timeout, before settle (~90ms)
    expect(settled).toBe(false);
    expect(worker.getStatus().activeJobs).toBe(1); // slot NOT released early
    const mid = new KbJobQueue(db as never).getById(job.id)!;
    expect(mid.status).toBe('running'); // not yet marked failed/retried
    expect(mid.retryCount).toBe(0);

    await done;
    const row = new KbJobQueue(db as never).getById(job.id)!;
    expect(row.status).toBe('pending'); // retry scheduled after settle
    expect(row.retryCount).toBe(1);
    expect(row.errorMessage).toMatch(/timed out/i);
    expect(row.nextRetryAt).toBeTruthy();
    expect(worker.getStatus().activeJobs).toBe(0);
  });

  it('shutdown abort releases the job without burning a retry', async () => {
    const db = makeDb();
    const job = insertRunning(db, 'job-1', 2);
    class SlowWorker extends KbIndexWorker {
      protected async executeCrawlJob(_job: KbJob, signal: AbortSignal) {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        throw new Error('Job aborted during crawl');
      }
    }
    const worker = new SlowWorker({ db: db as never, jobTimeoutMs: 60_000 });
    const done = (worker as never as { processJob(j: KbJob): Promise<void> }).processJob(job);
    await sleep(10);
    worker.stop();
    await done;

    const row = new KbJobQueue(db as never).getById(job.id)!;
    expect(row.status).toBe('pending');
    expect(row.retryCount).toBe(2); // deploy did not exhaust retries
    expect(row.errorMessage).toMatch(/shutdown/i);
    expect(worker.getStatus().activeJobs).toBe(0);
  });

  it('superseded attempt finishing late cannot mark the retry completed', async () => {
    const db = makeDb();
    const job = insertRunning(db);
    class SupersededWorker extends KbIndexWorker {
      protected async executeCrawlJob() {
        // Lease reclaimed + retry claimed while this attempt ran.
        db.prepare(
          `UPDATE kb_jobs SET retry_count = 1, started_at = '2026-12-20T10:20:00.000Z' WHERE id = ?`,
        ).run(job.id);
        return { chunkCount: 42 };
      }
    }
    const worker = new SupersededWorker({ db: db as never, jobTimeoutMs: 60_000 });
    await (worker as never as { processJob(j: KbJob): Promise<void> }).processJob(job);

    const row = new KbJobQueue(db as never).getById(job.id)!;
    expect(row.status).toBe('running'); // retry attempt still owns the job
    expect(row.result).toBeNull(); // zombie result not recorded
  });
});

describe('WebsiteCrawler caller signal', () => {
  it('pre-aborted signal rejects without fetching', async () => {
    let fetches = 0;
    const ac = new AbortController();
    ac.abort();
    const crawler = new WebsiteCrawler();
    await expect(crawler.crawl('http://127.0.0.1:9/', 'tenant-1', {
      signal: ac.signal,
      allowPrivateHosts: true,
      respectRobotsTxt: false,
      useSitemap: false,
      includeProductFeed: false,
      fetchImpl: (async () => { fetches++; throw new Error('should not fetch'); }) as never,
    })).rejects.toThrow(/aborted/i);
    expect(fetches).toBe(0);
  });

  it('abort mid-fetch stops the crawl and rejects (no partial pages)', async () => {
    const ac = new AbortController();
    const crawler = new WebsiteCrawler();
    const hangingFetch = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('fetch aborted')), { once: true });
    })) as never;
    const crawl = crawler.crawl('http://127.0.0.1:9/', 'tenant-1', {
      signal: ac.signal,
      allowPrivateHosts: true,
      respectRobotsTxt: false,
      useSitemap: false,
      includeProductFeed: false,
      maxDepth: 0,
      fetchImpl: hangingFetch,
    });
    await sleep(30);
    ac.abort();
    await expect(crawl).rejects.toThrow(/aborted/i);
  });
});

describe('parseWorkerEnvInt', () => {
  it('falls back on NaN/empty and clamps to range', () => {
    expect(parseWorkerEnvInt(undefined, 15_000, 1_000, 300_000)).toBe(15_000);
    expect(parseWorkerEnvInt('abc', 15_000, 1_000, 300_000)).toBe(15_000);
    expect(parseWorkerEnvInt('0', 2, 1, 16)).toBe(1);
    expect(parseWorkerEnvInt('-5', 2, 1, 16)).toBe(1);
    expect(parseWorkerEnvInt('999', 2, 1, 16)).toBe(16);
    expect(parseWorkerEnvInt('4', 2, 1, 16)).toBe(4);
  });
});
