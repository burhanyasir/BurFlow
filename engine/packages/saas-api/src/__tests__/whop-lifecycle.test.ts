import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createHmac } from 'crypto';
import {
  createDatabase, UserRepository, TenantRepository, SubscriptionRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository,
} from '@conversation-engine/saas-core';
import { createWhopWebhookRoutes, parseWhopEvent, parseWhopAmount, whopEventAction } from '../routes/whop-webhooks';

// Batch B (deep audit P0 #1): Whop lifecycle. membership.updated is the
// documented deactivation signal (status in payload); delivery order is
// not guaranteed; dead-lettered events must reprocess on redelivery;
// invoices must reference the internal subscription id and carry the
// real amount from money-object payloads.

const TEST_DB = join(__dirname, '__test_whop_lifecycle__.db');
const WHOP_SECRET = 'ws_test_whop_lifecycle';

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let subRepo: SubscriptionRepository;
let tenantId = '';

async function whopRequest(body: any, id?: string) {
  const payload = JSON.stringify(body);
  const eventId = id || `msg_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', WHOP_SECRET).update(`${eventId}.${ts}.${payload}`).digest('base64');
  const headers = {
    'Content-Type': 'application/json',
    'webhook-id': eventId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`,
  };
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path: '/api/webhooks/whop', method: 'POST', headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); let b: any = null; try { b = data ? JSON.parse(data) : null; } catch { b = { raw: data.slice(0, 200) }; } resolve({ status: res.statusCode, body: b }); });
      });
      r.write(payload);
      r.end();
    });
  });
}

function membershipEvent(type: string, over: Record<string, any> = {}) {
  return {
    type,
    timestamp: over.timestamp || '2026-12-01T00:00:00.000Z',
    data: {
      id: 'mem_life1', variant_id: 'plan_pro_lifecycle_test',
      member_id: 'mber_life1', user_id: 'user_life1',
      customer_email: 'life@test.com', status: 'active',
      cancel_at_period_end: false,
      current_period_end: '2027-01-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
      metadata: { tenant_id: tenantId },
      ...over.data,
    },
  };
}

beforeAll(() => {
  process.env.WHOP_PLAN_PRO_MONTHLY = 'plan_pro_lifecycle_test';
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);

  const a = express();
  a.use('/api/webhooks/whop', express.raw({ type: 'application/json' }));
  a.use('/api/webhooks/whop', createWhopWebhookRoutes(
    {
      subRepo, tenantRepo, userRepo,
      invoiceRepo: new InvoiceRepository(db),
      paymentRepo: new PaymentRepository(db),
      eventRepo: new BillingEventRepository(db),
      customerRepo: new PaddleCustomerRepository(db),
    },
    { webhookSecret: WHOP_SECRET },
  ));
  app = a;

  const user = userRepo.create({ email: 'life@test.com', password: 'password123', name: 'Life' });
  tenantId = tenantRepo.create({ name: 'Life Shop', ownerId: user.id }).id;
  subRepo.init(tenantId, 'free');
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.WHOP_PLAN_PRO_MONTHLY;
  delete process.env.WHOP_PLAN_STARTER_MONTHLY;
});

describe('classification + amount parsing (unit)', () => {
  it('membership.updated classifies by payload status', () => {
    const act = (status: string, extra: any = {}) =>
      whopEventAction(parseWhopEvent({ type: 'membership.updated', data: { id: 'mem_x', status, ...extra } }));
    expect(act('active')).toBe('activate');
    expect(act('trialing')).toBe('activate');
    expect(act('canceled')).toBe('deactivate');
    expect(act('expired')).toBe('deactivate');
    expect(act('past_due')).toBe('past_due');
    expect(act('canceling')).toBe('ignore');
    expect(act('')).toBe('unknown');
    expect(act('', { valid: false })).toBe('deactivate');
    // cancel scheduled but still active: access continues
    expect(act('active', { cancel_at_period_end: true })).toBe('activate');
  });

  it('amount parses money objects, numeric strings and legacy numbers', () => {
    expect(parseWhopAmount({ data: { total: { amount: '49.00', currency: 'usd' } } }))
      .toEqual({ amount: 49, currency: 'USD' });
    expect(parseWhopAmount({ data: { final_amount: 29, currency: 'eur' } }))
      .toEqual({ amount: 29, currency: 'EUR' });
    expect(parseWhopAmount({ data: { total: 49 } }).amount).toBe(49);
    expect(parseWhopAmount({ data: {} }).amount).toBeNull();
  });
});

