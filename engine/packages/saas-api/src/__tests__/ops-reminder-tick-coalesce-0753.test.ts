import { describe, it, expect } from 'vitest';
import { startReminderScheduler } from '../services/reminder-dispatch';

// Ops 0753: the reminder scheduler was the only background loop with
// no overlap guard (autopilot ticking, webhook running, scan
// tickInFlight all skip). Its tick is also the heaviest: every
// tenant, up to 50k leads scanned each, sends sequential. A tick
// slower than the 5-min interval (many tenants, provider timeouts)
// did not skip the next interval — each interval enqueued another
// full all-tenants dispatch onto the serialised run chain, so stale
// ticks queued unboundedly and ran back-to-back redundant full
// scans, delaying the manual staff run behind them and hammering
// the DB exactly when it was already behind. Ticks now coalesce:
// an interval that fires while a tick is in flight is skipped (and
// records no heartbeat, so a wedged tick still ages into stale).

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

describe('ops0753 reminder scheduler tick coalescing', () => {
  it('intervals firing during a slow tick are skipped, not queued as stale full scans', async () => {
    let enumerations = 0;
    let scans = 0;
    let releaseFirstScan!: () => void;
    const firstScanGate = new Promise<void>((resolve) => { releaseFirstScan = resolve; });
    const deps = {
      leadRepo: emptyLeadRepo(),
      send: async () => true,
      emailConfigured: true,
      listTenantIds: () => { enumerations += 1; return ['t1']; },
      searchLeadsAsync: async () => {
        scans += 1;
        if (scans === 1) await firstScanGate;
        return { leads: [], total: 0 };
      },
    } as any;
    const timer = startReminderScheduler(deps, 5);
    try {
      await waitFor(() => scans >= 1);
      // ~12 intervals fire while the first tick is still scanning.
      await wait(60);
      expect(enumerations).toBe(1);
      expect(scans).toBe(1);
      // Guard releases on completion: the next interval ticks again.
      releaseFirstScan();
      await waitFor(() => enumerations >= 2);
      await waitFor(() => scans >= 2);
    } finally {
      releaseFirstScan();
      if (timer) clearInterval(timer);
    }
  });

  it('a tick that throws releases the guard — the next interval still runs', async () => {
    let enumerations = 0;
    let scans = 0;
    const deps = {
      leadRepo: emptyLeadRepo(),
      send: async () => true,
      emailConfigured: true,
      listTenantIds: () => {
        enumerations += 1;
        if (enumerations === 1) throw new Error('tenant list down');
        return ['t1'];
      },
      searchLeadsAsync: async () => { scans += 1; return { leads: [], total: 0 }; },
    } as any;
    const timer = startReminderScheduler(deps, 5);
    try {
      await waitFor(() => scans >= 1);
      expect(enumerations).toBeGreaterThanOrEqual(2);
    } finally {
      if (timer) clearInterval(timer);
    }
  });
});
