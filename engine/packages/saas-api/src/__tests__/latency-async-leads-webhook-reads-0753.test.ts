import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { createLeadRoutes } from '../routes/leads';

// Hunt 0753 (Team 3 LATENCY): integrate-0653 named the residual on
// routes/leads.ts POST /webhook — sup0632 moved upsert + dispatch to
// the async pool, but the two guard reads before them stayed sync on
// the Atomics.wait bridge even though prod index.ts wires asyncDb:
//   - leadId branch: leadRepo.findById (async twin exists, lat0153)
//   - conversationId branch: conversationRepo.findById (no twin)
// A staff/CRM burst hitting either branch froze every widget
// visitor/chat/health probe for those bridge ops.
//
// Fix shape: awaited seams mirroring sup0632 — pool only when
// asyncDb AND the async twin exist, exact sync fallback otherwise
// (no pool, or partial repo fakes without twins). Ordering/errors
// unchanged: tenant check + 404s exactly as before, a pool error
// lands in the handler catch (500, nothing written/dispatched)
// exactly like the sync throw did, and the conversation read still
// precedes metadata validation/upsert (fail-closed tenant link).
//
// Proof style: real repos on in-memory SQLite with the SYNC findById
// methods patched to throw when the pool is wired; rows/counts
// asserted via raw SQL / response body.

const TENANT = 'tenant-0753';
const OTHER = 'tenant-other-0753';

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
  partialConversationRepo?: boolean;
  failLeadFindAsync?: boolean;
  failConversationFindAsync?: boolean;
}) {
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('user-0753', 'lat0753@test.com', 'x', 'Lat 0753', now, now);
  for (const [id, slug] of [[TENANT, 'lat-0753'], [OTHER, 'lat-0753-other']] as const) {
    db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, id, slug, 'user-0753', now, now);
  }
  db.prepare('INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wh-match', TENANT, 'https://example.com/hook', JSON.stringify(['lead.captured', 'lead.qualified']), 's', 1, now, now);
  db.prepare('INSERT INTO conversations (id, tenant_id, session_id, started_at) VALUES (?, ?, ?, ?)')
    .run('conv-own', TENANT, 'sess-own', now);
  db.prepare('INSERT INTO conversations (id, tenant_id, session_id, started_at) VALUES (?, ?, ?, ?)')
    .run('conv-other', OTHER, 'sess-other', now);

  const leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
  const asyncDb = new AsyncSqliteDatabase(db as any);

  // Seed before patching: LeadRepository.create requeries via findById.
  const qualified = leadRepo.create({
    tenantId: TENANT, sessionId: 'lat0753-existing', email: 'existing@lead.com',
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'api',
  } as any);
  const otherLead = leadRepo.create({
    tenantId: OTHER, sessionId: 'lat0753-other', email: 'other@lead.com',
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'api',
  } as any);

  const deliveries = () => db.prepare(
    'SELECT webhook_id, event_type FROM webhook_deliveries ORDER BY rowid',
  ).all() as any[];
  const leadRows = () => db.prepare('SELECT id, email, conversation_id FROM leads ORDER BY rowid').all() as any[];

  let leadArg: any = leadRepo;
  let conversationArg: any = conversationRepo;
  if (opts.partialLeadRepo) {
    // Partial fake: sync surface only, no findByIdAsync twin.
    leadArg = {
      findById: (id: string) => leadRepo.findById(id),
      upsertBySession: (d: any) => leadRepo.upsertBySession(d),
    };
  }
  if (opts.partialConversationRepo) {
    conversationArg = { findById: (id: string) => conversationRepo.findById(id) };
  }
  if (opts.asyncPool && !opts.partialLeadRepo) {
    (leadRepo as any).findById = () => {
      throw new Error('sync leadRepo.findById must not run when asyncDb present');
    };
    if (opts.failLeadFindAsync) {
      (leadRepo as any).findByIdAsync = async () => { throw new Error('pool down'); };
    }
  }
  if (opts.asyncPool && !opts.partialConversationRepo) {
    (conversationRepo as any).findById = () => {
      throw new Error('sync conversationRepo.findById must not run when asyncDb present');
    };
    if (opts.failConversationFindAsync) {
      (conversationRepo as any).findByIdAsync = async () => { throw new Error('pool down'); };
    }
  }

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: 'user-0753', email: 'lat0753@test.com', name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadArg, webhookRepo, webhookDeliveryRepo, conversationArg, undefined, undefined,
    opts.asyncPool ? asyncDb : undefined,
  ));
  return { db, app, deliveries, leadRows, qualified, otherLead };
}

