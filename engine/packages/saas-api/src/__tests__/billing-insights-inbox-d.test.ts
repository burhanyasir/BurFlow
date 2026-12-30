import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KbDocumentRepository, SubscriptionRepository, InvoiceRepository,
  PaymentRepository, BillingEventRepository, WidgetConfigRepository,
  TeamMemberRepository, UnansweredQuestionRepository,
  UnansweredQuestionClusterRepository, KnowledgeSuggestionRepository,
  CitationAnalyticsRepository, ConversationInsightsRepository, WHOP_TIERS,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createBillingRoutes } from '../routes/billing';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';
import { createSupportRoutes } from '../routes/support';
import { createActivationRoutes } from '../routes/admin-activation';
import { normalizeBillingPeriod, billingPeriodFromBody, approvalPeriodEnd } from '../utils/billing-period';
import { isValidEntityId, validateEntityId } from '../middleware/validate';

// Regression coverage for: billing period normalization (month/year) with
// yearly approval duration, checkout fallback only when not configured,
// Insights usage in conversation units with canonical limits, and owner
// inbox IDs minted as 32-char hex.

const TEST_DB = join(__dirname, '__test_billing_insights_inbox_d__.db');
const JWT_SECRET = 'test-secret-billing-insights-inbox-d';
const OWNER_EMAIL = 'platform-owner-d@test.com';

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let conversationRepo: ConversationRepository;
let usageRepo: UsageRepository;
let subRepo: SubscriptionRepository;
let ownerToken: string;
let counter = 0;

function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

async function freshTenant() {
  counter += 1;
  const res = await request('POST', '/api/auth/signup', {
    email: `dash-d-${counter}@test.com`, password: 'password123',
    name: 'Dash D', companyName: `Dash D Co ${counter}`,
  });
  expect(res.status).toBeLessThan(300);
  return { token: res.body.token as string, tenantId: res.body.tenant.id as string, email: `dash-d-${counter}@test.com` };
}

function daysFromNow(iso: string): number {
  return (new Date(iso).getTime() - Date.now()) / 86400000;
}

