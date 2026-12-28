import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, LeadService,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));
const executePipelineMock = vi.mocked(executePipeline);

// Latency hunt 0432 (Team 3): lat0353 moved the WhatsApp turn core to
// the async pool and named the residual — captureLeadFromTurn still
// ran dispatchLeadWebhook sync TWICE (lead.captured + lead.qualified)
// inside the awaited capture, i.e. before the assistant-reply record
// and the outbound WhatsApp send. Each sync dispatch is
// webhookRepo.listByTenant (1 Atomics.wait bridge op even with NO
// webhooks) + per matching webhook deliveryRepo.create (INSERT +
// findById requery), so a WhatsApp lead burst froze every widget
// visitor/chat/health probe and delayed its own reply. Chat fixed
// this in latency-1032 (dispatchLeadWebhookAsync twin exists); the
// WhatsApp route never adopted it.
//
// Fix shape: awaited seam mirroring the lat0253/lat0353 WhatsApp
// seams — pool only when asyncDb AND both repo twins exist, exact
// sync fallback otherwise (no pool, or partial repo fakes without
// twins). Awaited (not chat's fire-and-forget) so WhatsApp semantics
// stay exact: captured enqueues before qualified, both complete
// before notifyLeadCaptured and before the reply send, and failures
// stay isolated inside the dispatcher (never thrown into the turn).
//
// Proof style: real Lead/Webhook/Delivery repos on in-memory SQLite
// with the SYNC webhook methods patched to throw when the pool is
// wired; delivery rows asserted via raw SQL.

const SECRET = 'wa-0432-secret';
const TENANT = 'tenant-0432';
const PHONE_ID = '2020202020';
const FROM = '15559876543';

function payload(body: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba-1', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '16505558888', phone_number_id: PHONE_ID },
      messages: [{ from: FROM, id: `wamid.${Math.random()}`, timestamp: '1', type: 'text', text: { body } }],
    } }] }],
  };
}

