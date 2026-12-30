import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { KbIndexWorker } from '../workers/kb-index-worker';
import {
  markBackgroundJob,
  backgroundJobStatuses,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Ops 1553: KbIndexWorker.poll() recorded its health heartbeat when a
// poll BEGAN, before claimNext touched the DB. With kb_jobs
// unreachable (DB/pool down) every poll threw at claim, backed off
// (cap 5min, under the 15min stale threshold), and still refreshed
// lastTickAt — staleJobs never named kbIndex and the backlog probe
// off the same DB read -1 (never degrades), so /health/detailed read
// backgroundJobs healthy while no crawl job could ever be claimed.
// Same enumeration-failure masking class as reminder (ops 1253),
// autopilot (ops 1353) and webhook (ops 1453); kbIndex was the
// residual named in hunt-1453-ops. The heartbeat must mean "a claim
// cycle enumerated kb_jobs" (or both concurrency slots are busy with
// in-flight crawls, whose pile-up the 60m backlog probe names); a
// failed claim leaves the start seed / last-success stamp to age
// into stale.

const T0 = Date.parse('2026-12-29T00:00:00.000Z');
const MIN = 60_000;

const lastTickMs = (): number | null => {
  const iso = backgroundJobStatuses().lastTickAt.kbIndex;
  return iso ? Date.parse(iso) : null;
};

/** Fake SqlDatabase: only the claimNext statement is programmable. */
function fakeDb(claim: () => unknown): any {
  return {
    prepare: (sql: string) => ({
      get: () => (sql.includes('FOR UPDATE SKIP LOCKED') ? claim() : undefined),
      all: () => [],
      run: () => ({ changes: 0 }),
    }),
  };
}

describe('ops1553 kbIndex heartbeat only on successful claim cycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    resetBackgroundJobStatuses();
    markBackgroundJob('kbIndex', 'running');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls whose claim throws do not refresh the heartbeat; seed ages into stale', () => {
    let claims = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => { claims += 1; throw new Error('db down'); }),
    });
    worker.start();
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      // 20min of failing polls (backoff caps at 5min, stale is 15min).
      vi.advanceTimersByTime(20 * MIN);
      expect(claims).toBeGreaterThanOrEqual(5);
      expect(lastTickMs()).toBe(seed);
      const snap = backgroundJobStatuses();
      expect(snap.staleJobs).toContain('kbIndex');
      expect(snap.status).toBe('degraded');
    } finally {
      worker.stop();
    }
  });

  it('a poll that enumerates kb_jobs (no job due) refreshes the heartbeat (guard)', () => {
    const worker = new KbIndexWorker({ db: fakeDb(() => undefined) });
    worker.start();
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
      expect(backgroundJobStatuses().staleJobs).not.toContain('kbIndex');
    } finally {
      worker.stop();
    }
  });

  it('heartbeat resumes once claim recovers after failures', () => {
    let claims = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => {
        claims += 1;
        if (claims <= 3) throw new Error('db down');
        return undefined;
      }),
    });
    worker.start();
    try {
      const seed = lastTickMs();
      // Polls at 0s/30s/90s fail (backoff 30s/60s/120s): no refresh.
      vi.advanceTimersByTime(100_000);
      expect(claims).toBe(3);
      expect(lastTickMs()).toBe(seed);
      // Next poll (210s) claims cleanly: heartbeat resumes.
      vi.advanceTimersByTime(200_000);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      worker.stop();
    }
  });

  it('slots full with in-flight crawls still heartbeats (guard: backlog probe names pile-up)', () => {
    let n = 0;
    class HangingWorker extends KbIndexWorker {
      protected override async executeCrawlJob(): Promise<Record<string, unknown>> {
        return new Promise<Record<string, unknown>>(() => {});
      }
    }
    const worker = new HangingWorker({
      db: fakeDb(() => {
        n += 1;
        return {
          id: `job-${n}`, tenant_id: 't1', job_type: 'crawl', status: 'running',
          website_url: 'https://example.com', max_depth: 2, max_pages: 20,
          payload: '{}', result: null, error_message: null, retry_count: 0,
          max_retries: 3, next_retry_at: null,
          started_at: new Date(T0).toISOString(), completed_at: null,
          created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(),
        };
      }),
    });
    worker.start();
    try {
      const seed = lastTickMs();
      expect(n).toBeGreaterThanOrEqual(1);
      // Both slots wedged in crawls that never settle: polls keep
      // heartbeating (loop alive); oldest-due backlog, not staleness,
      // is the signal for this shape (ops 1432).
      vi.advanceTimersByTime(20 * MIN);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
      expect(backgroundJobStatuses().staleJobs).not.toContain('kbIndex');
    } finally {
      worker.stop();
    }
  });
});
