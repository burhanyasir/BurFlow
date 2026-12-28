import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createLeadRoutes } from '../routes/leads';

// Supervisor 0632 (Team 3 LATENCY): lat0432 named the residual —
// routes/leads.ts POST /webhook (staff webhook-trigger) still ran
// leadService.upsertLead + dispatchLeadWebhook x2 (lead.captured +
// lead.qualified) fully sync, even though prod index.ts already
// passes asyncDb into createLeadRoutes. Each sync op rides the
// Atomics.wait bridge: upsert = findBySession + findByEmail +
// INSERT/UPDATE + requery; each dispatch = listByTenant (1 bridge op
// even with NO webhooks) + per matching webhook delivery INSERT +
// requery. A staff/CRM burst on this route froze every widget
// visitor/chat/health probe on the process.
//
// Fix shape: awaited seams mirroring chat lat0153/latency-1032 and
// WhatsApp lat0432 — pool only when asyncDb AND the async twins
// exist, exact sync fallback otherwise (no pool, or partial repo
// fakes without twins). Awaited (not chat's fire-and-forget) because
// webhookDeliveriesEnqueued in the response must stay exact:
// captured enqueues before qualified, both complete before the
// response, count = sum of both dispatches, dispatcher failures
// stay isolated inside dispatchLeadWebhookAsync (never a 500),
// upsert failure lands in the handler catch (500) exactly like the
// sync throw did.
//
// Proof style: real Lead/Webhook/Delivery repos on in-memory SQLite
// with the SYNC methods patched to throw when the pool is wired;
// delivery rows + counts asserted via raw SQL / response body.

const TENANT = 'tenant-0632';

async function post(app: express.Express, body: unknown) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/leads/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool: boolean;
  partialLeadRepo?: boolean;
  partialWebhookRepos?: boolean;
  failListAsync?: boolean;
  failCreateAsyncFor?: string;
  failUpsertAsync?: boolean;
  seedSecondWebhook?: boolean;
}) {
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('user-0632', 'lat0632@test.com', 'x', 'Lat 0632', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, 'Lat 0632', 'lat-0632', 'user-0632', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('tenant-other-0632', 'Other', 'lat-0632-other', 'user-0632', now, now);

  const leadRepo = new LeadRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const asyncDb = new AsyncSqliteDatabase(db as any);

  const seed = (id: string, tenantId: string, events: string[], isActive = 1) => {
    db.prepare('INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, tenantId, 'https://example.com/hook', JSON.stringify(events), 's', isActive, now, now);
  };
  seed('wh-match', TENANT, ['lead.captured', 'lead.qualified']);
  seed('wh-inactive', TENANT, ['lead.captured', 'lead.qualified'], 0);
  seed('wh-other-event', TENANT, ['booking.created']);
  seed('wh-other-tenant', 'tenant-other-0632', ['lead.captured', 'lead.qualified']);
  if (opts.seedSecondWebhook) seed('wh-second', TENANT, ['lead.captured', 'lead.qualified']);

  const deliveries = () => db.prepare(
    'SELECT webhook_id, tenant_id, event_type, payload FROM webhook_deliveries ORDER BY rowid',
  ).all() as any[];
  const leadRows = () => db.prepare('SELECT id, email, qualification_status FROM leads').all() as any[];

  let leadArg: any = leadRepo;
  let webhookArg: any = webhookRepo;
  let deliveryArg: any = webhookDeliveryRepo;

  if (opts.partialLeadRepo) {
    // Partial fake: sync surface only, no upsertBySessionAsync twin.
    leadArg = { upsertBySession: (d: any) => leadRepo.upsertBySession(d) };
  }
  if (opts.partialWebhookRepos) {
    webhookArg = { listByTenant: (t: string) => webhookRepo.listByTenant(t) };
    deliveryArg = {
      create: (w: string, t: string, e: string, p: string) => webhookDeliveryRepo.create(w, t, e as any, p),
    };
  }
  if (opts.asyncPool && !opts.partialLeadRepo) {
    (leadRepo as any).upsertBySession = () => {
      throw new Error('sync leadRepo.upsertBySession must not run when asyncDb present');
    };
    if (opts.failUpsertAsync) {
      (leadRepo as any).upsertBySessionAsync = async () => { throw new Error('pool down'); };
    }
  }
  if (opts.asyncPool && !opts.partialWebhookRepos) {
    (webhookRepo as any).listByTenant = () => {
      throw new Error('sync webhookRepo.listByTenant must not run when asyncDb present');
    };
    (webhookDeliveryRepo as any).create = () => {
      throw new Error('sync webhookDeliveryRepo.create must not run when asyncDb present');
    };
    if (opts.failListAsync) {
      (webhookRepo as any).listByTenantAsync = async () => { throw new Error('pool down'); };
    }
    if (opts.failCreateAsyncFor) {
      const orig = webhookDeliveryRepo.createAsync.bind(webhookDeliveryRepo);
      (webhookDeliveryRepo as any).createAsync = async (a: any, w: string, t: string, e: string, p: string) => {
        if (w === opts.failCreateAsyncFor) throw new Error('insert failed');
        return orig(a, w, t, e as any, p);
      };
    }
  }

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: 'user-0632', email: 'lat0632@test.com', name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadArg, webhookArg, deliveryArg, undefined, undefined, undefined,
    opts.asyncPool ? asyncDb : undefined,
  ));
  return { db, app, deliveries, leadRows, leadRepo };
}

