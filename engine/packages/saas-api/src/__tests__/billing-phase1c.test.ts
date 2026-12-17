import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, SubscriptionRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository, ConversationRepository, UsageRepository,
  KbDocumentRepository, effectivePlanId, pastDueGraceEndsAt,
} from '@conversation-engine/saas-core';
import { createWhopWebhookRoutes, parseWhopEvent, whopEventAction } from '../routes/whop-webhooks';
import { createBillingRoutes } from '../routes/billing';
import { authMiddleware, isServableTenant } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';

// Phase 1C billing: bounded past_due grace, plan-change double charge,
// refund/dispute webhook events.

const TEST_DB = join(__dirname, '__test_billing_phase1c__.db');
const WHOP_SECRET = 'ws_test_phase1c';
const JWT_SECRET = 'phase1c-test-secret';
const DAY = 86400000;

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let subRepo: SubscriptionRepository;
let invoiceRepo: InvoiceRepository;
let tenantId = '';
let userId = '';
let token = '';

async function request(method: string, path: string, body?: any, auth?: string, extra?: Record<string, string>) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extra || {}) };
  if (auth) headers['Authorization'] = `Bearer ${auth}`;
  const payload = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); let b: any = null; try { b = data ? JSON.parse(data) : null; } catch { b = { raw: data.slice(0, 200) }; } resolve({ status: res.statusCode, body: b }); });
      });
      if (payload) r.write(payload);
      r.end();
    });
  });
}

async function whop(body: any, id?: string) {
  const payload = JSON.stringify(body);
  const eventId = id || `msg_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', WHOP_SECRET).update(`${eventId}.${ts}.${payload}`).digest('base64');
  return request('POST', '/api/webhooks/whop', payload, undefined, {
    'webhook-id': eventId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`,
  });
}

function activateEvent(updatedAt: string, periodEnd: string, paymentId?: string) {
  return {
    type: paymentId ? 'payment.succeeded' : 'membership.activated',
    timestamp: updatedAt,
    data: {
      id: paymentId || 'mem_1c', variant_id: 'plan_pro_phase1c_test',
      membership_id: 'mem_1c', member_id: 'mber_1c',
      customer_email: 'p1c@test.com', status: 'active', cancel_at_period_end: false,
      current_period_end: periodEnd, updated_at: updatedAt,
      ...(paymentId ? { total: { amount: '49.00', currency: 'usd' }, paid_at: updatedAt } : {}),
      metadata: { tenant_id: tenantId },
    },
  };
}

beforeAll(() => {
  process.env.WHOP_PLAN_PRO_MONTHLY = 'plan_pro_phase1c_test';
  process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_phase1c_test';
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);
  invoiceRepo = new InvoiceRepository(db);
  const eventRepo = new BillingEventRepository(db);

  const a = express();
  a.use('/api/webhooks/whop', express.raw({ type: 'application/json' }));
  a.use(express.json({ limit: '10mb' }));
  a.use('/api/webhooks/whop', createWhopWebhookRoutes(
    {
      subRepo, tenantRepo, userRepo, invoiceRepo,
      paymentRepo: new PaymentRepository(db), eventRepo,
      customerRepo: new PaddleCustomerRepository(db),
    },
    { webhookSecret: WHOP_SECRET },
  ));
  a.use('/api/billing', authMiddleware(JWT_SECRET), requireTenant(tenantRepo), createBillingRoutes(
    subRepo, tenantRepo, invoiceRepo, new PaymentRepository(db), eventRepo,
    new ConversationRepository(db), new UsageRepository(db), new KbDocumentRepository(db),
  ));
  app = a;

  const user = userRepo.create({ email: 'p1c@test.com', password: 'password123', name: 'P1C' });
  userId = user.id;
  tenantId = tenantRepo.create({ name: 'P1C Shop', ownerId: user.id }).id;
  subRepo.init(tenantId, 'free');
  token = jwt.sign({ sub: userId, email: 'p1c@test.com', role: 'owner', tenantId }, JWT_SECRET, { algorithm: 'HS256' });
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.WHOP_PLAN_PRO_MONTHLY;
  delete process.env.WHOP_PLAN_STARTER_MONTHLY;
  delete process.env.WHOP_API_KEY;
});