beforeAll(async () => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  db.prepare(`CREATE TABLE IF NOT EXISTS subscription_requests (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_email TEXT NOT NULL,
    user_name TEXT, requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'month',
    status TEXT DEFAULT 'pending', owner_notes TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();

  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  usageRepo = new UsageRepository(db);
  const docRepo = new KbDocumentRepository(db);
  subRepo = new SubscriptionRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/billing', auth, tenantGuard, createBillingRoutes(
    subRepo, tenantRepo, new InvoiceRepository(db), new PaymentRepository(db),
    new BillingEventRepository(db), conversationRepo, usageRepo, docRepo,
  ));
  app.use('/api/billing/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));
  app.use('/api/owner/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, conversationRepo, messageRepo, subRepo,
    new WidgetConfigRepository(db), new TeamMemberRepository(db), db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));
  app.use('/api/admin', auth, tenantGuard, createActivationRoutes(
    new UnansweredQuestionRepository(db),
    new UnansweredQuestionClusterRepository(db),
    new KnowledgeSuggestionRepository(db),
    new CitationAnalyticsRepository(db),
    new ConversationInsightsRepository(db),
    tenantRepo, usageRepo, subRepo, conversationRepo, messageRepo,
  ));

  // Owner-panel tokens are minted for a real user row and revocation
  // (token_version) is checked against it — mirror that here.
  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('billing period normalization', () => {
  it('maps every legacy alias to canonical month/year', () => {
    for (const v of ['month', 'monthly', 'mo', ' Monthly ']) expect(normalizeBillingPeriod(v)).toBe('month');
    for (const v of ['year', 'yearly', 'annual', 'annually', 'yr', 'YEAR']) expect(normalizeBillingPeriod(v)).toBe('year');
    for (const v of ['weekly', '', null, undefined, 12]) expect(normalizeBillingPeriod(v)).toBeNull();
    expect(billingPeriodFromBody({})).toBe('month');
    expect(billingPeriodFromBody({ billingPeriod: 'yearly' })).toBe('year');
    expect(billingPeriodFromBody({ interval: 'annual' })).toBe('year');
    expect(billingPeriodFromBody({ billingPeriod: 'weekly' })).toBeNull();
  });

  it('yearly approval lasts a year, monthly 30 days', () => {
    const from = new Date('2026-01-01T00:00:00.000Z');
    expect(approvalPeriodEnd('year', from)).toBe('2027-01-01T00:00:00.000Z');
    expect(approvalPeriodEnd('yearly', from)).toBe('2027-01-01T00:00:00.000Z');
    expect(approvalPeriodEnd('month', from)).toBe('2026-01-31T00:00:00.000Z');
    expect(approvalPeriodEnd('monthly', from)).toBe('2026-01-31T00:00:00.000Z');
  });

  it('stores canonical period and approves a yearly request for ~365 days', async () => {
    const t = await freshTenant();
    const submit = await request('POST', '/api/billing/requests/request', { plan: 'pro', billingPeriod: 'yearly' }, t.token);
    expect(submit.status).toBe(200);
    expect(submit.body.billingPeriod).toBe('year');
    const row = db.prepare('SELECT id, billing_period FROM subscription_requests WHERE tenant_id = ?').get(t.tenantId);
    expect(row.billing_period).toBe('year');

    const pending = await request('GET', '/api/billing/requests/pending', undefined, t.token);
    expect(pending.body.request.billingPeriod).toBe('year');

    const approve = await request('POST', `/api/owner/requests/${row.id}/approve`, {}, ownerToken);
    expect(approve.status).toBe(200);
    expect(approve.body.billingPeriod).toBe('year');
    expect(daysFromNow(approve.body.periodEnd)).toBeGreaterThan(360);
    expect(daysFromNow(approve.body.periodEnd)).toBeLessThan(370);
  });

  it('normalizes legacy stored periods on read and approval', async () => {
    const t = await freshTenant();
    const id = 'a'.repeat(32);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO subscription_requests
      (id, tenant_id, user_email, user_name, requested_plan, billing_period, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'starter', 'annual', 'pending', ?, ?)`).run(id, t.tenantId, t.email, 'Dash D', now, now);
    const pending = await request('GET', '/api/billing/requests/pending', undefined, t.token);
    expect(pending.body.request.billingPeriod).toBe('year');
    const approve = await request('POST', `/api/owner/requests/${id}/approve`, {}, ownerToken);
    expect(approve.status).toBe(200);
    expect(daysFromNow(approve.body.periodEnd)).toBeGreaterThan(360);
  });

  it('rejects an unrecognized period instead of billing monthly', async () => {
    const t = await freshTenant();
    const res = await request('POST', '/api/billing/requests/request', { plan: 'pro', billingPeriod: 'weekly' }, t.token);
    expect(res.status).toBe(400);
    const checkout = await request('POST', '/api/billing/checkout', { plan: 'starter', billingPeriod: 'weekly' }, t.token);
    expect(checkout.status).toBe(400);
  });
});