describe('membership.updated lifecycle', () => {
  it('activates, records cancel_at_period_end without downgrading, then downgrades on terminal status', async () => {
    let res = await whopRequest(membershipEvent('membership.activated'));
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
    expect(subRepo.findByTenant(tenantId)!.currentPeriodEnd).toBe('2027-01-01T00:00:00.000Z');

    // Customer cancels at period end: still active, access kept.
    res = await whopRequest(membershipEvent('membership.updated', {
      data: { cancel_at_period_end: true, updated_at: '2026-12-05T00:00:00.000Z' },
    }));
    expect(res.status).toBe(200);
    let sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('active');
    expect(sub.scheduledChangeAction).toBe('cancel');
    expect(sub.scheduledChangeAt).toBe('2027-01-01T00:00:00.000Z');

    // Period ends: membership.updated with terminal status downgrades.
    // (This was previously ignored entirely — churned kept paid forever.)
    res = await whopRequest(membershipEvent('membership.updated', {
      data: { status: 'canceled', cancel_at_period_end: false, updated_at: '2027-01-01T00:00:00.000Z' },
    }));
    expect(res.status).toBe(200);
    sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('free');
    expect(sub.status).toBe('cancelled');
    expect(sub.scheduledChangeAction ?? null).toBeNull();
    expect(tenantRepo.findById(tenantId)!.plan).toBe('free');
  });

  it('out-of-order activation delivered after cancellation does not resurrect', async () => {
    // The original activation (2026-12-01) redelivered late under a new
    // webhook-id, after the 2027-01-01 cancellation was applied.
    const res = await whopRequest(membershipEvent('membership.activated'));
    expect(res.body.ignored).toBe('stale-out-of-order');
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
  });

  it('reactivation with a newer timestamp applies and clears cancelledAt', async () => {
    const res = await whopRequest(membershipEvent('membership.updated', {
      data: { status: 'active', updated_at: '2027-01-02T00:00:00.000Z' },
    }));
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('active');
    expect(sub.cancelledAt ?? null).toBeNull();
  });

  it('out-of-order deactivation delivered after reactivation is ignored', async () => {
    const res = await whopRequest(membershipEvent('membership.updated', {
      data: { status: 'expired', updated_at: '2027-01-01T12:00:00.000Z' },
    }));
    expect(res.body.ignored).toBe('stale-out-of-order');
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('pro');
  });

  it('past_due keeps the plan and marks status; recovery payment reactivates', async () => {
    let res = await whopRequest(membershipEvent('membership.updated', {
      data: { status: 'past_due', updated_at: '2027-02-01T00:00:00.000Z' },
    }));
    expect(res.status).toBe(200);
    let sub = subRepo.findByTenant(tenantId)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('past_due');

    res = await whopRequest({
      type: 'payment.succeeded',
      timestamp: '2027-02-02T00:00:00.000Z',
      data: {
        id: 'pay_life_recovery', variant_id: 'plan_pro_lifecycle_test',
        membership_id: 'mem_life1', member_id: 'mber_life1',
        customer_email: 'life@test.com',
        total: { amount: '49.00', currency: 'usd' }, currency: 'usd',
        status: 'paid', paid_at: '2027-02-02T00:00:00.000Z',
        updated_at: '2027-02-02T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.status).toBe(200);
    sub = subRepo.findByTenant(tenantId)!;
    expect(sub.status).toBe('active');
    expect(sub.plan).toBe('pro');
  });
});

describe('invoice recording', () => {
  it('invoice references the internal subscription id and carries the money-object amount', () => {
    const row = db.prepare('SELECT * FROM invoices WHERE paddle_invoice_id = ?').get('pay_life_recovery');
    expect(row).toBeTruthy();
    expect(row.amount).toBe(49);
    expect(row.currency).toBe('USD');
    expect(row.subscription_id).toBe(subRepo.findByTenant(tenantId)!.id);
    expect(row.subscription_id).not.toBe('mem_life1');
  });

  it('stale payment still records its invoice without changing the plan', async () => {
    // Cancel first (newer), then a late-delivered older payment arrives.
    let res = await whopRequest(membershipEvent('membership.updated', {
      data: { status: 'canceled', updated_at: '2027-03-01T00:00:00.000Z' },
    }));
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');

    res = await whopRequest({
      type: 'payment.succeeded',
      timestamp: '2027-02-15T00:00:00.000Z',
      data: {
        id: 'pay_life_stale', variant_id: 'plan_pro_lifecycle_test',
        membership_id: 'mem_life1', customer_email: 'life@test.com',
        final_amount: 49, currency: 'usd', status: 'paid',
        paid_at: '2027-02-15T00:00:00.000Z', updated_at: '2027-02-15T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    });
    expect(res.body.ignored).toBe('stale-out-of-order');
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');
    const row = db.prepare('SELECT * FROM invoices WHERE paddle_invoice_id = ?').get('pay_life_stale');
    expect(row.amount).toBe(49);
  });
});

describe('idempotency does not poison retries', () => {
  it('dead-lettered event reprocesses on redelivery after config is fixed', async () => {
    const body = {
      type: 'payment.succeeded',
      timestamp: '2027-03-05T00:00:00.000Z',
      data: {
        id: 'pay_life_retry', variant_id: 'plan_starter_lifecycle_test',
        membership_id: 'mem_life2', customer_email: 'life@test.com',
        total: { amount: '29.00', currency: 'usd' }, currency: 'usd',
        status: 'paid', updated_at: '2027-03-05T00:00:00.000Z',
        metadata: { tenant_id: tenantId },
      },
    };
    // Variant not configured yet -> dead letter.
    let res = await whopRequest(body, 'msg_life_retry');
    expect(res.body.deadLetter).toBe(true);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('free');

    // Operator fixes env; Whop redelivers with the SAME webhook-id.
    process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_lifecycle_test';
    res = await whopRequest(body, 'msg_life_retry');
    expect(res.body.duplicate).toBeUndefined();
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('starter');
    const row = db.prepare('SELECT * FROM billing_events WHERE paddle_event_id = ?').get('msg_life_retry');
    expect(row.status).toBe('processed');

    // A further redelivery of the now-processed event is a duplicate.
    res = await whopRequest(body, 'msg_life_retry');
    expect(res.body.duplicate).toBe(true);
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('starter');
  });

  it('membership.updated with unreadable status dead-letters instead of guessing', async () => {
    const res = await whopRequest({
      type: 'membership.updated',
      data: { id: 'mem_life2', variant_id: 'plan_starter_lifecycle_test', metadata: { tenant_id: tenantId } },
    });
    expect(res.body.deadLetter).toBe(true);
    expect(res.body.ignored).toBe('membership-status-unknown');
    expect(subRepo.findByTenant(tenantId)!.plan).toBe('starter');
  });
});
