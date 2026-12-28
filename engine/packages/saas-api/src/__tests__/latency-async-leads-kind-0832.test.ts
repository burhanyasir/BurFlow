import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createLeadRoutes } from '../routes/leads';

// Sup 0832 (Team 3 LATENCY): hunt0753 named the residual after the
// leads webhook guard reads moved to the pool — serialize() still
// called sync resolveTenantBusinessKind(db, tenantId) on EVERY
// serialized lead, even though prod index.ts wires asyncDb and the
// async twin exists since lat0232. That is up to 3 sync bridge reads
// per POST /webhook (captured payload, qualified payload, response),
// up to 100 per GET / list page, and up to 10,000 per JSON export —
// each one an Atomics.wait freeze of every widget visitor/chat/health
// probe behind a staff dashboard/export/CRM burst. The revenue
// route's direct sync resolve is the same class.
//
// Fix shape: resolve the kind ONCE per request through an awaited
// seam (pool only when asyncDb with a get twin exists, exact sync
// fallback otherwise, no db + no pool = honest 'unknown'), then
// serialize every lead with that one kind. Pool failure keeps the
// twin's honest-'unknown' verdict (never a sync retry, never 500),
// exactly like the sync resolver's unreadable-table verdict.
//
// Proof style: real repos on in-memory SQLite, clinic tenant (booking
// kind, so scoring reasons must say "booking intent"), counting
// wrappers on the route's db arg (sync kind reads) and on
// asyncDb.get (pool kind reads).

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
    return { status: res.status, body: parsed, text };
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool?: boolean;
  partialPool?: boolean;
  failKindGet?: boolean;
  noDb?: boolean;
} = {}) {
  seq += 1;
  const TENANT = `tenant-0832-${seq}`;
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`user-0832-${seq}`, `lat0832-${seq}@test.com`, 'x', 'Lat 0832', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, TENANT, `lat-0832-${seq}`, `user-0832-${seq}`, now, now);
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 100, 'completed', 'clinic', ?, ?)`,
  ).run(TENANT, now, now);
  db.prepare('INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(`wh-0832-${seq}`, TENANT, 'https://example.com/hook', JSON.stringify(['lead.captured', 'lead.qualified']), 's', 1, now, now);

  const leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const leads = [1, 2, 3].map((n) => leadRepo.create({
    tenantId: TENANT, sessionId: `lat0832-session-${seq}-${n}`,
    email: `lead${n}-${seq}@lead.com`, name: `Lead ${n}`,
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'api',
  } as any));

  // Counting wrappers, installed after seeding.
  const counts = { syncKind: 0, poolKind: 0 };
  const isKindSql = (sql: unknown) => typeof sql === 'string' && sql.includes('onboarding_progress');
  const dbArg = {
    prepare: (sql: string) => {
      if (isKindSql(sql)) counts.syncKind += 1;
      return (db as any).prepare(sql);
    },
  };
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const origGet = asyncDb.get.bind(asyncDb);
  (asyncDb as any).get = async (sql: string, params?: unknown[]) => {
    if (isKindSql(sql)) {
      counts.poolKind += 1;
      if (opts.failKindGet) throw new Error('pool down');
    }
    return origGet(sql, params);
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: `user-0832-${seq}`, email: `lat0832-${seq}@test.com`, name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadRepo, webhookRepo, webhookDeliveryRepo, conversationRepo, undefined,
    opts.noDb ? undefined : dbArg,
    opts.partialPool ? ({} as any) : opts.asyncPool ? asyncDb : undefined,
  ));
  const deliveries = () => db.prepare(
    'SELECT event_type, payload FROM webhook_deliveries ORDER BY rowid',
  ).all() as any[];
  return { db, app, counts, leads, deliveries, TENANT };
}

const reasonsOf = (lead: any) => (lead.scoring.reasons as string[]).join(' | ');

describe('sup0832 leads business-kind resolve rides the async pool, once per request', () => {
  it('GET / list: one pool kind read for the page, zero sync, booking wording', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    expect(res.body.leads).toHaveLength(3);
    for (const lead of res.body.leads) expect(reasonsOf(lead)).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('GET /export?format=json: one pool kind read for the file, zero sync, no sessionId', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/export?format=json');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
    for (const lead of res.body) {
      expect(reasonsOf(lead)).toContain('High booking intent');
      expect(lead.sessionId).toBeUndefined();
    }
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('GET /export csv: kind never resolved at all', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/export?format=csv');
    expect(res.status).toBe(200);
    expect(res.text).toContain('lead1-');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 0 });
  });

  it('GET /:id: pool kind read, zero sync, booking wording', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', `/api/leads/${h.leads[0].id}`);
    expect(res.status).toBe(200);
    expect(reasonsOf(res.body.lead)).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('PATCH /:id: pool kind read, zero sync, update exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'PATCH', `/api/leads/${h.leads[0].id}`, { notes: 'called' });
    expect(res.status).toBe(200);
    expect(res.body.lead.notes).toBe('called');
    expect(reasonsOf(res.body.lead)).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('POST /webhook leadId: one pool kind read for payload + response, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'POST', '/api/leads/webhook', { leadId: h.leads[0].id });
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(1);
    expect(reasonsOf(res.body.lead)).toContain('High booking intent');
    const rows = h.deliveries();
    expect(rows.map(r => r.event_type)).toEqual(['lead.qualified']);
    expect(rows[0].payload).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('GET /revenue-attribution: pool kind read, zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, 'GET', '/api/leads/revenue-attribution');
    expect(res.status).toBe(200);
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('pool kind failure: honest unknown wording, 200, no sync retry', async () => {
    const h = buildHarness({ asyncPool: true, failKindGet: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    for (const lead of res.body.leads) expect(reasonsOf(lead)).toContain('High buying intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 1 });
  });

  it('sync fallback: no pool -> exactly one sync kind read for the page', async () => {
    const h = buildHarness({ asyncPool: false });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    for (const lead of res.body.leads) expect(reasonsOf(lead)).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 1, poolKind: 0 });
  });

  it('partial pool (no get twin): exact sync fallback, once', async () => {
    const h = buildHarness({ partialPool: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    for (const lead of res.body.leads) expect(reasonsOf(lead)).toContain('High booking intent');
    expect(h.counts).toEqual({ syncKind: 1, poolKind: 0 });
  });

  it('no db, no pool: honest unknown wording unchanged', async () => {
    const h = buildHarness({ noDb: true });
    const res = await call(h.app, 'GET', '/api/leads/');
    expect(res.status).toBe(200);
    for (const lead of res.body.leads) expect(reasonsOf(lead)).toContain('High buying intent');
    expect(h.counts).toEqual({ syncKind: 0, poolKind: 0 });
  });
});