describe('checkout fails closed unless tenant-bound (no static fallback)', () => {
  const starter = WHOP_TIERS.find(t => t.id === 'starter')!;
  let savedMonthly = '';
  let savedYearly = '';
  beforeAll(() => {
    savedMonthly = starter.monthly.checkoutUrl;
    savedYearly = starter.yearly.checkoutUrl;
    delete process.env.WHOP_API_KEY;
    delete process.env.WHOP_ACCOUNT_ID;
  });
  afterAll(() => {
    starter.monthly.checkoutUrl = savedMonthly;
    starter.yearly.checkoutUrl = savedYearly;
    delete process.env.WHOP_API_KEY;
    delete process.env.WHOP_ACCOUNT_ID;
    delete process.env.WHOP_PLAN_STARTER_YEARLY;
  });

  it('reports checkout_not_configured when no checkout exists', async () => {
    starter.monthly.checkoutUrl = '';
    starter.yearly.checkoutUrl = '';
    const t = await freshTenant();
    const res = await request('POST', '/api/billing/checkout', { plan: 'starter', billingPeriod: 'yearly' }, t.token);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('checkout_not_configured');
    expect(res.body.checkoutConfigured).toBe(false);
  });

  it('static link alone is partial config: errors, never sells unbound', async () => {
    starter.monthly.checkoutUrl = 'https://whop.com/checkout/plan_starter_monthly_static';
    starter.yearly.checkoutUrl = 'https://whop.com/checkout/plan_starter_yearly_static';
    const t = await freshTenant();
    for (const billingPeriod of ['annual', 'monthly']) {
      const res = await request('POST', '/api/billing/checkout', { plan: 'starter', billingPeriod }, t.token);
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('checkout_misconfigured');
      expect(res.body.url).toBeUndefined();
    }
  });

  it('api key without account/variant is partial config: errors, no static link', async () => {
    starter.monthly.checkoutUrl = 'https://whop.com/checkout/plan_starter_monthly_static';
    process.env.WHOP_API_KEY = 'test-key-only';
    try {
      const t = await freshTenant();
      const res = await request('POST', '/api/billing/checkout', { plan: 'starter', billingPeriod: 'monthly' }, t.token);
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('checkout_misconfigured');
      expect(res.body.url).toBeUndefined();
    } finally {
      delete process.env.WHOP_API_KEY;
    }
  });

  it('provider failure does not fall back to the static link', async () => {
    starter.yearly.checkoutUrl = 'https://whop.com/checkout/plan_starter_yearly_static';
    process.env.WHOP_API_KEY = 'test-key';
    process.env.WHOP_ACCOUNT_ID = 'test-account';
    process.env.WHOP_PLAN_STARTER_YEARLY = 'plan_starter_yearly_variant';
    const realFetch = global.fetch;
    global.fetch = (async () => ({ ok: false, status: 500, json: async () => ({}) })) as any;
    try {
      const t = await freshTenant();
      const res = await request('POST', '/api/billing/checkout', { plan: 'starter', billingPeriod: 'year' }, t.token);
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('checkout_provider_error');
      expect(res.body.checkoutConfigured).toBe(true);
      expect(res.body.url).toBeUndefined();
    } finally {
      global.fetch = realFetch;
      delete process.env.WHOP_API_KEY;
      delete process.env.WHOP_ACCOUNT_ID;
      delete process.env.WHOP_PLAN_STARTER_YEARLY;
    }
  });
});

describe('insights usage in conversation units with canonical limits', () => {
  it('quota, percent and remaining count conversations, not messages', async () => {
    const t = await freshTenant();
    subRepo.init(t.tenantId, 'pro' as any);
    subRepo.update(t.tenantId, { plan: 'pro' as any, status: 'active' });
    for (let i = 0; i < 50; i++) conversationRepo.create(t.tenantId, `insights-conv-${i}`);
    const month = new Date().toISOString().slice(0, 7);
    usageRepo.incrementMessages(t.tenantId, month, 5000);

    const res = await request('GET', '/api/admin/usage/current', undefined, t.token);
    expect(res.status).toBe(200);
    expect(res.body.currentMonthConversations).toBe(50);
    expect(res.body.monthlyQuota).toBe(10000);
    expect(res.body.usagePercent).toBe(0.5);
    expect(res.body.monthlyUsage).toBe(50);
    expect(res.body.planLimit).toBe(10000);
    expect(res.body.planUsagePct).toBe(0.5);
    expect(res.body.remainingQuota).toBe(9950);
    expect(res.body.quotaUnit).toBe('conversations');
    expect(res.body.alerts).toEqual([]);

    const history = await request('GET', '/api/admin/usage/history', undefined, t.token);
    expect(history.status).toBe(200);
    const current = history.body.history.find((h: any) => h.month === month);
    expect(current.conversations).toBe(50);
    expect(current.quota).toBe(10000);
    expect(current.percent).toBe(0.5);
  });

  it('legacy enterprise alias gets the canonical advanced limit', async () => {
    // Batch E: 'enterprise' is an alias for 'advanced' (the Whop top
    // tier), never a distinct unlimited tier — normalizePlanId maps it
    // everywhere so limits/price cannot disagree.
    const t = await freshTenant();
    subRepo.init(t.tenantId, 'enterprise' as any);
    subRepo.update(t.tenantId, { plan: 'enterprise' as any, status: 'active' });
    const res = await request('GET', '/api/admin/usage/current', undefined, t.token);
    expect(res.status).toBe(200);
    expect(res.body.monthlyQuota).toBe(25000);
    expect(res.body.usagePercent).toBe(0);
    expect(res.body.remainingQuota).toBe(25000);
  });
});

