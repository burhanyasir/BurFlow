import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import { createLeadRoutes } from '../routes/leads';

// Sup 1432 (Team 3 LATENCY): lat1232 named the residual — reminder
// dispatch (5-min scheduler tick for EVERY tenant + staff manual run)
// paged scanLeadsForReminders sync: up to 50 pages x 1000 rows on the
// Atomics.wait bridge per tenant, even though prod wires asyncDb and
// searchLeadsAsync exists since sup1032. Every tick froze widget
// visitors behind the bridge paging, tenant after tenant.
//
// Fix shape: optional awaited searchLeadsAsync seam on
// ReminderDispatchDeps; dispatch drives an async paged scan with
// identical page size / 50-page cap / break / truncated flag when the
// seam is present, exact sync scan otherwise. Both callers (index.ts
// scheduler, routes/leads.ts manual run) pass the seam only when the
// pool is complete (asyncDb get+query + searchLeadsAsync). A pool
// error propagates (manual run 500, scheduler per-tenant catch logs)
// — never a sync retry, never a partial scan. Result shape, consent/
// claim/send rules unchanged. Claim/outcome metadata merges, tenant
// list and reply-to/name lookups stay sync — named residuals.

const NOW = new Date('2026-12-19T10:30:00.000Z');

const dueLead = (id: string, tenantId: string) => ({
  id, tenantId, email: 'ali@example.com', name: 'Ali',
  metadata: {
    consent: true,
    bookingRequests: [{
      id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
      email: 'ali@example.com', date: '2026-12-20', time: '10:00',
      timezone: 'Asia/Karachi',
      reminders: [{
        id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
        dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
        timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
        status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
      }],
    }],
  },
});

