import { randomUUID } from 'crypto';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import type { SqlDatabase } from '@conversation-engine/saas-core';

const baseLogger = createLogger('saas-api:kb-job-queue');

// ─── Types ────────────────────────────────────────────────────────

export interface KbJob {
  id: string;
  tenantId: string;
  jobType: 'crawl' | 'reindex' | 'delete';
  status: 'pending' | 'running' | 'completed' | 'failed';
  websiteUrl: string | null;
  maxDepth: number;
  maxPages: number;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Identifies one claim of a job. A lease reclaim increments
 * retry_count and the next claim rewrites started_at, so a zombie
 * attempt (timed out / presumed dead but still running) never
 * matches the current attempt's fence and cannot write progress,
 * completion, or failure over the retry that replaced it.
 */
export interface KbJobAttemptFence {
  startedAt: string | null;
  retryCount: number;
  // security121: owning tenant, stamped by attemptFence(job) so every
  // worker write is tenant-fenced in SQL — a caller holding a foreign
  // job id (with a matching started_at/retry_count) can no longer
  // heartbeat/complete/fail/release another tenant's job. Optional so
  // hand-built legacy fences keep exact old behaviour.
  tenantId?: string;
}

export function attemptFence(job: KbJob): KbJobAttemptFence {
  return { startedAt: job.startedAt, retryCount: job.retryCount, tenantId: job.tenantId };
}

/** security121: SQL tenant fence fragment + params for a scope. */
function tenantFence(tenantId?: string): { sql: string; args: string[] } {
  return tenantId ? { sql: ' AND tenant_id = ?', args: [tenantId] } : { sql: '', args: [] };
}

export interface EnqueueCrawlJobOpts {
  tenantId: string;
  websiteUrl: string;
  maxDepth?: number;
  maxPages?: number;
  payload?: Record<string, unknown>;
}

// ─── Queue Class ──────────────────────────────────────────────────

/**
 * PostgreSQL-backed job queue for KB indexing jobs.
 *
 * Design principles:
 * - Uses SELECT … FOR UPDATE SKIP LOCKED for safe concurrent polling.
 * - Exponential backoff on retry (1min → 5min → 15min → …).
 * - Jobs are idempotent by (tenant_id, website_url) for pending/running.
 */
export class KbJobQueue {
  private db: SqlDatabase;

  /**
   * A running job whose heartbeat (updated_at, bumped by progress
   * updates) is older than this is presumed dead — worker crash,
   * deploy, or a crawl that outlived its timeout. Default 10 min:
   * comfortably above the worker's 3-min job timeout.
   */
  static readonly DEFAULT_LEASE_MS = 600_000;

  constructor(db: SqlDatabase) {
    this.db = db;
  }

  // ── Enqueue ───────────────────────────────────────────────────