describe('bounded past_due grace (unit)', () => {
  it('entitlement ends 7 days after the failed period end', () => {
    const end = new Date(Date.now() - 8 * DAY).toISOString();
    expect(effectivePlanId({ plan: 'pro', status: 'past_due', currentPeriodEnd: end })).toBe('free');
    const recent = new Date(Date.now() - 2 * DAY).toISOString();
    expect(effectivePlanId({ plan: 'pro', status: 'past_due', currentPeriodEnd: recent })).toBe('pro');
    // Stamped deadline wins over the period-end derivation.
    const stamped = {
      plan: 'pro', status: 'past_due', currentPeriodEnd: end,
      scheduledChangeAction: 'past_due_grace',
      scheduledChangeAt: new Date(Date.now() + DAY).toISOString(),
    };
    expect(effectivePlanId(stamped)).toBe('pro');
    expect(pastDueGraceEndsAt(stamped)).toBe(stamped.scheduledChangeAt);
    // No bound derivable -> no indefinite grace.
    expect(effectivePlanId({ plan: 'pro', status: 'past_due' })).toBe('free');
  });

  it('widget serving stops at the same bound', () => {
    const old = new Date(Date.now() - 8 * DAY).toISOString();
    const recent = new Date(Date.now() - 2 * DAY).toISOString();
    expect(isServableTenant({ id: 't', subscriptionStatus: 'past_due', subscriptionPeriodEnd: old })).toBe(false);
    expect(isServableTenant({ id: 't', subscriptionStatus: 'past_due', subscriptionPeriodEnd: recent })).toBe(true);
    expect(isServableTenant({ id: 't', subscriptionStatus: 'active', subscriptionPeriodEnd: old })).toBe(true);
    // No period end = no bound to serve inside: fail closed, not forever.
    expect(isServableTenant({ id: 't', subscriptionStatus: 'past_due', subscriptionPeriodEnd: null })).toBe(false);
    expect(isServableTenant({ id: 't', subscriptionStatus: 'past_due' })).toBe(false);
    expect(isServableTenant({ id: 't', subscriptionStatus: 'past_due', subscriptionPeriodEnd: 'not-a-date' })).toBe(false);
  });

  it('refund/dispute events classify instead of ignore', () => {
    const act = (type: string) => whopEventAction(parseWhopEvent({ type, data: { id: 'x' } }));
    expect(act('refund.created')).toBe('refund');
    expect(act('refund.updated')).toBe('refund');
    expect(act('payment.refunded')).toBe('refund');
    expect(act('dispute.created')).toBe('dispute');
    expect(act('dispute.updated')).toBe('dispute');
  });
});