/** Paged repo (hunt0653 shape) with sync/async call counting. */
function pagedRepo(tenants: Record<string, { filler: number; tail: any[] }>) {
  const store = new Map<string, any>();
  for (const t of Object.values(tenants)) {
    for (const l of t.tail) store.set(l.id, structuredClone(l));
  }
  const counts = { sync: 0, async: 0, asyncTenants: [] as string[] };
  const page = (tenantId: string, params: Record<string, unknown>) => {
    const spec = tenants[tenantId] || { filler: 0, tail: [] };
    const total = spec.filler + spec.tail.length;
    const p = Number(params.page) || 1;
    const limit = Number(params.limit) || 1000;
    const start = (p - 1) * limit;
    const leads: any[] = [];
    for (let i = start; i < Math.min(start + limit, total); i++) {
      leads.push(i < spec.filler
        ? { id: `${tenantId}-filler-${i}`, tenantId, email: null, name: null, metadata: {} }
        : structuredClone(spec.tail[i - spec.filler]));
    }
    return { leads, total };
  };
  return {
    store, counts,
    findById: (id: string) => {
      const lead = store.get(id);
      return lead ? structuredClone(lead) : null;
    },
    searchLeads: (tenantId: string, params: Record<string, unknown>) => {
      counts.sync += 1;
      return page(tenantId, params);
    },
    searchLeadsAsyncSeam: async (tenantId: string, params: Record<string, unknown>) => {
      counts.async += 1;
      counts.asyncTenants.push(tenantId);
      return page(tenantId, params);
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}

const baseDeps = (repo: any, sent: any[] = []) => ({
  leadRepo: repo as any,
  emailConfigured: true,
  now: () => NOW,
  send: async (p: any) => { sent.push(p); return true; },
});

describe('sup1432 reminder dispatch scan rides the async pool', () => {
  it('pool seam: multi-page scan async only, due reminder sent, shape/coverage exact', async () => {
    const repo = pagedRepo({
      big: { filler: 2500, tail: [dueLead('due-1', 'big')] },
      other: { filler: 0, tail: [dueLead('due-other', 'other')] },
    });
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant(
      { ...baseDeps(repo, sent), searchLeadsAsync: repo.searchLeadsAsyncSeam } as any, 'big');
    expect(repo.counts.sync).toBe(0);
    expect(repo.counts.async).toBe(3); // 2501 leads, 1000/page
    expect(repo.counts.asyncTenants).toEqual(['big', 'big', 'big']);
    expect(result).toEqual({
      sent: 1, failed: 0, retryScheduled: 0, expired: 0,
      skippedOptOut: 0, skippedNoConsent: 0, skippedNoEmail: 0,
      skippedEmailNotConfigured: 0, skippedRateLimited: 0,
      scannedLeads: 2501, totalLeads: 2501, truncated: false,
    });
    expect(sent).toHaveLength(1);
    // Other tenant untouched: its reminder still queued, never sent.
    expect(repo.store.get('due-other').metadata.bookingRequests[0].reminders[0].status).toBe('queued');
    expect(repo.store.get('due-1').metadata.bookingRequests[0].reminders[0].status).toBe('sent');
  });

  it('no seam: exact sync fallback, identical result', async () => {
    const repo = pagedRepo({ big: { filler: 2500, tail: [dueLead('due-1', 'big')] } });
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant(baseDeps(repo, sent) as any, 'big');
    expect(repo.counts.sync).toBe(3);
    expect(repo.counts.async).toBe(0);
    expect(result.sent).toBe(1);
    expect(result.scannedLeads).toBe(2501);
    expect(result.totalLeads).toBe(2501);
    expect(result.truncated).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('pool seam past 50k: truncated honesty identical, 50 async pages, zero sync', async () => {
    const repo = pagedRepo({ big: { filler: 50_000, tail: [dueLead('oldest', 'big')] } });
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant(
      { ...baseDeps(repo, sent), searchLeadsAsync: repo.searchLeadsAsyncSeam } as any, 'big');
    expect(repo.counts.sync).toBe(0);
    expect(repo.counts.async).toBe(50);
    expect(result.scannedLeads).toBe(50_000);
    expect(result.totalLeads).toBe(50_001);
    expect(result.truncated).toBe(true);
    expect(result.sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('pool error: propagates, no sync retry, nothing sent', async () => {
    const repo = pagedRepo({ big: { filler: 0, tail: [dueLead('due-1', 'big')] } });
    const sent: any[] = [];
    await expect(runReminderDispatchForTenant({
      ...baseDeps(repo, sent),
      searchLeadsAsync: async () => { throw new Error('pool down'); },
    } as any, 'big')).rejects.toThrow('pool down');
    expect(repo.counts.sync).toBe(0);
    expect(sent).toHaveLength(0);
    expect(repo.store.get('due-1').metadata.bookingRequests[0].reminders[0].status).toBe('queued');
  });
});

// Manual-run route wiring: real repos, counting wrappers (lat1153 style).
let seq = 0;
async function call(app: express.Express, path: string) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { server.close(); }
}

function buildRouteHarness(opts: { asyncPool?: boolean; partialPool?: boolean; failPoolLeads?: boolean }) {
  seq += 1;
  const TENANT = `tenant-1432-${seq}`;
  const OTHER = `tenant-1432-other-${seq}`;
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`user-1432-${seq}`, `lat1432-${seq}@test.com`, 'x', 'Lat 1432', now, now);
  for (const [id, slug] of [[TENANT, `lat-1432-${seq}`], [OTHER, `lat-1432-o-${seq}`]]) {
    db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, id, slug, `user-1432-${seq}`, now, now);
  }
  const leadRepo = new LeadRepository(db);
  const mk = (tenantId: string, n: number) => leadRepo.create({
    tenantId, sessionId: `lat1432-session-${seq}-${tenantId}-${n}`,
    email: `lead${n}-${seq}@lead.com`, name: `Lead ${n}`,
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
    source: 'api', metadata: {},
  } as any);
  mk(TENANT, 1); mk(TENANT, 2); mk(OTHER, 9);

  const counts = { sync: 0, pool: 0 };
  const origSearch = leadRepo.searchLeads.bind(leadRepo);
  (leadRepo as any).searchLeads = (...args: any[]) => { counts.sync += 1; return (origSearch as any)(...args); };
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const isLeadsSql = (sql: unknown) => typeof sql === 'string' && /\bleads\b/.test(sql);
  for (const m of ['get', 'query', 'run'] as const) {
    const orig = (asyncDb as any)[m].bind(asyncDb);
    (asyncDb as any)[m] = async (sql: string, params?: unknown[]) => {
      if (isLeadsSql(sql)) {
        counts.pool += 1;
        if (opts.failPoolLeads) throw new Error('pool down');
      }
      return orig(sql, params);
    };
  }
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: `user-1432-${seq}`, email: `lat1432-${seq}@test.com`, name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadRepo, new WebhookRepository(db), new WebhookDeliveryRepository(db),
    new ConversationRepository(db), undefined, db,
    opts.partialPool ? ({} as any) : opts.asyncPool || opts.failPoolLeads ? asyncDb : undefined,
  ));
  return { app, counts };
}

describe('sup1432 manual reminder run wiring', () => {
  it('pool: scan async only, coverage exact, other tenant excluded', async () => {
    const h = buildRouteHarness({ asyncPool: true });
    const res = await call(h.app, '/api/leads/bookings/reminders/run');
    expect(res.status).toBe(200);
    expect(res.body.scannedLeads).toBe(2);
    expect(res.body.totalLeads).toBe(2);
    expect(res.body.truncated).toBe(false);
    expect(res.body.sent).toBe(0);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('no pool / partial pool: exact sync fallback, same shape', async () => {
    for (const opts of [{}, { partialPool: true }]) {
      const h = buildRouteHarness(opts);
      const res = await call(h.app, '/api/leads/bookings/reminders/run');
      expect(res.status).toBe(200);
      expect(res.body.scannedLeads).toBe(2);
      expect(res.body.totalLeads).toBe(2);
      expect(res.body.truncated).toBe(false);
      expect(h.counts.sync).toBeGreaterThan(0);
      expect(h.counts.pool).toBe(0);
    }
  });

  it('pool error: 500, no sync retry', async () => {
    const h = buildRouteHarness({ failPoolLeads: true });
    const res = await call(h.app, '/api/leads/bookings/reminders/run');
    expect(res.status).toBe(500);
    expect(h.counts.sync).toBe(0);
  });
});
