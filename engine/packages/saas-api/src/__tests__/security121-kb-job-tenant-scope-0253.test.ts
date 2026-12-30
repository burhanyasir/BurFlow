import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { KbJobQueue, attemptFence, type KbJob } from '../workers/kb-job-queue';

// security121: KbJobQueue public surface was id-keyed only. The crawl
// status route loaded any tenant's job row (payload/result/error)
// before post-checking tenantId, and markCompleted/markFailed/
// updateProgress/releaseForShutdown/isCurrentAttempt would act on a
// foreign tenant's running job for any caller passing its id. The
// attempt fence now carries the owning tenant (attemptFence(job)
// stamps it, so the kb-index worker is fenced automatically), and
// getById/markCompleted/updateProgress/markFailed accept an explicit
// tenant scope. Unscoped legacy behaviour is exact-unchanged.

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

const STARTED = '2026-12-29T02:00:00.000Z';

function insertRunning(db: Database.Database, id: string, tenantId: string): KbJob {
  db.prepare(
    `INSERT INTO kb_jobs (id, tenant_id, status, website_url, payload, retry_count, started_at, created_at, updated_at)
     VALUES (?, ?, 'running', 'https://shop.example/', '{"secret":"payload"}', 0, ?, ?, ?)`,
  ).run(id, tenantId, STARTED, STARTED, STARTED);
  return new KbJobQueue(db as never).getById(id)!;
}

describe('security121 KbJobQueue tenant scope', () => {
  let db: Database.Database;
  let queue: KbJobQueue;
  beforeEach(() => {
    db = makeDb();
    queue = new KbJobQueue(db as never);
  });

  it('getById with a foreign tenant is indistinguishable from missing; own + legacy unchanged', () => {
    insertRunning(db, 'job-b', 'tenant-b');
    expect((queue as any).getById('job-b', 'tenant-a')).toBeNull();
    expect((queue as any).getById('job-b', 'tenant-b')?.tenantId).toBe('tenant-b');
    expect(queue.getById('job-b')?.tenantId).toBe('tenant-b');
  });

  it('foreign-tenant fence cannot heartbeat, complete, fail, or release the job', () => {
    const jobB = insertRunning(db, 'job-b', 'tenant-b');
    const foreignFence = { ...attemptFence(jobB), tenantId: 'tenant-a' };
    expect(queue.isCurrentAttempt('job-b', foreignFence as never)).toBe(false);
    queue.updateProgress('job-b', { phase: 'planted' }, foreignFence as never);
    expect(queue.markCompleted('job-b', { chunkCount: 99 }, foreignFence as never)).toBe(false);
    expect(queue.markFailed('job-b', 'planted failure', { fence: foreignFence as never, permanent: true })).toBe(false);
    expect(queue.releaseForShutdown('job-b', foreignFence as never)).toBe(false);

    const row = queue.getById('job-b')!;
    expect(row.status).toBe('running');
    expect(row.result).toBeNull();
    expect(row.errorMessage).toBeNull();
    expect(row.updatedAt).toBe(STARTED);
  });

  it('explicit tenant scope fences unfenced complete/progress/fail; own tenant still works', () => {
    insertRunning(db, 'job-b', 'tenant-b');
    (queue as any).updateProgress('job-b', { phase: 'planted' }, undefined, 'tenant-a');
    expect((queue as any).markCompleted('job-b', { chunkCount: 99 }, undefined, 'tenant-a')).toBe(false);
    expect(queue.markFailed('job-b', 'planted', { permanent: true, tenantId: 'tenant-a' } as never)).toBe(false);
    expect(queue.getById('job-b')!.status).toBe('running');
    expect(queue.getById('job-b')!.result).toBeNull();

    (queue as any).updateProgress('job-b', { phase: 'crawling' }, undefined, 'tenant-b');
    expect(queue.getById('job-b')!.result).toEqual({ phase: 'crawling' });
    expect((queue as any).markCompleted('job-b', { chunkCount: 5 }, undefined, 'tenant-b')).toBe(true);
    expect(queue.getById('job-b')!.status).toBe('completed');
  });

  it('attemptFence stamps the owning tenant and the own-tenant fence still applies', () => {
    const jobB = insertRunning(db, 'job-b', 'tenant-b');
    const fence = attemptFence(jobB) as { tenantId?: string };
    expect(fence.tenantId).toBe('tenant-b');
    expect(queue.isCurrentAttempt('job-b', attemptFence(jobB))).toBe(true);
    expect(queue.markCompleted('job-b', { chunkCount: 3 }, attemptFence(jobB))).toBe(true);
    expect(queue.getById('job-b')!.status).toBe('completed');
  });

  it('unscoped legacy calls keep exact old behaviour', () => {
    insertRunning(db, 'job-legacy', 'tenant-b');
    queue.updateProgress('job-legacy', { phase: 'crawling' });
    expect(queue.getById('job-legacy')!.result).toEqual({ phase: 'crawling' });
    expect(queue.markFailed('job-legacy', 'real failure', { permanent: true })).toBe(true);
    expect(queue.getById('job-legacy')!.status).toBe('failed');
  });
});
