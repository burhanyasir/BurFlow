import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { startAutopilotScheduler } from '../routes/copilot-autopilot';
import {
  markBackgroundJob,
  backgroundJobStatuses,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Ops 1353: the autopilot scheduler recorded its health heartbeat
// when a tick BEGAN and again in the tick's `finally`, so a tick that
// failed outright — tenant enumeration throwing (DB/pool error)
// before any tenant was scanned, the one failure the per-tenant catch
// does not absorb — still refreshed lastTickAt every hour. staleJobs
// therefore never named autopilot and /health/detailed read
// backgroundJobs healthy while no follow-up/ROI tick ever ran;
// autopilot has no backlog probe to contradict the heartbeat (queued
// age is owner inaction by design). The enumeration throw also
// escaped the timer as an unhandled rejection every hour, unlike the
// reminder scheduler's caught tick (ops 1253 twin). The heartbeat
// must mean "enumeration succeeded and the tick ran"; a failed tick
// leaves the seed/last-success stamp untouched so it ages into
// stale, and the failure is logged, not leaked as a rejection.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(2);
  }
}

const lastTickMs = (): number | null => {
  const iso = backgroundJobStatuses().lastTickAt.autopilot;
  return iso ? Date.parse(iso) : null;
};

describe('ops1353 autopilot heartbeat only on enumerated tick', () => {
  const savedEnv = process.env.AUTOPILOT_SCHEDULER;
  beforeEach(() => {
    delete process.env.AUTOPILOT_SCHEDULER;
    resetBackgroundJobStatuses();
    markBackgroundJob('autopilot', 'running');
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.AUTOPILOT_SCHEDULER;
    else process.env.AUTOPILOT_SCHEDULER = savedEnv;
  });

  it('a tick whose tenant enumeration throws does not refresh the heartbeat', async () => {
    let enumerations = 0;
    const rejections: unknown[] = [];
    const onRejection = (err: unknown) => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    const deps = {
      listTenantIds: () => { throw new Error('sync must not be called'); },
      listTenantIdsAsync: async () => {
        enumerations += 1;
        throw new Error('tenant list down');
      },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      // Guard releases after each failed tick: enumeration retries.
      await waitFor(() => enumerations >= 3);
      await wait(30);
      // Failed ticks must not move the stamp: it ages into stale
      // (3h threshold) instead of reading fresh forever.
      expect(lastTickMs()).toBe(seed);
      const later = backgroundJobStatuses((seed as number) + 3 * 60 * 60_000 + 60_000);
      expect(later.staleJobs).toContain('autopilot');
      expect(later.status).toBe('degraded');
    } finally {
      if (timer) clearInterval(timer);
      process.off('unhandledRejection', onRejection);
    }
  });

  it('a failed enumeration is caught and logged, not an unhandled rejection', async () => {
    let enumerations = 0;
    const rejections: unknown[] = [];
    const onRejection = (err: unknown) => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    const deps = {
      listTenantIds: () => [],
      listTenantIdsAsync: async () => {
        enumerations += 1;
        throw new Error('pool down');
      },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      await waitFor(() => enumerations >= 3);
      await wait(30);
      expect(rejections).toEqual([]);
    } finally {
      if (timer) clearInterval(timer);
      process.off('unhandledRejection', onRejection);
    }
  });

  it('a completed tick still refreshes the heartbeat (guard)', async () => {
    let enumerations = 0;
    const deps = {
      listTenantIds: () => [],
      listTenantIdsAsync: async () => { enumerations += 1; return []; },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      await waitFor(() => enumerations >= 1);
      await wait(30);
      expect(lastTickMs()).not.toBeNull();
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      if (timer) clearInterval(timer);
    }
  });

  it('heartbeat recovers once enumeration succeeds again', async () => {
    let enumerations = 0;
    const rejections: unknown[] = [];
    const onRejection = (err: unknown) => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    const deps = {
      listTenantIds: () => [],
      listTenantIdsAsync: async () => {
        enumerations += 1;
        if (enumerations <= 2) throw new Error('tenant list down');
        return [];
      },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      await waitFor(() => enumerations >= 3);
      await wait(30);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      if (timer) clearInterval(timer);
      process.off('unhandledRejection', onRejection);
    }
  });
});
