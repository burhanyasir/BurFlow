import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import { dispatchLeadWebhook, stripConsentInternals } from '../services/webhook-dispatcher';
import { isOptedOut } from '../services/booking-lifecycle';

/**
 * Phase 1B batch B: WhatsApp fail-closed + consent webhook strip.
 * Unknown/unmapped phone_number_id or tenant must never fall back to a
 * demo/default tenant; outbound webhooks strip consent internals while
 * keeping lead/booking fields; STOP still gates follow-ups internally.
 */
const SECRET = 'wa-test-secret';

function buildApp(opts: { tenantId?: string; phoneNumberId?: string }, spies: any) {
  const app = express();
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  const conversation = { id: 'conv-1', messageCount: 0 };
  app.use('/wa', createWhatsAppRoutes({
    conversationRepo: {
      findBySession: () => { spies.findBySession(); return null; },
      create: () => { spies.createConversation(); return conversation; },
      incrementMessageCount: vi.fn(),
    } as any,
    messageRepo: { create: spies.createMessage } as any,
    usageRepo: { incrementMessages: spies.incrementUsage } as any,
    leadOptions: {
      leadService: { upsertLead: spies.upsertLead },
      leadRepo: { findBySession: () => null, upsertBySession: spies.upsertLead },
    } as any,
    whatsappClient: { sendWhatsAppMessage: spies.send } as any,
    appSecret: SECRET,
    tenantId: opts.tenantId,
    phoneNumberId: opts.phoneNumberId,
  } as any));
  return app;
}

