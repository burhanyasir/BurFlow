import { describe, it, expect } from 'vitest';
import {
  createDatabase, AsyncSqliteDatabase, TenantRepository, UserRepository,
} from '@conversation-engine/saas-core';
import {
  runReminderDispatchAllTenants, startReminderScheduler,
} from '../services/reminder-dispatch';
import { startAutopilotScheduler } from '../routes/copilot-autopilot';

// Hunt 1653 LATENCY: sup1632 named the residual — after the lead scan
// (sup1432), loadEntries (hunt1553) and reminder merges (sup1632) moved
// to the async pool, BOTH schedulers still enumerate tenants with an
// inline sync `SELECT id FROM tenants` on the Atomics.wait bridge:
// reminder tick every 5 min + boot tick, autopilot tick hourly. During
// a Neon stall that one bridge op blocks the event loop (watchdog +
// respawn/retry) before any per-tenant work even starts, freezing
// visitor chat — same intermittent-unavailable class.
//
// Fix shape: TenantRepository.listIds/listIdsAsync twins (verbatim SQL,
// shared constant), optional awaited listTenantIdsAsync seam on both
// scheduler dep shapes; index.ts passes it only when the pool is
// complete (asyncDb.query + listIdsAsync). Seam absent = exact sync
// enumeration. A seam error propagates to the existing tick catch —
// never a sync retry (a retry would re-block on the bridge the pool
// just failed on). Tenant order/set, per-tenant isolation and result
// shapes unchanged.

const emptyLeadRepo = () => ({
  searchLeads: (_tenantId: string, _params: Record<string, unknown>) => ({ leads: [], total: 0 }),
  findById: (_id: string) => null,
  updateLead: (_id: string, _tenantId: string, _updates: any) => null,
  mergeLeadMetadata: (_id: string, _tenantId: string, _mutate: any) => null,
});

const reminderDeps = (over: Record<string, unknown> = {}) => ({
  leadRepo: emptyLeadRepo(),
  send: async () => true,
  emailConfigured: true,
  ...over,
} as any);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('latency-1653 tenant enumeration rides the async pool', () => {
  it('reminder all-tenants: async seam used, sync enumeration never called', async () => {
    let syncCalls = 0;
    const scanned: string[] = [];
    const deps = reminderDeps({
      leadRepo: {
        ...emptyLeadRepo(),
        searchLeads: (tenantId: string) => { scanned.push(tenantId); return { leads: [], total: 0 }; },
      },
      listTenantIds: () => { syncCalls += 1; return ['sync-tenant']; },
      listTenantIdsAsync: async () => ['t1', 't2'],
    });
    const r = await runReminderDispatchAllTenants(deps);
    expect(syncCalls).toBe(0);
    expect(scanned).toEqual(['t1', 't2']);
    expect(r.sent).toBe(0);
    expect(r.truncated).toBe(false);
  });

  it('reminder all-tenants: no seam = exact sync enumeration (fallback guard)', async () => {
    const scanned: string[] = [];
    const deps = reminderDeps({
      leadRepo: {
        ...emptyLeadRepo(),
        searchLeads: (tenantId: string) => { scanned.push(tenantId); return { leads: [], total: 0 }; },
      },
      listTenantIds: () => ['only'],
    });
    const r = await runReminderDispatchAllTenants(deps);
    expect(scanned).toEqual(['only']);
    expect(r.sent).toBe(0);
  });

  it('reminder all-tenants: seam error propagates, never a sync retry', async () => {
    let syncCalls = 0;
    const deps = reminderDeps({
      listTenantIds: () => { syncCalls += 1; return ['t1']; },
      listTenantIdsAsync: async () => { throw new Error('pool down'); },
    });
    await expect(runReminderDispatchAllTenants(deps)).rejects.toThrow('pool down');
    expect(syncCalls).toBe(0);
  });

  it('reminder scheduler tick: async seam used, sync enumeration never called', async () => {
    let syncCalls = 0;
    let asyncCalls = 0;
    const deps = reminderDeps({
      listTenantIds: () => { syncCalls += 1; return []; },
      listTenantIdsAsync: async () => { asyncCalls += 1; return []; },
    });
    const timer = startReminderScheduler(deps, 5);
    try {
      await wait(60);
    } finally {
      if (timer) clearInterval(timer);
    }
    expect(asyncCalls).toBeGreaterThan(0);
    expect(syncCalls).toBe(0);
  });

  it('autopilot scheduler tick: async seam used, sync enumeration never called', async () => {
    let syncCalls = 0;
    let asyncCalls = 0;
    const deps = {
      listTenantIds: () => { syncCalls += 1; return []; },
      listTenantIdsAsync: async () => { asyncCalls += 1; return []; },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      await wait(60);
    } finally {
      if (timer) clearInterval(timer);
    }
    expect(asyncCalls).toBeGreaterThan(0);
    expect(syncCalls).toBe(0);
  });

  it('autopilot scheduler tick: seam error never falls back to sync enumeration', async () => {
    let syncCalls = 0;
    const rejections: unknown[] = [];
    const onRejection = (err: unknown) => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    const deps = {
      listTenantIds: () => { syncCalls += 1; return []; },
      listTenantIdsAsync: async () => { throw new Error('pool down'); },
    } as any;
    const timer = startAutopilotScheduler(deps, 5);
    try {
      await wait(60);
    } finally {
      if (timer) clearInterval(timer);
      process.off('unhandledRejection', onRejection);
    }
    expect(syncCalls).toBe(0);
  });

  it('TenantRepository listIds/listIdsAsync twins agree on a real DB', async () => {
    const db = createDatabase(':memory:');
    const userRepo = new UserRepository(db as any);
    const tenantRepo = new TenantRepository(db as any);
    const owner = userRepo.create({
      email: 'owner@example.com', password: 'x-password-1', name: 'Owner',
    } as any);
    const a = tenantRepo.create({ name: 'Alpha', ownerId: owner.id });
    const b = tenantRepo.create({ name: 'Beta', ownerId: owner.id });
    const asyncDb = new AsyncSqliteDatabase(db as any);
    const syncIds = (tenantRepo as any).listIds();
    const asyncIds = await (tenantRepo as any).listIdsAsync(asyncDb);
    expect([...syncIds].sort()).toEqual([a.id, b.id].sort());
    expect([...asyncIds].sort()).toEqual([...syncIds].sort());
  });
});