describe('past_due webhook stamps a non-extending deadline', () => {
  it('stamps period-end + 7d and repeats do not extend it; recovery clears it', async () => {
    let res = await whop(activateEvent('2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', 'pay_1c_1'));
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');

    res = await whop({
      type: 'membership.updated', timestamp: '2027-01-01T00:00:00.000Z',
      data: {
        id: 'mem_1c', variant_id: 'plan_pro_phase1c_test', status: 'past_due',
        current_period_end: '2027-01-01T00:00:00.000Z', updated_at: '2027-01-01T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    let sub = subRepo.findByTenant(tenantId)!;
    expect(sub.status).toBe('past_due');
    expect(sub.scheduledChangeAction).toBe('past_due_grace');
    expect(sub.scheduledChangeAt).toBe('2027-01-08T00:00:00.000Z');

    // A retry's repeat past_due must not push the deadline out.
    res = await whop({
      type: 'membership.updated', timestamp: '2027-01-05T00:00:00.000Z',
      data: {
        id: 'mem_1c', variant_id: 'plan_pro_phase1c_test', status: 'past_due',
        current_period_end: '2027-01-01T00:00:00.000Z', updated_at: '2027-01-05T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.scheduledChangeAt).toBe('2027-01-08T00:00:00.000Z');

    // Billing /current exposes the deadline.
    const cur = await request('GET', '/api/billing/current', undefined, token);
    expect(cur.body.pastDueGraceEndsAt).toBe('2027-01-08T00:00:00.000Z');

    // Recovery payment reactivates and clears the grace stamp.
    res = await whop(activateEvent('2027-01-06T00:00:00.000Z', '2027-02-01T00:00:00.000Z', 'pay_1c_2'));
    expect(res.status).toBe(200);
    sub = subRepo.findByTenant(tenantId)!;
    expect(sub.status).toBe('active');
    expect(sub.scheduledChangeAction ?? null).toBeNull();
  });
});

describe('plan-change double charge guard', () => {
  it('checkout is refused while a live membership exists', async () => {
    const res = await request('POST', '/api/billing/checkout', { plan: 'starter', interval: 'month' }, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('existing_membership_use_change_plan');
    expect(res.body.url).toBeUndefined();
  });

  it('change-plan to the same plan and to another interval are refused without checkout', async () => {
    let res = await request('POST', '/api/billing/change-plan', { plan: 'pro', interval: 'month' }, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_on_plan');

    res = await request('POST', '/api/billing/change-plan', { plan: 'starter', interval: 'year' }, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('plan_change_interval_unsupported');
    expect(res.body.checkoutUrl).toBeUndefined();
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
  });

  it('provider failure leaves the plan unchanged', async () => {
    process.env.WHOP_API_KEY = 'sk_test_1c';
    const originalFetch = global.fetch;
    global.fetch = (async () => ({ ok: false, status: 422, json: async () => ({}) })) as any;
    try {
      const res = await request('POST', '/api/billing/change-plan', { plan: 'starter', interval: 'month' }, token);
      expect(res.status).toBe(502);
      expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    } finally {
      global.fetch = originalFetch;
      delete process.env.WHOP_API_KEY;
    }
  });
});

describe('refund / dispute webhooks', () => {
  it('partial refund keeps the plan and marks the invoice', async () => {
    const res = await whop({
      type: 'refund.created', timestamp: '2027-01-10T00:00:00.000Z',
      data: {
        id: 'ref_1c_partial', payment_id: 'pay_1c_2', membership_id: 'mem_1c',
        status: 'succeeded', amount: { amount: '10.00', currency: 'usd' },
        updated_at: '2027-01-10T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_2')!.status).toBe('partially_refunded');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_2')!.amount).toBe(49);
  });

  it('pending full refund does not revoke; terminal refund.updated does', async () => {
    let res = await whop({
      type: 'refund.created', timestamp: '2027-01-11T00:00:00.000Z',
      data: {
        id: 'ref_1c_full', payment_id: 'pay_1c_2', membership_id: 'mem_1c',
        status: 'pending', refunded_amount: { amount: '49.00', currency: 'usd' },
        updated_at: '2027-01-11T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_2')!.status).toBe('refund_pending');

    res = await whop({
      type: 'refund.updated', timestamp: '2027-01-12T00:00:00.000Z',
      data: {
        id: 'ref_1c_full', payment_id: 'pay_1c_2', membership_id: 'mem_1c',
        status: 'succeeded', refunded_amount: { amount: '49.00', currency: 'usd' },
        updated_at: '2027-01-12T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('free');
    expect(sub.status).toBe('cancelled');
    expect(tenantRepo.findById(tenantId)!.plan).toBe('free');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_2')!.status).toBe('refunded');
  });

  it('refunding an old-period payment does not kill a renewed plan; lost dispute does', async () => {
    // Re-activate (new period), then refund the OLD payment pay_1c_1.
    let res = await whop(activateEvent('2027-02-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z', 'pay_1c_3'));
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');

    res = await whop({
      type: 'refund.created', timestamp: '2027-02-05T00:00:00.000Z',
      data: {
        id: 'ref_1c_old', payment_id: 'pay_1c_1', membership_id: 'mem_1c',
        status: 'succeeded', refunded_amount: { amount: '49.00', currency: 'usd' },
        updated_at: '2027-02-05T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_1')!.status).toBe('refunded');
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');

    // Open dispute: recorded, no revoke. Lost dispute: revoke.
    res = await whop({
      type: 'dispute.created', timestamp: '2027-02-10T00:00:00.000Z',
      data: {
        id: 'dsp_1c', payment_id: 'pay_1c_3', membership_id: 'mem_1c',
        status: 'needs_response', updated_at: '2027-02-10T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_3')!.status).toBe('disputed');

    res = await whop({
      type: 'dispute.updated', timestamp: '2027-02-20T00:00:00.000Z',
      data: {
        id: 'dsp_1c', payment_id: 'pay_1c_3', membership_id: 'mem_1c',
        status: 'lost', updated_at: '2027-02-20T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_3')!.status).toBe('refunded');
  });
});

describe('20-angle P1s: dispute won, cumulative partials, payment-id attribution', () => {
  it('dispute won after a lost dispute reactivates the paid plan', async () => {
    // State from the previous suite: lost dispute revoked pro -> free,
    // invoice pay_1c_3 refunded, period ends 2027-03-01.
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
    const res = await whop({
      type: 'dispute.updated', timestamp: '2027-02-25T00:00:00.000Z',
      data: {
        id: 'dsp_1c', payment_id: 'pay_1c_3', membership_id: 'mem_1c',
        status: 'won', updated_at: '2027-02-25T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd).toBe('2027-03-01T00:00:00.000Z');
    expect(tenantRepo.findById(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_3')!.status).toBe('paid');
  });

  it('cumulative partial refunds that add up to full revoke', async () => {
    let res = await whop({
      type: 'refund.created', timestamp: '2027-02-26T00:00:00.000Z',
      data: {
        id: 'ref_cum_1', payment_id: 'pay_1c_3', membership_id: 'mem_1c',
        status: 'succeeded', amount: { amount: '20.00', currency: 'usd' },
        updated_at: '2027-02-26T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_3')!.status).toBe('partially_refunded');

    // Second slice: $20 + $29 = the full $49, though this event alone
    // is only a partial amount.
    res = await whop({
      type: 'refund.created', timestamp: '2027-02-27T00:00:00.000Z',
      data: {
        id: 'ref_cum_2', payment_id: 'pay_1c_3', membership_id: 'mem_1c',
        status: 'succeeded', amount: { amount: '29.00', currency: 'usd' },
        updated_at: '2027-02-27T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_3')!.status).toBe('refunded');
  });

  it('refund carrying only a payment_id attributes via the recorded invoice', async () => {
    let res = await whop(activateEvent('2027-03-05T00:00:00.000Z', '2027-04-01T00:00:00.000Z', 'pay_1c_4'));
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');

    // No metadata, membership, customer or email — payment_id only.
    res = await whop({
      type: 'refund.created', timestamp: '2027-03-10T00:00:00.000Z',
      data: {
        id: 'ref_payonly', payment_id: 'pay_1c_4',
        status: 'succeeded', refunded_amount: { amount: '49.00', currency: 'usd' },
        updated_at: '2027-03-10T00:00:00.000Z',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.deadLetter).toBeUndefined();
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_1c_4')!.status).toBe('refunded');
  });

  it('payment belonging to another tenant dead-letters instead of revoking this one', async () => {
    let res = await whop(activateEvent('2027-04-05T00:00:00.000Z', '2027-05-01T00:00:00.000Z', 'pay_1c_5'));
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');

    const otherTenantId = tenantRepo.create({ name: 'Other Shop', ownerId: userId }).id;
    subRepo.init(otherTenantId, 'free');
    invoiceRepo.upsert({
      tenantId: otherTenantId, paddleInvoiceId: 'pay_other_tenant',
      subscriptionId: subRepo.findByTenant(otherTenantId)!.id,
      status: 'paid', amount: 49, currency: 'USD',
      paidAt: '2027-04-01T00:00:00.000Z',
      periodStart: '2027-04-01T00:00:00.000Z', periodEnd: '2027-05-01T00:00:00.000Z',
    } as any);

    res = await whop({
      type: 'refund.created', timestamp: '2027-04-10T00:00:00.000Z',
      data: {
        id: 'ref_mismatch', payment_id: 'pay_other_tenant', membership_id: 'mem_1c',
        status: 'succeeded', refunded_amount: { amount: '49.00', currency: 'usd' },
        updated_at: '2027-04-10T00:00:00.000Z', metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.deadLetter).toBe(true);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(invoiceRepo.findByPaddleInvoiceId('pay_other_tenant')!.status).toBe('paid');
  });
});