  /**
   * Enqueue a crawl job.  If a pending/running crawl job already exists for
   * the same tenant+URL, returns the existing job instead of duplicating.
   */
  enqueueCrawl(opts: EnqueueCrawlJobOpts): KbJob {
    const log = createContextLogger(baseLogger);
    try { this.reclaimStaleRunning(); } catch { /* lease reclaim is best-effort here */ }

    // Deduplicate: return existing pending/running job for same tenant+URL
    const existing = this.db.prepare(
      `SELECT id FROM kb_jobs
       WHERE tenant_id = ? AND website_url = ? AND status IN ('pending', 'running')
       LIMIT 1`
    ).get(opts.tenantId, opts.websiteUrl) as { id: string } | undefined;

    if (existing) {
      log.info({ jobId: existing.id, tenantId: opts.tenantId }, 'Dedup: returning existing job');
      return this.getById(existing.id)!;
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    const job: KbJob = {
      id,
      tenantId: opts.tenantId,
      jobType: 'crawl',
      status: 'pending',
      websiteUrl: opts.websiteUrl,
      maxDepth: opts.maxDepth ?? 2,
      maxPages: opts.maxPages ?? 20,
      payload: opts.payload ?? {},
      result: null,
      errorMessage: null,
      retryCount: 0,
      maxRetries: 3,
      nextRetryAt: null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.db.prepare(
      `INSERT INTO kb_jobs (id, tenant_id, job_type, status, website_url, max_depth, max_pages, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      job.id, job.tenantId, job.jobType, job.status,
      job.websiteUrl, job.maxDepth, job.maxPages,
      JSON.stringify(job.payload), job.createdAt, job.updatedAt,
    );

    log.info({ jobId: id, tenantId: opts.tenantId, url: opts.websiteUrl }, 'Enqueued crawl job');
    return job;
  }

  // ── Lease reclaim ─────────────────────────────────────────────

  /**
   * Reclaim jobs stuck in 'running' past their lease. Without this a
   * worker crash/deploy leaves the job running forever — and the
   * enqueue dedupe then blocks every future crawl for that
   * tenant+URL. Reclaimed jobs go back to 'pending' (retry count +1)
   * or 'failed' when retries are exhausted. The UPDATE is fenced on
   * the observed updated_at so a job that heartbeated between the
   * SELECT and the UPDATE is never stolen from a live worker.
   * Returns the number of jobs reclaimed.
   */
  reclaimStaleRunning(leaseMs = KbJobQueue.DEFAULT_LEASE_MS, now = new Date()): number {
    const log = createContextLogger(baseLogger);
    const cutoff = new Date(now.getTime() - leaseMs).toISOString();
    const stale = this.db.prepare(
      `SELECT id, retry_count, max_retries, updated_at, started_at, created_at FROM kb_jobs
       WHERE status = 'running' AND COALESCE(updated_at, started_at, created_at) < ?
       ORDER BY created_at ASC LIMIT 100`,
    ).all(cutoff) as Array<Record<string, unknown>>;
    let reclaimed = 0;
    for (const row of stale) {
      const retryCount = Number(row.retry_count || 0);
      const maxRetries = Number(row.max_retries ?? 3);
      const heartbeat = (row.updated_at as string) || (row.started_at as string) || (row.created_at as string);
      const error = `Job lease expired (no heartbeat since ${heartbeat}); worker presumed dead`;
      let result: { changes?: number };
      if (retryCount < maxRetries) {
        result = this.db.prepare(
          `UPDATE kb_jobs
           SET status = 'pending', error_message = ?, retry_count = retry_count + 1,
               next_retry_at = ?, started_at = NULL, updated_at = ?
           WHERE id = ? AND status = 'running' AND COALESCE(updated_at, started_at, created_at) = ?`,
        ).run(error, now.toISOString(), now.toISOString(), row.id, heartbeat) as { changes?: number };
      } else {
        result = this.db.prepare(
          `UPDATE kb_jobs
           SET status = 'failed', error_message = ?, completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'running' AND COALESCE(updated_at, started_at, created_at) = ?`,
        ).run(error, now.toISOString(), now.toISOString(), row.id, heartbeat) as { changes?: number };
      }
      if ((result.changes ?? 0) > 0) {
        reclaimed++;
        log.warn({ jobId: row.id, retryCount: retryCount + 1 }, 'Reclaimed stale running kb job');
      }
    }
    return reclaimed;
  }

  // ── Poll ──────────────────────────────────────────────────────

  /**
   * Claim the next pending job (FOR UPDATE SKIP LOCKED).
   * Returns null when no jobs are available.
   */
  claimNext(): KbJob | null {
    const now = new Date().toISOString();
    const row = this.db.prepare(
      `UPDATE kb_jobs
       SET status = 'running', started_at = ?, updated_at = ?
       WHERE id = (
         SELECT id FROM kb_jobs
         WHERE status = 'pending'
           AND (next_retry_at IS NULL OR next_retry_at <= ?)
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`
    ).get(now, now, now) as Record<string, unknown> | undefined;

    return row ? this.rowToJob(row) : null;
  }

  // ── Complete / Fail ───────────────────────────────────────────

  /**
   * True only while `fence` is still the live claim: job running,
   * same started_at, same retry_count. Workers check this before
   * any knowledge write (persist/sweep) so a superseded attempt
   * cannot write over its own retry.
   */
  isCurrentAttempt(jobId: string, fence: KbJobAttemptFence): boolean {
    const tf = tenantFence(fence.tenantId);
    const row = this.db.prepare(
      `SELECT id FROM kb_jobs
       WHERE id = ? AND status = 'running' AND started_at IS NOT DISTINCT FROM ? AND retry_count = ?${tf.sql}`,
    ).get(jobId, fence.startedAt, fence.retryCount, ...tf.args) as { id: string } | undefined;
    return !!row;
  }

  markCompleted(jobId: string, result: Record<string, unknown>, fence?: KbJobAttemptFence, tenantId?: string): boolean {
    const now = new Date().toISOString();
    const tf = tenantFence(tenantId ?? fence?.tenantId);
    const res = fence
      ? this.db.prepare(
        `UPDATE kb_jobs SET status = 'completed', result = ?, completed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'running' AND started_at IS NOT DISTINCT FROM ? AND retry_count = ?${tf.sql}`,
      ).run(JSON.stringify(result), now, now, jobId, fence.startedAt, fence.retryCount, ...tf.args) as { changes?: number }
      : this.db.prepare(
        `UPDATE kb_jobs SET status = 'completed', result = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'${tf.sql}`,
      ).run(JSON.stringify(result), now, now, jobId, ...tf.args) as { changes?: number };
    const applied = (res.changes ?? 0) > 0;
    if (applied) createContextLogger(baseLogger).info({ jobId }, 'Job completed');
    else createContextLogger(baseLogger).warn({ jobId }, 'markCompleted ignored — attempt superseded');
    return applied;
  }

  /**
   * Record live progress (pages crawled, chunks stored, …) on a running
   * job so status endpoints can surface it before completion. Stored in
   * the result column; markCompleted overwrites it with the final result.
   */
  updateProgress(jobId: string, progress: Record<string, unknown>, fence?: KbJobAttemptFence, tenantId?: string): void {
    try {
      const tf = tenantFence(tenantId ?? fence?.tenantId);
      if (fence) {
        // Fenced: a superseded attempt must not heartbeat the lease
        // (updated_at) of the retry that replaced it.
        this.db.prepare(
          `UPDATE kb_jobs SET result = ?, updated_at = ?
           WHERE id = ? AND status = 'running' AND started_at IS NOT DISTINCT FROM ? AND retry_count = ?${tf.sql}`,
        ).run(JSON.stringify(progress), new Date().toISOString(), jobId, fence.startedAt, fence.retryCount, ...tf.args);
      } else {
        this.db.prepare(
          `UPDATE kb_jobs SET result = ?, updated_at = ? WHERE id = ? AND status = 'running'${tf.sql}`,
        ).run(JSON.stringify(progress), new Date().toISOString(), jobId, ...tf.args);
      }
    } catch { /* progress is best-effort */ }
  }

  /**
   * Shutdown release: the worker is stopping, the job did not fail.
   * Back to pending due immediately WITHOUT burning a retry attempt
   * (frequent deploys must not exhaust a job's retries). Fenced so a
   * superseded attempt cannot release its replacement.
   */
  releaseForShutdown(jobId: string, fence: KbJobAttemptFence): boolean {
    const now = new Date().toISOString();
    const tf = tenantFence(fence.tenantId);
    const res = this.db.prepare(
      `UPDATE kb_jobs
       SET status = 'pending', error_message = ?, next_retry_at = ?, started_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'running' AND started_at IS NOT DISTINCT FROM ? AND retry_count = ?${tf.sql}`,
    ).run('Interrupted by worker shutdown; will resume', now, now, jobId, fence.startedAt, fence.retryCount, ...tf.args) as { changes?: number };
    return (res.changes ?? 0) > 0;
  }

  markFailed(jobId: string, error: string, opts?: { permanent?: boolean; fence?: KbJobAttemptFence; tenantId?: string }): boolean {
    const log = createContextLogger(baseLogger);
    // security121: scoped read — a foreign job is indistinguishable
    // from missing and never reaches the fail/retry writes below.
    const scopeTenantId = opts?.tenantId ?? opts?.fence?.tenantId;
    const job = this.getById(jobId, scopeTenantId);
    if (!job || job.status !== 'running') return false;
    if (opts?.fence && (job.startedAt !== opts.fence.startedAt || job.retryCount !== opts.fence.retryCount)) {
      log.warn({ jobId }, 'markFailed ignored — attempt superseded');
      return false;
    }
    const tf = tenantFence(scopeTenantId);
    const fenceSql = (opts?.fence ? ' AND started_at IS NOT DISTINCT FROM ? AND retry_count = ?' : '') + tf.sql;
    const fenceArgs = [...(opts?.fence ? [opts.fence.startedAt, opts.fence.retryCount] : []), ...tf.args];

    // Deterministic failures (e.g. crawl produced zero chunks) will not
    // fix themselves on retry — fail visibly at once instead of hiding
    // behind three backoff retries.
    if (!opts?.permanent && job.retryCount < job.maxRetries) {
      // Exponential backoff: 1min, 5min, 15min
      const backoffMs = [60_000, 300_000, 900_000][job.retryCount] || 900_000;
      const nextRetry = new Date(Date.now() + backoffMs).toISOString();
      const now = new Date().toISOString();

      const res = this.db.prepare(
        `UPDATE kb_jobs
         SET status = 'pending', error_message = ?, retry_count = retry_count + 1,
             next_retry_at = ?, updated_at = ?
         WHERE id = ? AND status = 'running'${fenceSql}`,
      ).run(error, nextRetry, now, jobId, ...fenceArgs) as { changes?: number };
      if ((res.changes ?? 0) > 0) {
        log.warn({ jobId, retryCount: job.retryCount + 1, nextRetry }, 'Job failed — scheduling retry');
        return true;
      }
      return false;
    } else {
      const now = new Date().toISOString();
      const res = this.db.prepare(
        `UPDATE kb_jobs SET status = 'failed', error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'${fenceSql}`,
      ).run(error, now, now, jobId, ...fenceArgs) as { changes?: number };
      if ((res.changes ?? 0) > 0) {
        log.error({ jobId, error }, 'Job failed permanently after max retries');
        return true;
      }
      return false;
    }
  }

  // ── Cleanup ──────────────────────────────────────────────────

  /**
   * Purge completed/failed jobs older than `retentionDays`.
   * Uses batched deletes (500 rows per batch) to avoid holding a long
   * exclusive lock on the table.  Active jobs (`pending` / `running`)
   * are never touched.
   *
   * Returns the total number of rows deleted.
   */
  purgeOldJobs(retentionDays = 30): number {
    const log = createContextLogger(baseLogger);
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    const BATCH_SIZE = 500;
    let totalDeleted = 0;

    // Loop until no more stale rows remain
    for (;;) {
      const result = this.db.prepare(
        `DELETE FROM kb_jobs
         WHERE id IN (
           SELECT id FROM kb_jobs
           WHERE status IN ('completed', 'failed')
             AND updated_at < ?
           LIMIT ?
         )`
      ).run(cutoff, BATCH_SIZE);

      const deleted = (result as { changes: number }).changes ?? 0;
      totalDeleted += deleted;

      // Fewer than a full batch means we're done
      if (deleted < BATCH_SIZE) break;
    }

    if (totalDeleted > 0) {
      log.info({ totalDeleted, retentionDays }, 'Purged old kb_jobs records');
    }
    return totalDeleted;
  }

  // ── Helpers ───────────────────────────────────────────────────

  // security121: optional tenantId scopes the id-keyed read in SQL —
  // the crawl-status route compared tenantId only after loading the
  // foreign row (payload/result/error). Unscoped legacy calls unchanged.
  getById(id: string, tenantId?: string): KbJob | null {
    const tf = tenantFence(tenantId);
    const row = this.db.prepare(`SELECT * FROM kb_jobs WHERE id = ?${tf.sql}`).get(id, ...tf.args) as Record<string, unknown> | undefined;
    return row ? this.rowToJob(row) : null;
  }

  listByTenant(tenantId: string, limit = 20): KbJob[] {
    const rows = this.db.prepare(
      'SELECT * FROM kb_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(tenantId, limit) as Record<string, unknown>[];
    return rows.map(r => this.rowToJob(r));
  }

  /**
   * Due-job backlog for health (ops 1432): count + oldest due-since
   * instant, mirroring the exact claimable predicates — claimNext
   * (pending, retry due) plus reclaimStaleRunning (running past its
   * lease with retries left, reclaimable back to pending). Due-since
   * is COALESCE(next_retry_at, created_at) for pending so legit
   * retry backoff never trips the age, and heartbeat + lease for
   * running so a live long crawl only counts once its lease has
   * actually expired. Counts/ages only — no tenant/job ids (this
   * feeds an unauthenticated health endpoint via the registry).
   */
  dueJobBacklog(now = new Date()): { dueCount: number; oldestDueAt: string | null } {
    const nowIso = now.toISOString();
    const pending = this.db.prepare(
      `SELECT COUNT(*) AS c, MIN(COALESCE(next_retry_at, created_at)) AS oldest
       FROM kb_jobs
       WHERE status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?)`,
    ).get(nowIso) as any;
    const leaseCutoff = new Date(now.getTime() - KbJobQueue.DEFAULT_LEASE_MS).toISOString();
    const leased = this.db.prepare(
      `SELECT COUNT(*) AS c, MIN(COALESCE(updated_at, started_at, created_at)) AS oldest_heartbeat
       FROM kb_jobs
       WHERE status = 'running' AND retry_count < max_retries
         AND COALESCE(updated_at, started_at, created_at) < ?`,
    ).get(leaseCutoff) as any;
    const candidates: string[] = [];
    if (pending?.oldest) candidates.push(pending.oldest as string);
    if (leased?.oldest_heartbeat) {
      const dueMs = Date.parse(leased.oldest_heartbeat as string) + KbJobQueue.DEFAULT_LEASE_MS;
      if (Number.isFinite(dueMs)) candidates.push(new Date(dueMs).toISOString());
    }
    candidates.sort();
    return {
      dueCount: Number(pending?.c || 0) + Number(leased?.c || 0),
      oldestDueAt: candidates[0] ?? null,
    };
  }

  getStats(): { pending: number; running: number; completed: number; failed: number } {
    const row = this.db.prepare(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending') AS pending,
         COUNT(*) FILTER (WHERE status = 'running')  AS running,
         COUNT(*) FILTER (WHERE status = 'completed') AS completed,
         COUNT(*) FILTER (WHERE status = 'failed')    AS failed
       FROM kb_jobs`
    ).get() as any;
    return { pending: row.pending || 0, running: row.running || 0, completed: row.completed || 0, failed: row.failed || 0 };
  }

  private rowToJob(row: Record<string, unknown>): KbJob {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      jobType: row.job_type as KbJob['jobType'],
      status: row.status as KbJob['status'],
      websiteUrl: row.website_url as string | null,
      maxDepth: row.max_depth as number,
      maxPages: row.max_pages as number,
      payload: safeParseJson(row.payload as string),
      result: row.result ? safeParseJson(row.result as string) : null,
      errorMessage: row.error_message as string | null,
      retryCount: row.retry_count as number,
      maxRetries: row.max_retries as number,
      nextRetryAt: row.next_retry_at as string | null,
      startedAt: row.started_at as string | null,
      completedAt: row.completed_at as string | null,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }
}

function safeParseJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}