const HOT_WITH_CONV = {
  lead: { email: 'hot@lead.com', name: 'Hot Lead', conversationId: 'conv-own' },
  leadScore: 85,
  buyingIntent: 'high',
  sessionId: 'lat0753-session-1',
};

describe('hunt0753 leads webhook-trigger guard reads ride the async pool', () => {
  it('async pool leadId trigger: qualified only via pool read, count 1', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, { leadId: h.qualified.id });
    expect(res.status).toBe(200);
    expect(res.body.isNew).toBe(false);
    expect(res.body.qualificationChanged).toBe(true);
    expect(res.body.lead.email).toBe('existing@lead.com');
    expect(res.body.webhookDeliveriesEnqueued).toBe(1);
    expect(h.deliveries().map(r => [r.webhook_id, r.event_type])).toEqual([
      ['wh-match', 'lead.qualified'],
    ]);
  });

  it('async pool leadId unknown: exact 404, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, { leadId: 'no-such-lead' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Lead not found' });
    expect(h.deliveries()).toHaveLength(0);
  });

  it('async pool leadId other tenant: exact 404, no deliveries, lead untouched', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, { leadId: h.otherLead.id });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Lead not found' });
    expect(h.deliveries()).toHaveLength(0);
    expect(h.leadRows()).toHaveLength(2);
  });

  it('async pool conversationId own tenant: linked, captured+qualified, count 2', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, HOT_WITH_CONV);
    expect(res.status).toBe(200);
    expect(res.body.isNew).toBe(true);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    const hot = h.leadRows().find(r => r.email === 'hot@lead.com');
    expect(hot.conversation_id).toBe('conv-own');
    expect(h.deliveries().map(r => r.event_type)).toEqual(['lead.captured', 'lead.qualified']);
  });

  it('async pool conversationId other tenant: exact 404 field, no lead, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, { ...HOT_WITH_CONV, lead: { ...HOT_WITH_CONV.lead, conversationId: 'conv-other' } });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Conversation not found', field: 'conversationId' });
    expect(h.leadRows()).toHaveLength(2);
    expect(h.deliveries()).toHaveLength(0);
  });

  it('async pool conversationId unknown: exact 404 field, no lead, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await post(h.app, { ...HOT_WITH_CONV, lead: { ...HOT_WITH_CONV.lead, conversationId: 'conv-missing' } });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Conversation not found', field: 'conversationId' });
    expect(h.leadRows()).toHaveLength(2);
    expect(h.deliveries()).toHaveLength(0);
  });

  it('async pool lead read failure: handler 500 exactly like sync throw, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true, failLeadFindAsync: true });
    const res = await post(h.app, { leadId: h.qualified.id });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to trigger lead webhook' });
    expect(h.deliveries()).toHaveLength(0);
  });

  it('async pool conversation read failure: handler 500, no lead written, no deliveries', async () => {
    const h = buildHarness({ asyncPool: true, failConversationFindAsync: true });
    const res = await post(h.app, HOT_WITH_CONV);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to trigger lead webhook' });
    expect(h.leadRows()).toHaveLength(2);
    expect(h.deliveries()).toHaveLength(0);
  });

  it('sync fallback exact: no pool, leadId + conversationId branches sync', async () => {
    const h = buildHarness({ asyncPool: false });
    const byId = await post(h.app, { leadId: h.qualified.id });
    expect(byId.status).toBe(200);
    expect(byId.body.webhookDeliveriesEnqueued).toBe(1);
    const withConv = await post(h.app, HOT_WITH_CONV);
    expect(withConv.status).toBe(200);
    expect(withConv.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.leadRows().find(r => r.email === 'hot@lead.com').conversation_id).toBe('conv-own');
  });

  it('partial lead repo without twin + pool: exact sync leadId read fallback', async () => {
    const h = buildHarness({ asyncPool: true, partialLeadRepo: true });
    const res = await post(h.app, { leadId: h.qualified.id });
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(1);
  });

  it('partial conversation repo without twin + pool: exact sync conversation read fallback', async () => {
    const h = buildHarness({ asyncPool: true, partialConversationRepo: true });
    const res = await post(h.app, HOT_WITH_CONV);
    expect(res.status).toBe(200);
    expect(res.body.webhookDeliveriesEnqueued).toBe(2);
    expect(h.leadRows().find(r => r.email === 'hot@lead.com').conversation_id).toBe('conv-own');
  });
});