function payload(phoneNumberId?: string, body = 'help, chest pain, call an ambulance') {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba-1', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '16505558888', ...(phoneNumberId ? { phone_number_id: phoneNumberId } : {}) },
      messages: [{ from: '15551234567', id: `wamid.${Math.random()}`, timestamp: '1', type: 'text', text: { body } }],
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

function freshSpies() {
  return {
    send: vi.fn(async () => ({ ok: true, status: 200 })),
    createConversation: vi.fn(), createMessage: vi.fn(),
    incrementUsage: vi.fn(), upsertLead: vi.fn(), findBySession: vi.fn(),
  };
}

describe('WhatsApp fail-closed tenant mapping', () => {
  const saved = { t: process.env.WHATSAPP_TENANT_ID, p: process.env.WHATSAPP_PHONE_NUMBER_ID };
  beforeEach(() => { delete process.env.WHATSAPP_TENANT_ID; delete process.env.WHATSAPP_PHONE_NUMBER_ID; });
  afterEach(() => {
    if (saved.t !== undefined) process.env.WHATSAPP_TENANT_ID = saved.t;
    if (saved.p !== undefined) process.env.WHATSAPP_PHONE_NUMBER_ID = saved.p;
  });

  it('unknown phone_number_id: dropped, no reply/conversation/lead/usage', async () => {
    const spies = freshSpies();
    const app = buildApp({ tenantId: 'tenant-a', phoneNumberId: '111' }, spies);
    expect(await post(app, payload('999-unknown'))).toBe(200);
    expect(spies.send).not.toHaveBeenCalled();
    expect(spies.createConversation).not.toHaveBeenCalled();
    expect(spies.createMessage).not.toHaveBeenCalled();
    expect(spies.upsertLead).not.toHaveBeenCalled();
    expect(spies.incrementUsage).not.toHaveBeenCalled();
  });

  it('unconfigured phone_number_id mapping: dropped even with a tenant set (no legacy accept-any)', async () => {
    const spies = freshSpies();
    const app = buildApp({ tenantId: 'tenant-a' }, spies);
    expect(await post(app, payload('111'))).toBe(200);
    expect(spies.send).not.toHaveBeenCalled();
    expect(spies.createConversation).not.toHaveBeenCalled();
    expect(spies.upsertLead).not.toHaveBeenCalled();
  });

  it('unconfigured tenant: dropped, never falls back to demo tenant', async () => {
    const spies = freshSpies();
    const app = buildApp({ phoneNumberId: '111' }, spies);
    expect(await post(app, payload('111'))).toBe(200);
    expect(spies.send).not.toHaveBeenCalled();
    expect(spies.findBySession).not.toHaveBeenCalled();
    expect(spies.createConversation).not.toHaveBeenCalled();
    expect(spies.upsertLead).not.toHaveBeenCalled();
  });

  it('missing phone_number_id in payload: dropped', async () => {
    const spies = freshSpies();
    const app = buildApp({ tenantId: 'tenant-a', phoneNumberId: '111' }, spies);
    expect(await post(app, payload(undefined))).toBe(200);
    expect(spies.send).not.toHaveBeenCalled();
  });

  it('mapped tenant + phone_number_id still works', async () => {
    const spies = freshSpies();
    const app = buildApp({ tenantId: 'tenant-a', phoneNumberId: '111' }, spies);
    expect(await post(app, payload('111'))).toBe(200);
    expect(spies.send).toHaveBeenCalledTimes(1);
    expect(spies.createConversation).toHaveBeenCalled();
  });
});

describe('consent webhook strip', () => {
  it('stripConsentInternals removes consent/STOP internals recursively, keeps lead/booking fields', () => {
    const out: any = stripConsentInternals({
      id: 'l1', name: 'Asha', email: 'a@x.test', phone: '123',
      consent: true, consentSource: 'booking_request', consentAt: 't', consentScope: 'booking_and_followup',
      metadata: {
        message: 'hi', optOut: true, optOutAt: 't', marketingConsent: false,
        booking: { id: 'b1', date: '2026-12-20', time: '10:00', service: 'Cut', status: 'requested' },
        bookingRequests: [{ id: 'b1', status: 'requested', consent: true, opt_out: true }],
        autopilot: { optOut: true, status: 'rejected' },
      },
    });
    const raw = JSON.stringify(out);
    for (const k of ['consent', 'optOut', 'opt_out', 'marketingConsent']) expect(raw).not.toContain(k);
    expect(out.name).toBe('Asha');
    expect(out.email).toBe('a@x.test');
    expect(out.metadata.message).toBe('hi');
    expect(out.metadata.booking).toEqual({ id: 'b1', date: '2026-12-20', time: '10:00', service: 'Cut', status: 'requested' });
    expect(out.metadata.bookingRequests[0].status).toBe('requested');
  });

  it('dispatchLeadWebhook enqueues a stripped payload (central, all callers)', () => {
    const created: string[] = [];
    const webhookRepo: any = { listByTenant: () => [{ id: 'w1', isActive: true, events: ['lead.captured'] }] };
    const deliveryRepo: any = { create: (_id: string, _t: string, _e: string, body: string) => created.push(body) };
    const n = dispatchLeadWebhook(webhookRepo, deliveryRepo, 'tenant-a', 'lead.captured', {
      id: 'l1', name: 'Asha', email: 'a@x.test',
      metadata: { consent: true, consentSource: 'demo_form', optOut: false, booking: { date: '2026-12-20', status: 'requested' } },
    } as any);
    expect(n).toBe(1);
    const body = JSON.parse(created[0]);
    expect(body.event).toBe('lead.captured');
    expect(body.data.name).toBe('Asha');
    expect(body.data.metadata.booking.date).toBe('2026-12-20');
    expect(JSON.stringify(body)).not.toContain('consent');
    expect(JSON.stringify(body)).not.toContain('optOut');
  });

  it('STOP/opt-out still honoured internally via isOptedOut', () => {
    expect(isOptedOut({ optOut: true, consent: false })).toBe(true);
    expect(isOptedOut({ autopilot: { optOut: true } })).toBe(true);
    expect(isOptedOut({ consent: true, consentScope: 'booking_and_followup' })).toBe(false);
    expect(isOptedOut(null)).toBe(false);
    expect(isOptedOut(undefined)).toBe(false);
  });
});
