import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createLeadRoutes } from '../routes/leads';

// Sup 1032 (Team 3 LATENCY): sup0832 moved the per-lead business-kind
// resolve to the pool and named the residual — the staff lead reads
// themselves still ran sync on the Atomics.wait bridge even though
// prod wires asyncDb here: GET / plain list (searchLeads count+page)
// and email lookup (findByEmail), GET /export (searchLeads up to
// 10,000 rows in one sync read), GET /:id and PATCH /:id
// (findById + updateLead; the async twins exist since lat0153 and
// the webhook guard already uses findLeadById), DELETE /:id.
// A staff dashboard/export burst froze every widget visitor behind
// those bridge reads. searchLeads had no async twin at all.
//
// Fix shape: searchLeadsAsync + deleteAsync twins in saas-core
// (shared where-builder so sync/async cannot drift), awaited seams
// in routes/leads.ts — pool only when asyncDb AND the twin exist,
// exact sync fallback otherwise (no pool / partial fakes). A pool
// error lands in the handler catch (500) exactly like a sync throw;
// never a sync retry. CRM-filtered list, pipeline, bookings and
// revenue scans still page sync via scanAllLeadsPaged — named
// residual, not claimed here.
//
// Proof style: real repos on in-memory SQLite, counting wrappers on
// the sync leadRepo methods and on asyncDb get/query/run leads SQL.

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
    try { parsed = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, body: parsed, text, headers: res.headers };
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool?: boolean;
  partialPool?: boolean;
  failPoolLeads?: boolean;
} = {}) {
  seq += 1;
  const TENANT = `tenant-1032-${seq}`;
  const OTHER = `tenant-1032-other-${seq}`;
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`user-1032-${seq}`, `lat1032-${seq}@test.com`, 'x', 'Lat 1032', now, now);
  for (const [id, slug] of [[TENANT, `lat-1032-${seq}`], [OTHER, `lat-1032-o-${seq}`]]) {
    db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, id, slug, `user-1032-${seq}`, now, now);
  }

  const leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const leads = [1, 2, 3].map((n) => leadRepo.create({
    tenantId: TENANT, sessionId: `lat1032-session-${seq}-${n}`,
    email: `lead${n}-${seq}@lead.com`, name: `Lead ${n}`,
    qualificationStatus: n === 3 ? 'unqualified' : 'sales_qualified',
    leadScore: 80, buyingIntent: 'high', source: 'api',
  } as any));
  const otherLead = leadRepo.create({
    tenantId: OTHER, sessionId: `lat1032-session-o-${seq}`,
    email: `other-${seq}@lead.com`, name: 'Other Lead',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'api',
  } as any);

  // Counting wrappers, installed after seeding.
  const counts = { sync: 0, pool: 0 };
  for (const m of ['searchLeads', 'findByEmail', 'findById', 'updateLead', 'delete'] as const) {
    const orig = (leadRepo as any)[m].bind(leadRepo);
    (leadRepo as any)[m] = (...args: any[]) => { counts.sync += 1; return orig(...args); };
  }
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
    req.user = { sub: `user-1032-${seq}`, email: `lat1032-${seq}@test.com`, name: 'Lat', role: 'admin', tenantId: TENANT };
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

describe('sup1032 staff lead reads/writes ride the async pool', () => {
  it('GET / plain list: pool search, zero sync, tenant-scoped total', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    expect(res.body.leads).toHaveLength(3);
    expect(res.body.total).toBe(3);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET / status filter + search: pool only, filtered exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/?status=sales_qualified&search=Lead%201');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leads[0].name).toBe('Lead 1');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET / email lookup: pool findByEmail, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', `/api/leads/?email=${encodeURIComponent(h.leads[1].email!)}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leads[0].id).toBe(h.leads[1].id);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET /export json: pool search for the file, zero sync, headers exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/export?format=json');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
    expect(res.headers.get('x-export-total')).toBe('3');
    expect(res.headers.get('x-export-truncated')).toBe('false');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET /export csv: pool search, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/export?format=csv');
    expect(res.status).toBe(200);
    expect(res.text).toContain('lead1-');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET /:id: pool findById, zero sync; cross-tenant 404', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', `/api/leads/${h.leads[0].id}`);
    expect(res.status).toBe(200);
    expect(res.body.lead.id).toBe(h.leads[0].id);
    const cross = await call(h.app, 'GET', `/api/leads/${h.otherLead.id}`);
    expect(cross.status).toBe(404);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('PATCH /:id: pool find + update, zero sync, update exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'PATCH', `/api/leads/${h.leads[0].id}`, { notes: 'called' });
    expect(res.status).toBe(200);
    expect(res.body.lead.notes).toBe('called');
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('PATCH /:id cross-tenant: 404, other tenant untouched', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'PATCH', `/api/leads/${h.otherLead.id}`, { notes: 'hijack' });
    expect(res.status).toBe(404);
    expect(h.counts.sync).toBe(0);
    const row = h.db.prepare('SELECT notes FROM leads WHERE id = ?').get(h.otherLead.id) as any;
    expect(row.notes ?? null).toBeNull();
  });

  it('DELETE /:id: pool delete, zero sync, row gone; cross-tenant 404 kept', async () => {
    const h = buildHarness({ asyncPool: true });
    const cross = await call(h.app, 'DELETE', `/api/leads/${h.otherLead.id}`);
    expect(cross.status).toBe(404);
    const res = await call(h.app, 'DELETE', `/api/leads/${h.leads[0].id}`);
    expect(res.status).toBe(204);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
    const rows = h.db.prepare('SELECT id FROM leads ORDER BY created_at').all() as any[];
    expect(rows.map(r => r.id)).not.toContain(h.leads[0].id);
    expect(rows.map(r => r.id)).toContain(h.otherLead.id);
  });

  it('pool failure on list: 500, no sync retry', async () => {
    const h = buildHarness({ asyncPool: true, failPoolLeads: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(500);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('sync fallback: no pool -> exact sync behaviour', async () => {
    const h = buildHarness({ asyncPool: false });
    const list = await call(h.app, 'GET', '/api/leads/');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(3);
    const patch = await call(h.app, 'PATCH', `/api/leads/${h.leads[0].id}`, { notes: 'sync' });
    expect(patch.status).toBe(200);
    expect(patch.body.lead.notes).toBe('sync');
    const del = await call(h.app, 'DELETE', `/api/leads/${h.leads[1].id}`);
    expect(del.status).toBe(204);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });

  it('partial pool (no twins): exact sync fallback', async () => {
    const h = buildHarness({ partialPool: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });
});
