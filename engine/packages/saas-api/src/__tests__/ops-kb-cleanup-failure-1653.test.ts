import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { KbIndexWorker } from '../workers/kb-index-worker';
import {
  markBackgroundJob,
  backgroundJobStatuses,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Ops 1653: KbIndexWorker.runCleanup() (daily purgeOldJobs retention
// sweep) was log-only on failure and retried only on the next 24h
// interval tick. A cleanup-specific failure while claims still work
// (DELETE permission/timeout on a bloated kb_jobs, transient DB
// not-ready at boot) therefore read /health/detailed backgroundJobs
// healthy forever while completed/failed rows accumulated past the
// 30d retention — the residual named in hunt-1553-ops. Cleanup must
// retry with bounded backoff instead of waiting a full day, and
// repeated failure must surface in the health snapshot
// (cleanupFailingJobs + cleanupLastSuccessAt, degraded), resetting
// on the first success. Counts/timestamps only, no error text
// (unauthenticated endpoint).

const T0 = Date.parse('2026-12-29T00:00:00.000Z');
const HOUR = 60 * 60_000;

/** Fake SqlDatabase: claim enumerates cleanly, purge is programmable. */
function fakeDb(purge: () => { changes: number }): any {
  return {
    prepare: (sql: string) => ({
      get: () => undefined,
      all: () => [],
      run: () => (sql.includes('DELETE FROM kb_jobs') ? purge() : { changes: 0 }),
    }),
  };
}

describe('ops1653 kb cleanup failure retries + health-visible', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    resetBackgroundJobStatuses();
    for (const name of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup'] as const) {
      markBackgroundJob(name, 'running');
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('failing cleanup retries with backoff (not 24h) and degrades health after 3 failures', () => {
    let attempts = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => { attempts += 1; throw new Error('delete denied'); }),
    });
    worker.start();
    try {
      expect(attempts).toBe(1); // boot attempt
      // Bounded retry: 1h, then 2h — not the next daily tick.
      vi.advanceTimersByTime(HOUR);
      expect(attempts).toBe(2);
      vi.advanceTimersByTime(2 * HOUR);
      expect(attempts).toBe(3);
      const snap = backgroundJobStatuses() as any;
      expect(snap.cleanupFailingJobs).toContain('kbIndex');
      expect(snap.cleanupLastSuccessAt.kbIndex).toBeNull();
      expect(snap.status).toBe('degraded');
      // Claims still enumerate fine: this is cleanup-only failure,
      // the poll heartbeat must not be the thing naming it.
      expect(snap.staleJobs).not.toContain('kbIndex');
    } finally {
      worker.stop();
    }
  });

  it('transient boot failure recovers on retry: success resets health, next sweep is daily', () => {
    let attempts = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => {
        attempts += 1;
        if (attempts === 1) throw new Error('db not ready at boot');
        return { changes: 0 };
      }),
    });
    worker.start();
    try {
      expect(attempts).toBe(1);
      vi.advanceTimersByTime(HOUR);
      expect(attempts).toBe(2);
      const snap = backgroundJobStatuses() as any;
      expect(snap.cleanupFailingJobs).not.toContain('kbIndex');
      expect(Date.parse(snap.cleanupLastSuccessAt.kbIndex)).toBe(T0 + HOUR);
      // Back on the daily cadence after success.
      vi.advanceTimersByTime(23 * HOUR);
      expect(attempts).toBe(2);
      vi.advanceTimersByTime(HOUR);
      expect(attempts).toBe(3);
    } finally {
      worker.stop();
    }
  });

  it('healthy cleanup stays daily and records last success (guard)', () => {
    let attempts = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => { attempts += 1; return { changes: 0 }; }),
    });
    worker.start();
    try {
      expect(attempts).toBe(1);
      const snap = backgroundJobStatuses() as any;
      expect(snap.cleanupFailingJobs).toEqual([]);
      expect(Date.parse(snap.cleanupLastSuccessAt.kbIndex)).toBe(T0);
      vi.advanceTimersByTime(24 * HOUR - 1);
      expect(attempts).toBe(1);
      vi.advanceTimersByTime(1);
      expect(attempts).toBe(2);
    } finally {
      worker.stop();
    }
  });

  it('stop() cancels a pending cleanup retry (guard)', () => {
    let attempts = 0;
    const worker = new KbIndexWorker({
      db: fakeDb(() => { attempts += 1; throw new Error('delete denied'); }),
    });
    worker.start();
    expect(attempts).toBe(1);
    worker.stop();
    vi.advanceTimersByTime(48 * HOUR);
    expect(attempts).toBe(1);
  });
});
