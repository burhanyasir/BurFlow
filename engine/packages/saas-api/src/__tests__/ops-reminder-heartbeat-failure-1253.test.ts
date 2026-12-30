import { describe, it, expect, beforeEach } from 'vitest';
import { startReminderScheduler } from '../services/reminder-dispatch';
import {
  markBackgroundJob,
  backgroundJobStatuses,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Ops 1253: the reminder scheduler recorded its health heartbeat in
// the tick's `finally`, so a tick that failed outright — tenant
// enumeration throwing (DB/pool error) before any tenant was scanned
// — still refreshed lastTickAt every 5 minutes. staleJobs therefore
// never named bookingReminders, the backlog snapshot aged into
// unavailable (-1, which never degrades on its own), and
// /health/detailed read backgroundJobs healthy while every due
// reminder silently expired unsent. The heartbeat must mean "a tick
// actually completed", like the backlog snapshot already does
// (ops 1632: only a complete tick records). A failed tick leaves the
// seed/last-success stamp untouched so it ages into stale.

const emptyLeadRepo = () => ({
  searchLeads: (_tenantId: string, _params: Record<string, unknown>) => ({ leads: [], total: 0 }),
  findById: (_id: string) => null,
  updateLead: (_id: string, _tenantId: string, _updates: any) => null,
  mergeLeadMetadata: (_id: string, _tenantId: string, _mutate: any) => null,
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(2);
  }
}

const lastTickMs = (): number | null => {
  const iso = backgroundJobStatuses().lastTickAt.bookingReminders;
  return iso ? Date.parse(iso) : null;
};

describe('ops1253 reminder heartbeat only on completed tick', () => {
  beforeEach(() => {
    resetBackgroundJobStatuses();
    markBackgroundJob('bookingReminders', 'running');
  });

  it('a tick whose tenant enumeration throws does not refresh the heartbeat', async () => {
    let enumerations = 0;
    const deps = {
      leadRepo: emptyLeadRepo(),
      send: async () => true,
      emailConfigured: true,
      listTenantIds: () => {
        enumerations += 1;
        throw new Error('tenant list down');
      },
    } as any;
    const timer = startReminderScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      await waitFor(() => enumerations >= 3);
      await wait(30);
      // Failed ticks must not move the stamp: it ages into stale
      // (30m threshold) instead of reading fresh forever.
      expect(lastTickMs()).toBe(seed);
      const later = backgroundJobStatuses((seed as number) + 31 * 60_000);
      expect(later.staleJobs).toContain('bookingReminders');
      expect(later.status).toBe('degraded');
    } finally {
      if (timer) clearInterval(timer);
    }
  });

  it('a completed tick still refreshes the heartbeat (guard)', async () => {
    let scans = 0;
    const deps = {
      leadRepo: emptyLeadRepo(),
      send: async () => true,
      emailConfigured: true,
      listTenantIds: () => ['t1'],
      searchLeadsAsync: async () => { scans += 1; return { leads: [], total: 0 }; },
    } as any;
    const timer = startReminderScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      await waitFor(() => scans >= 1);
      await wait(30);
      expect(lastTickMs()).not.toBeNull();
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      if (timer) clearInterval(timer);
    }
  });

  it('heartbeat recovers once enumeration succeeds again', async () => {
    let enumerations = 0;
    let scans = 0;
    const deps = {
      leadRepo: emptyLeadRepo(),
      send: async () => true,
      emailConfigured: true,
      listTenantIds: () => {
        enumerations += 1;
        if (enumerations <= 2) throw new Error('tenant list down');
        return ['t1'];
      },
      searchLeadsAsync: async () => { scans += 1; return { leads: [], total: 0 }; },
    } as any;
    const timer = startReminderScheduler(deps, 5);
    try {
      const seed = lastTickMs();
      await waitFor(() => scans >= 1);
      await wait(30);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      if (timer) clearInterval(timer);
    }
  });
});
