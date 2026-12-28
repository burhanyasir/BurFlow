import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createLeadRoutes } from '../routes/leads';

// Hunt 1153 (LATENCY): lat1032 moved staff lead list/email/export/
// GET/PATCH/DELETE onto the async pool and named the residual — the
// CRM-filtered list, pipeline, bookings and revenue scans in the
// same router still paged sync via scanAllLeadsPaged (up to 50
// pages x 1000 rows on the Atomics.wait bridge) even though prod
// wires asyncDb and searchLeadsAsync exists. Those are the heaviest
// owner-dashboard reads in the router (heavy-scan budget security82
// exists because of them); one dashboard load froze every widget
// visitor behind the bridge paging.
//
// Fix shape: scanAllLeadsPagedAsync twin in lead-crm.ts (same page
// size, 50-page cap, break condition, truncated flag), driven in
// routes/leads.ts by the existing lat1032 searchLeads seam — pool
// only when asyncDb get/query twins + searchLeadsAsync exist, exact
// sync fallback otherwise; a pool error lands in the handler catch
// (500) exactly like the sync throw, never a sync retry, never
// partial data. Response shapes unchanged. Admin-router CRM/
// followups scans (no direct asyncDb there) and the single-booking
// deep scan stay sync — named residuals, not claimed here.
//
// Proof style: real repos on in-memory SQLite, counting wrappers on
// sync leadRepo.searchLeads and on asyncDb get/query leads SQL.

let seq = 0;

async function call(app: express.Express, method: string, path: string, body?: unknown) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* ics */ }
    return { status: res.status, body: parsed, text, headers: res.headers };
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool?: boolean;
  partialPool?: boolean;
  failPoolLeads?: boolean;
} = {}) {
  seq += 1;
  const TENANT = `tenant-1153-${seq}`;
  const OTHER = `tenant-1153-other-${seq}`;
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`user-1153-${seq}`, `lat1153-${seq}@test.com`, 'x', 'Lat 1153', now, now);
  for (const [id, slug] of [[TENANT, `lat-1153-${seq}`], [OTHER, `lat-1153-o-${seq}`]]) {
    db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, id, slug, `user-1153-${seq}`, now, now);
  }

  const leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const past = new Date(Date.now() - 86400000).toISOString();
  const mk = (tenantId: string, n: number, metadata: any) => leadRepo.create({
    tenantId, sessionId: `lat1153-session-${seq}-${tenantId}-${n}`,
    email: `lead${n}-${seq}@lead.com`, name: `Lead ${n}`,
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
    source: 'api', metadata,
  } as any);
  const leads = [
    mk(TENANT, 1, {
      crm: { stage: 'proposal', tags: ['vip'], activity: [] },
      bookingRequests: [{
        id: `bk-1153-${seq}`, kind: 'demo', status: 'requested',
        date: '2027-01-10', time: '10:00', requestedAt: now,
        reminders: [{ id: `rem-1153-${seq}`, status: 'queued', dueAtUtc: now }],
      }],
      revenue: { amount: 500, currency: 'USD', source: 'manual', recordedAt: now },
    }),
    mk(TENANT, 2, { crm: { stage: 'contacted', tags: [], nextFollowUpAt: past, activity: [] } }),
    mk(TENANT, 3, { crm: { stage: 'won', tags: [], activity: [] } }),
  ];
  const otherLead = mk(OTHER, 9, { crm: { stage: 'proposal', tags: ['vip'], activity: [] } });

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
    req.user = { sub: `user-1153-${seq}`, email: `lat1153-${seq}@test.com`, name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadRepo, webhookRepo, webhookDeliveryRepo, conversationRepo, undefined,
    db,
    opts.partialPool ? ({} as any) : opts.asyncPool ? asyncDb : undefined,
  ));
  return { db, app, counts, leads, otherLead, TENANT, leadRepo };
}

describe('hunt1153 lead scan surfaces ride the async pool', () => {
  it('CRM-filtered list: pool scan, zero sync, filter+coverage exact, tenant-scoped', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/?stage=proposal');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leads[0].id).toBe(h.leads[0].id);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scannedLeads).toBe(3);
    expect(res.body.totalLeads).toBe(3);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('CRM tag filter with base status filter: pool only, matched exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/?tag=vip&status=sales_qualified');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leads[0].name).toBe('Lead 1');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('pipeline: pool scan, zero sync, stage/overdue/unassigned exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/pipeline');
    expect(res.status).toBe(200);
    expect(res.body.stages).toMatchObject({ proposal: 1, contacted: 1, won: 1, new: 0 });
    expect(res.body.overdue).toBe(1);
    expect(res.body.unassignedOpen).toBe(2);
    expect(res.body.scanned).toBe(3);
    expect(res.body.total).toBe(3);
    expect(res.body.truncated).toBe(false);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('bookings list: pool scan, zero sync, booking+coverage exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/bookings');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.bookings[0].leadId).toBe(h.leads[0].id);
    expect(res.body.bookings[0].status).toBe('requested');
    expect(res.body.scannedLeads).toBe(3);
    expect(res.body.totalLeads).toBe(3);
    expect(res.body.truncated).toBe(false);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('bookings reminders: pool scan, zero sync, reminder exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/bookings/reminders');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.scannedLeads).toBe(3);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('whole-list calendar.ics: pool scan, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/bookings/calendar.ics?status=all');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-scan-truncated')).toBe('false');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('revenue-attribution: pool 10k read + pool booking scan, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/revenue-attribution');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('500');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('pool failure on pipeline: 500, no sync retry, no partial data', async () => {
    const h = buildHarness({ asyncPool: true, failPoolLeads: true });
    const res = await call(h.app, 'GET', '/api/leads/pipeline');
    expect(res.status).toBe(500);
    expect(res.body.stages).toBeUndefined();
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('pool failure on CRM list: 500, no sync retry', async () => {
    const h = buildHarness({ asyncPool: true, failPoolLeads: true });
    const res = await call(h.app, 'GET', '/api/leads/?stage=proposal');
    expect(res.status).toBe(500);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('sync fallback: no pool -> exact sync behaviour on every scan surface', async () => {
    const h = buildHarness({ asyncPool: false });
    const crm = await call(h.app, 'GET', '/api/leads/?stage=proposal');
    expect(crm.status).toBe(200);
    expect(crm.body.total).toBe(1);
    const pipe = await call(h.app, 'GET', '/api/leads/pipeline');
    expect(pipe.status).toBe(200);
    expect(pipe.body.stages.proposal).toBe(1);
    const bookings = await call(h.app, 'GET', '/api/leads/bookings');
    expect(bookings.status).toBe(200);
    expect(bookings.body.total).toBe(1);
    const revenue = await call(h.app, 'GET', '/api/leads/revenue-attribution');
    expect(revenue.status).toBe(200);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });

  it('partial pool (no twins): exact sync fallback', async () => {
    const h = buildHarness({ partialPool: true });
    const res = await call(h.app, 'GET', '/api/leads/pipeline');
    expect(res.status).toBe(200);
    expect(res.body.stages.proposal).toBe(1);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });
});