// Score 85 + high intent => new lead is sales_qualified, BOTH
// dispatches fire (captured + qualified).
const HOT = {
  lead: { email: 'hot@lead.com', name: 'Hot Lead' },
  leadScore: 85,
  buyingIntent: 'high',
  sessionId: 'lat0632-session-1',
};

describe('sup0632 leads webhook-trigger rides the async pool', () => {
  it('async pool: upsert + both dispatches via pool only, count/order/filter/strip exact', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.isNew).toBe(true);
    expect(res.body.qualificationChanged).toBe(true);
    expect(res.body.lead.email).toBe('hot@lead.com');
    expect(res.body.lead.qualificationStatus).toBe('sales_qualified');
    // Deliveries count in the response = captured(1) + qualified(1).
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    const rows = h.deliveries();
    expect(rows.map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
    for (const row of rows) {
      expect(row.tenant_id).toBe(TENANT);
      const body = JSON.parse(row.payload);
      expect(body.event).toBe(row.event_type);
      expect(body.data.email).toBe('hot@lead.com');
      expect(body.data.source).toBe('api');
      // Bearer session id never leaves in a webhook (security27).
      expect(body.data.sessionId).toBeUndefined();
    }
    expect(h.leadRows()).toHaveLength(1);
  });

  it('async pool repost of existing lead: no re-fire, count 0, still one lead', async () => {
    const h = buildHarness({ asyncPool: true });
    expect((await post(h.app, HOT)).body.webhookDeliveriesEnqueued).toBe(2);
    const again = await post(h.app, HOT);
    expect(again.status).toBe(200);
    expect(again.body.isNew).toBe(false);
    expect(again.body.qualificationChanged).toBe(false);
    expect(again.body.webhookDeliveriesEnqueued).toBe(0);
    expect(h.deliveries()).toHaveLength(2);
    expect(h.leadRows()).toHaveLength(1);
  });

  it('async pool per-webhook insert failure: count drops only that webhook, order kept', async () => {
    const h = buildHarness({ asyncPool: true, seedSecondWebhook: true, failCreateAsyncFor: 'wh-match' });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-second', 'lead.captured'],
      ['wh-second', 'lead.qualified'],
    ]);
  });

  it('async pool list failure: isolated, count 0, lead still created (no 500)', async () => {
    const h = buildHarness({ asyncPool: true, failListAsync: true });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(0);
    expect(h.deliveries()).toHaveLength(0);
    expect(h.leadRows()).toHaveLength(1);
  });

  it('async pool upsert failure: handler 500 exactly like sync throw, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true, failUpsertAsync: true });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(500);
    expect(h.deliveries()).toHaveLength(0);
    expect(h.leadRows()).toHaveLength(0);
  });

  it('async pool leadId trigger: qualified only via pool, count 1', async () => {
    const h = buildHarness({ asyncPool: true });
    const lead = h.leadRepo.create({
      tenantId: TENANT, sessionId: 'lat0632-existing', email: 'existing@lead.com',
      qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'api',
    } as any);
    const res = await post(h.app, { leadId: lead.id });
    expect(res.status).toBe(200);
    expect(res.body.isNew).toBe(false);
    expect(res.body.webhookDeliveriesEnqueued).toBe(1);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.qualified'],
    ]);
  });

  it('sync fallback exact: no pool, upsert + both events sync, count 2', async () => {
    const h = buildHarness({ asyncPool: false });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
  });

  it('partial lead repo without twin + pool: exact sync upsert fallback, dispatch still pooled', async () => {
    const h = buildHarness({ asyncPool: true, partialLeadRepo: true });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.deliveries()).toHaveLength(2);
    expect(h.leadRows()).toHaveLength(1);
  });

  it('partial webhook repos without twins + pool: exact sync dispatch fallback, upsert still pooled', async () => {
    const h = buildHarness({ asyncPool: true, partialWebhookRepos: true });
    const res = await post(h.app, HOT);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
  });
});