async function post(app: express.Express, body: unknown) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const raw = JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${port}/wa`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', SECRET).update(raw).digest('hex') },
      body: raw,
    });
    return res.status;
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool: boolean;
  partialRepos?: boolean;
  failListAsync?: boolean;
  failCreateAsyncFor?: string;
  seedWebhooks?: boolean;
}) {
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('user-0432', 'wa0432@test.com', 'x', 'WA 0432', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, 'WA 0432', 'wa-0432', 'user-0432', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('tenant-other-0432', 'Other', 'wa-0432-other', 'user-0432', now, now);

  const leadRepo = new LeadRepository(db);
  const leadService = new LeadService(leadRepo);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const asyncDb = new AsyncSqliteDatabase(db as any);

  const seed = (id: string, tenantId: string, events: string[], isActive = 1) => {
    db.prepare('INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, tenantId, 'https://example.com/hook', JSON.stringify(events), 's', isActive, now, now);
  };
  if (opts.seedWebhooks !== false) {
    seed('wh-match', TENANT, ['lead.captured', 'lead.qualified']);
    seed('wh-inactive', TENANT, ['lead.captured', 'lead.qualified'], 0);
    seed('wh-other-event', TENANT, ['booking.created']);
    seed('wh-other-tenant', 'tenant-other-0432', ['lead.captured', 'lead.qualified']);
    if (opts.failCreateAsyncFor) seed('wh-second', TENANT, ['lead.captured', 'lead.qualified']);
  }

  const deliveries = () => db.prepare(
    'SELECT webhook_id, tenant_id, event_type, payload FROM webhook_deliveries ORDER BY rowid',
  ).all() as any[];

  // Order witnesses: how many deliveries exist when notify / send run.
  const atNotify: number[] = [];
  const atSend: number[] = [];
  const notifyLeadCaptured = vi.fn(() => { atNotify.push(deliveries().length); });
  const send = vi.fn(async (_to: string, _text: string) => {
    atSend.push(deliveries().length);
    return { ok: true, status: 200 };
  });

  let leadWebhookRepo: any = webhookRepo;
  let leadDeliveryRepo: any = webhookDeliveryRepo;
  if (opts.partialRepos) {
    // Partial fakes: sync surface only, no async twins.
    leadWebhookRepo = { listByTenant: (t: string) => webhookRepo.listByTenant(t) };
    leadDeliveryRepo = {
      create: (w: string, t: string, e: string, p: string) => webhookDeliveryRepo.create(w, t, e as any, p),
    };
  } else if (opts.asyncPool) {
    const boom = (n: string) => () => { throw new Error(`sync ${n} must not run when asyncDb present`); };
    (webhookRepo as any).listByTenant = boom('webhookRepo.listByTenant');
    (webhookDeliveryRepo as any).create = boom('webhookDeliveryRepo.create');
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
  app.use(express.json({ verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf; } }));
  app.use('/wa', createWhatsAppRoutes({
    conversationRepo: {
      findBySession: () => ({ id: 'conv-0432', messageCount: 0 }),
      create: () => ({ id: 'conv-0432', messageCount: 0 }),
      incrementMessageCount: vi.fn(),
    } as any,
    messageRepo: { create: vi.fn() } as any,
    usageRepo: { incrementMessages: vi.fn() } as any,
    leadOptions: {
      leadService, leadRepo,
      webhookRepo: leadWebhookRepo, webhookDeliveryRepo: leadDeliveryRepo,
      notifyLeadCaptured,
    } as any,
    whatsappClient: { sendWhatsAppMessage: send } as any,
    appSecret: SECRET,
    tenantId: TENANT,
    phoneNumberId: PHONE_ID,
    ...(opts.asyncPool ? { asyncDb } : {}),
  } as any));
  return { db, app, send, notifyLeadCaptured, deliveries, atNotify, atSend };
}

beforeEach(() => {
  executePipelineMock.mockReset();
  // Score 82 => new lead is sales_qualified, so BOTH dispatches fire.
  executePipelineMock.mockResolvedValue({
    response: 'Sure, here are the details.',
    buyingIntentScore: 82,
    leadCapture: { email: 'lead@example.com', name: 'Lead Person' },
  } as any);
});

const TURN = 'Show me pricing, my email is lead@example.com';

describe('lat0432 WhatsApp lead webhook enqueue rides the async pool', () => {
  it('async pool: captured+qualified enqueued via pool only, filtered, ordered, stripped, before notify+reply', async () => {
    const h = buildHarness({ asyncPool: true });
    expect(await post(h.app, payload(TURN))).toBe(200);
    const rows = h.deliveries();
    expect(rows.map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
    for (const row of rows) {
      expect(row.tenant_id).toBe(TENANT);
      const body = JSON.parse(row.payload);
      expect(body.event).toBe(row.event_type);
      expect(body.data.email).toBe('lead@example.com');
      expect(body.data.source).toBe('whatsapp');
      expect(body.data.qualificationStatus).toBe('sales_qualified');
      // Bearer session id never leaves in a webhook (security27).
      expect(body.data.sessionId).toBeUndefined();
    }
    // Semantics exact: both enqueues complete before notify + reply.
    expect(h.atNotify).toEqual([2]);
    expect(h.atSend).toEqual([2]);
    expect(h.notifyLeadCaptured).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('async pool, no webhooks: zero deliveries, sync list never runs, notify+reply still happen', async () => {
    const h = buildHarness({ asyncPool: true, seedWebhooks: false });
    expect(await post(h.app, payload(TURN))).toBe(200);
    expect(h.deliveries()).toHaveLength(0);
    expect(h.notifyLeadCaptured).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('async pool list failure: isolated, zero deliveries, notify+reply unaffected', async () => {
    const h = buildHarness({ asyncPool: true, failListAsync: true });
    expect(await post(h.app, payload(TURN))).toBe(200);
    expect(h.deliveries()).toHaveLength(0);
    expect(h.notifyLeadCaptured).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('async pool per-webhook insert failure: other webhook still gets both events', async () => {
    const h = buildHarness({ asyncPool: true, failCreateAsyncFor: 'wh-match' });
    expect(await post(h.app, payload(TURN))).toBe(200);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-second', 'lead.captured'],
      ['wh-second', 'lead.qualified'],
    ]);
    expect(h.notifyLeadCaptured).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('sync fallback exact: no pool, both events enqueued sync before notify+reply', async () => {
    const h = buildHarness({ asyncPool: false });
    expect(await post(h.app, payload(TURN))).toBe(200);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
    expect(h.atNotify).toEqual([2]);
    expect(h.atSend).toEqual([2]);
  });

  it('partial repo fakes without twins + pool: exact sync fallback, no crash', async () => {
    const h = buildHarness({ asyncPool: true, partialRepos: true });
    expect(await post(h.app, payload(TURN))).toBe(200);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.captured'],
      ['wh-match', 'lead.qualified'],
    ]);
    expect(h.atNotify).toEqual([2]);
    expect(h.atSend).toEqual([2]);
  });
});