describe('owner inbox 32-hex IDs', () => {
  it('validator accepts 32-hex and dashed UUID, rejects garbage', () => {
    expect(isValidEntityId('0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isValidEntityId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isValidEntityId('0123456789abcdef0123456789abcde')).toBe(false);
    expect(isValidEntityId('not-a-real-id')).toBe(false);
    expect(validateEntityId('0123456789abcdef0123456789abcdef', 'id')).toBeNull();
    expect(validateEntityId('nope', 'id')).toEqual({ field: 'id', message: 'Must be a valid id' });
  });

  it('owner can open, reply to and close a minted ticket; user lists only own', async () => {
    const t = await freshTenant();
    const other = await freshTenant();
    const created = await request('POST', '/api/support/tickets', { subject: 'Billing help', message: 'Question' }, t.token);
    expect(created.status).toBe(200);
    expect(created.body.ticketId).toMatch(/^[0-9a-f]{32}$/);

    const own = await request('GET', '/api/support/tickets?status=all', undefined, t.token);
    expect(own.status).toBe(200);
    expect(own.body.tickets.map((x: any) => x.id)).toContain(created.body.ticketId);
    const others = await request('GET', '/api/support/tickets?status=all', undefined, other.token);
    expect(others.body.tickets.map((x: any) => x.id)).not.toContain(created.body.ticketId);

    const opened = await request('GET', `/api/support/tickets/${created.body.ticketId}`, undefined, ownerToken);
    expect(opened.status).toBe(200);
    expect(opened.body.messages.length).toBeGreaterThan(0);
    const replied = await request('POST', `/api/support/tickets/${created.body.ticketId}/messages`, { content: 'On it' }, ownerToken);
    expect(replied.status).toBe(200);
    const closed = await request('POST', `/api/support/tickets/${created.body.ticketId}/close`, {}, ownerToken);
    expect(closed.status).toBe(200);
    const garbage = await request('GET', '/api/support/tickets/not-a-real-id', undefined, ownerToken);
    expect(garbage.status).toBe(400);
  });

  it('owner can read and reply to a 32-hex agent conversation', async () => {
    const t = await freshTenant();
    const convId = 'b'.repeat(32);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversations (id, tenant_id, session_id, started_at, message_count, status)
      VALUES (?, ?, 'sess-1', ?, 1, 'active')`).run(convId, t.tenantId, now);
    db.prepare(`INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
      VALUES (?, ?, ?, 'user', 'Hello', 1, ?)`).run('c'.repeat(32), convId, t.tenantId, now);
    const msgs = await request('GET', `/api/support/agent-conversations/${convId}/messages`, undefined, ownerToken);
    expect(msgs.status).toBe(200);
    expect(msgs.body.messages).toHaveLength(1);
    const reply = await request('POST', `/api/support/agent-conversations/${convId}/reply`, { content: 'Hi there' }, ownerToken);
    expect(reply.status).toBe(200);
  });

  it('yearly payment confirmation approves for ~365 days', async () => {
    const t = await freshTenant();
    const submitted = await request('POST', '/api/support/payment-confirm', {
      requestedPlan: 'starter', amount: '278', billingPeriod: 'yearly',
    }, t.token);
    expect(submitted.status).toBe(200);
    expect(submitted.body.paymentId).toMatch(/^[0-9a-f]{32}$/);
    expect(submitted.body.billingPeriod).toBe('year');
    const row = db.prepare('SELECT billing_period FROM payment_confirmations WHERE id = ?').get(submitted.body.paymentId);
    expect(row.billing_period).toBe('year');

    const approve = await request('POST', `/api/support/payments/${submitted.body.paymentId}/approve`, {}, ownerToken);
    expect(approve.status).toBe(200);
    const sub = subRepo.findByTenant(t.tenantId)!;
    expect(sub.plan).toBe('starter');
    expect(daysFromNow(sub.currentPeriodEnd!)).toBeGreaterThan(360);
    expect(daysFromNow(sub.currentPeriodEnd!)).toBeLessThan(370);
  });
});
