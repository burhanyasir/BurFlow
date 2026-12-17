import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SignupEventRepository, WidgetConfigRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  effectivePlanId, getPlanConfig, normalizePlanId,
} from '@conversation-engine/saas-core';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { createSupportRoutes } from '../routes/support';
import { createBillingRoutes } from '../routes/billing';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';
import { createQuotaGuard } from '../middleware/quota-guard';

const TEST_DB = join(__dirname, '__test_batch_e__.db');
const JWT_SECRET = 'batch-e-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';
const MISSING_TENANT = '123e4567-e89b-12d3-a456-426614174000';

let db: any;
let app: express.Express;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let subRepo: SubscriptionRepository;
let ownerToken: string;
let counter = 0;

function request(method: string, path: string, body?: any, token?: string, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function makeTenant(plan?: string, status?: string) {
  counter += 1;
  const user = userRepo.create({ email: `shop${counter}@test.com`, password: 'password123', name: `Shop ${counter}` });
  const tenant = tenantRepo.create({ name: `Shop ${counter}`, ownerId: user.id });
  if (plan) {
    subRepo.init(tenant.id, plan as any);
    subRepo.update(tenant.id, {
      plan: plan as any,
      status: (status || 'active') as any,
      currentPeriodStart: new Date().toISOString(),
      currentPeriodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
    });
    tenantRepo.update(tenant.id, { plan: plan as any, subscriptionStatus: (status || 'active') as any });
  }
  const token = jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: 'owner', tenantId: tenant.id },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const billingHeaders = { 'x-test-tenant': tenant.id, 'x-test-user': user.id };
  return { user, tenant, token, billingHeaders };
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const usageRepo = new UsageRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);
  const teamMemberRepo = new TeamMemberRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo,
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    teamMemberRepo, JWT_SECRET, new SignupEventRepository(db), db,
  ));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, conversationRepo, new MessageRepository(db), subRepo,
    new WidgetConfigRepository(db), teamMemberRepo, db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));
  app.use('/api/subscription-requests', createSubscriptionRequestRoutes(
    userRepo, tenantRepo, subRepo, JWT_SECRET, db,
  ));
  // Billing behind a stub identity (role is re-read from the DB by the
  // billing gates, so the stub only supplies sub + tenant).
  app.use('/api/billing', (req: any, _res: any, next: any) => {
    req.user = { sub: req.headers['x-test-user'], role: 'owner', tenantId: req.headers['x-test-tenant'] };
    req.tenantId = req.headers['x-test-tenant'];
    next();
  }, createBillingRoutes(
    subRepo, tenantRepo, new InvoiceRepository(db), new PaymentRepository(db),
    new BillingEventRepository(db), conversationRepo, usageRepo, docRepo,
  ));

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

describe('support 32-hex ids', () => {
  it('owner can read, reply to, and close a minted ticket', async () => {
    const { token } = makeTenant('free', 'active');
    const created = await request('POST', '/api/support/tickets', { subject: 'Help', message: 'broken' }, token);
    expect(created.status).toBe(200);
    expect(created.body.ticketId).toMatch(/^[0-9a-f]{32}$/);

    const got = await request('GET', `/api/support/tickets/${created.body.ticketId}`, undefined, ownerToken);
    expect(got.status).toBe(200);
    expect(got.body.ticket.subject).toBe('Help');

    const reply = await request('POST', `/api/support/tickets/${created.body.ticketId}/messages`, { content: 'on it' }, ownerToken);
    expect(reply.status).toBe(200);

    const close = await request('POST', `/api/support/tickets/${created.body.ticketId}/close`, {}, ownerToken);
    expect(close.status).toBe(200);
  });

  it('rejects garbage ids and 404s unknown minted ids', async () => {
    expect((await request('GET', '/api/support/tickets/not-an-id', undefined, ownerToken)).status).toBe(400);
    expect((await request('GET', `/api/support/tickets/${'a'.repeat(32)}`, undefined, ownerToken)).status).toBe(404);
    expect((await request('POST', `/api/support/tickets/${'b'.repeat(32)}/close`, {}, ownerToken)).status).toBe(404);
    expect((await request('POST', `/api/support/payments/${'c'.repeat(32)}/reject`, {}, ownerToken)).status).toBe(404);
  });

  it('manual payment approval works and normalizes enterprise to advanced, clearing stale dates', async () => {
    const { tenant, token } = makeTenant('starter', 'cancelled');
    subRepo.update(tenant.id, { cancelledAt: new Date().toISOString(), trialEnd: new Date().toISOString() });

    const submitted = await request('POST', '/api/support/payment-confirm',
      { requestedPlan: 'enterprise', amount: '99', walletAccount: 'x', billingPeriod: 'yearly' }, token);
    expect(submitted.status).toBe(200);
    expect(submitted.body.paymentId).toMatch(/^[0-9a-f]{32}$/);

    const approved = await request('POST', `/api/support/payments/${submitted.body.paymentId}/approve`, {}, ownerToken);
    expect(approved.status).toBe(200);

    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.plan).toBe('advanced');
    expect(sub.status).toBe('active');
    expect(sub.cancelledAt).toBeNull();
    expect(sub.trialEnd).toBeNull();
    // yearly payment gets a year, not 30 days
    expect(new Date(sub.currentPeriodEnd).getTime()).toBeGreaterThan(Date.now() + 300 * 86400000);
    expect(tenantRepo.findById(tenant.id)!.plan).toBe('advanced');

    // already-processed payment cannot be flipped to rejected
    expect((await request('POST', `/api/support/payments/${submitted.body.paymentId}/reject`, {}, ownerToken)).status).toBe(400);
  });

  it('rejects an unknown requested plan at submit time', async () => {
    const { token } = makeTenant('free', 'active');
    const res = await request('POST', '/api/support/payment-confirm',
      { requestedPlan: 'platinum-ultra', amount: '1', walletAccount: 'x' }, token);
    expect(res.status).toBe(400);
  });
});

describe('owner existence / init-or-404', () => {
  it('404s every tenant action for a missing tenant', async () => {
    for (const [path, body] of [
      [`/api/owner/tenants/${MISSING_TENANT}/plan`, { plan: 'pro' }],
      [`/api/owner/tenants/${MISSING_TENANT}/status`, { status: 'paused' }],
      [`/api/owner/tenants/${MISSING_TENANT}/extend`, { days: 30 }],
      [`/api/owner/tenants/${MISSING_TENANT}/cancel`, {}],
      [`/api/owner/tenants/${MISSING_TENANT}/reactivate`, {}],
      [`/api/owner/tenants/${MISSING_TENANT}/rename`, { name: 'New Name' }],
    ] as const) {
      const res = await request('POST', path, body, ownerToken);
      expect(res.status, path).toBe(404);
    }
  });

  it('inits a missing subscription row instead of split-updating', async () => {
    const { tenant } = makeTenant(); // no subscription row
    expect(subRepo.findByTenant(tenant.id)).toBeNull();
    const res = await request('POST', `/api/owner/tenants/${tenant.id}/plan`, { plan: 'enterprise' }, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.plan).toBe('advanced');
    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.plan).toBe('advanced');
    expect(sub.status).toBe('active');
    expect(sub.cancelledAt).toBeNull();
    expect(sub.trialEnd).toBeNull();
    expect(tenantRepo.findById(tenant.id)!.plan).toBe('advanced');
  });

  it('paused updates both rows (no CHECK-constraint 500 / split state)', async () => {
    const { tenant } = makeTenant('pro', 'active');
    const res = await request('POST', `/api/owner/tenants/${tenant.id}/status`, { status: 'paused' }, ownerToken);
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenant.id)!.status).toBe('paused');
    expect(tenantRepo.findById(tenant.id)!.subscriptionStatus).toBe('paused');
  });

  it('status cancel stamps cancelledAt and returning to active clears it', async () => {
    const { tenant } = makeTenant('pro', 'active');
    await request('POST', `/api/owner/tenants/${tenant.id}/status`, { status: 'cancelled' }, ownerToken);
    expect(subRepo.findByTenant(tenant.id)!.cancelledAt).toBeTruthy();
    await request('POST', `/api/owner/tenants/${tenant.id}/status`, { status: 'active' }, ownerToken);
    expect(subRepo.findByTenant(tenant.id)!.cancelledAt).toBeNull();
  });

  it('extending an expired period counts from now', async () => {
    const { tenant } = makeTenant('pro', 'active');
    subRepo.update(tenant.id, { currentPeriodEnd: new Date(Date.now() - 90 * 86400000).toISOString() });
    const res = await request('POST', `/api/owner/tenants/${tenant.id}/extend`, { days: 30 }, ownerToken);
    expect(res.status).toBe(200);
    expect(new Date(res.body.newPeriodEnd).getTime()).toBeGreaterThan(Date.now() + 29 * 86400000);
  });
});

describe('resume guard', () => {
  it('customer cannot resume an owner-cancelled paid plan for free', async () => {
    const { tenant, billingHeaders } = makeTenant('advanced', 'active');
    await request('POST', `/api/owner/tenants/${tenant.id}/cancel`, {}, ownerToken);
    const res = await request('POST', '/api/billing/resume', {}, undefined, billingHeaders);
    expect(res.status).toBe(409);
    expect(subRepo.findByTenant(tenant.id)!.status).toBe('cancelled');
  });

  it('cannot resume paused / expired / past_due / already-active', async () => {
    for (const status of ['paused', 'expired', 'past_due', 'active', 'trialing']) {
      const { billingHeaders } = makeTenant('pro', status);
      const res = await request('POST', '/api/billing/resume', {}, undefined, billingHeaders);
      expect(res.status, status).toBe(409);
    }
  });

  it('self-cancelled free plan resumes and clears cancelledAt', async () => {
    const { tenant, billingHeaders } = makeTenant('free', 'active');
    expect((await request('POST', '/api/billing/cancel', {}, undefined, billingHeaders)).status).toBe(200);
    expect(subRepo.findByTenant(tenant.id)!.cancelledAt).toBeTruthy();
    const res = await request('POST', '/api/billing/resume', {}, undefined, billingHeaders);
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.status).toBe('active');
    expect(sub.plan).toBe('free');
    expect(sub.cancelledAt).toBeNull();
    expect(sub.trialEnd).toBeNull();
  });
});

describe('entitlement: status + period end', () => {
  it('effectivePlanId falls back to free unless active/trialing within period, or past_due in grace', () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    const past = new Date(Date.now() - 86400000).toISOString();
    expect(effectivePlanId({ plan: 'advanced', status: 'active', currentPeriodEnd: future })).toBe('advanced');
    expect(effectivePlanId({ plan: 'advanced', status: 'trialing', currentPeriodEnd: future })).toBe('advanced');
    expect(effectivePlanId({ plan: 'advanced', status: 'active', currentPeriodEnd: past })).toBe('free');
    for (const status of ['cancelled', 'expired', 'paused']) {
      expect(effectivePlanId({ plan: 'advanced', status, currentPeriodEnd: future }), status).toBe('free');
    }
    // Grace (batch B): past_due keeps the plan while Whop retries the
    // renewal charge — including after the period end the failed charge
    // was for. Only the terminal membership.updated downgrades.
    expect(effectivePlanId({ plan: 'advanced', status: 'past_due', currentPeriodEnd: future })).toBe('advanced');
    expect(effectivePlanId({ plan: 'advanced', status: 'past_due', currentPeriodEnd: past })).toBe('advanced');
    expect(effectivePlanId({ plan: 'enterprise', status: 'active', currentPeriodEnd: future })).toBe('advanced');
    expect(effectivePlanId(null)).toBe('free');
    expect(effectivePlanId({ plan: 'free', status: 'cancelled', currentPeriodEnd: past })).toBe('free');
  });

  it('billing /current reports free for a period-ended paid row', async () => {
    const { tenant, billingHeaders } = makeTenant('advanced', 'active');
    subRepo.update(tenant.id, { currentPeriodEnd: new Date(Date.now() - 86400000).toISOString() });
    const res = await request('GET', '/api/billing/current', undefined, undefined, billingHeaders);
    expect(res.status).toBe(200);
    expect(res.body.planId).toBe('free');
    expect(res.body.storedPlan).toBe('advanced');
    expect(res.body.entitled).toBe(false);
    expect(res.body.conversationsLimit).toBe(100);
  });

  it('billing /current keeps the paid plan during past_due grace', async () => {
    const { tenant, billingHeaders } = makeTenant('advanced', 'past_due');
    subRepo.update(tenant.id, { currentPeriodEnd: new Date(Date.now() - 86400000).toISOString() });
    const res = await request('GET', '/api/billing/current', undefined, undefined, billingHeaders);
    expect(res.status).toBe(200);
    expect(res.body.planId).toBe('advanced');
    expect(res.body.storedPlan).toBe('advanced');
    expect(res.body.entitled).toBe(true);
  });

  it('quota guard limits a cancelled paid tenant at free, not paid', async () => {
    const run = (sub: any, used: number) => new Promise<{ status: number | null }>((resolve) => {
      const guard = createQuotaGuard({
        getCurrentMonthConversations: () => used,
        getSubscription: () => sub,
      });
      const req: any = { tenantId: 't1' };
      const res: any = { status: (code: number) => ({ json: () => resolve({ status: code }) }) };
      guard(req, res, () => resolve({ status: null }));
    });
    const future = new Date(Date.now() + 86400000).toISOString();
    // 150 conversations: over free (100), under advanced (25000)
    expect((await run({ plan: 'advanced', status: 'cancelled', currentPeriodEnd: future }, 150)).status).toBe(429);
    expect((await run({ plan: 'advanced', status: 'active', currentPeriodEnd: future }, 150)).status).toBeNull();
    expect((await run({ plan: 'advanced', status: 'active', currentPeriodEnd: new Date(Date.now() - 1000).toISOString() }, 150)).status).toBe(429);
    // Grace: past_due keeps paid limits while Whop retries, even though
    // the period the failed renewal was for has already ended.
    expect((await run({ plan: 'advanced', status: 'past_due', currentPeriodEnd: new Date(Date.now() - 1000).toISOString() }, 150)).status).toBeNull();
  });
});

describe('enterprise consistency', () => {
  it('legacy aliases normalize to one tier everywhere', () => {
    expect(normalizePlanId('enterprise')).toBe('advanced');
    expect(normalizePlanId('professional')).toBe('pro');
    const enterprise = getPlanConfig('enterprise');
    const advanced = getPlanConfig('advanced');
    expect(enterprise.id).toBe('advanced');
    expect(enterprise.conversationLimit).toBe(advanced.conversationLimit);
    expect(enterprise.conversationLimit).toBe(25000); // not unlimited
  });

  it('subscription-request approval clears stale trial/cancel dates', async () => {
    const { tenant, token } = makeTenant('starter', 'cancelled');
    subRepo.update(tenant.id, { cancelledAt: new Date().toISOString(), trialEnd: new Date().toISOString() });
    const submitted = await request('POST', '/api/subscription-requests/request', { plan: 'pro', billingPeriod: 'monthly' }, token);
    expect(submitted.status).toBe(200);
    const row = db.prepare('SELECT id FROM subscription_requests WHERE tenant_id = ?').get(tenant.id) as any;
    const approved = await request('POST', `/api/subscription-requests/${row.id}/approve`, {}, ownerToken);
    expect(approved.status).toBe(200);
    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.plan).toBe('pro');
    expect(sub.cancelledAt).toBeNull();
    expect(sub.trialEnd).toBeNull();
    // reject after approval / unknown id
    expect((await request('POST', `/api/subscription-requests/${row.id}/reject`, {}, ownerToken)).status).toBe(400);
    expect((await request('POST', `/api/subscription-requests/${'d'.repeat(32)}/reject`, {}, ownerToken)).status).toBe(404);
  });
});

describe('legacy database paused migration', () => {
  it('rebuilds a pre-fix tenants CHECK so paused writes succeed', () => {
    const legacyDb = join(__dirname, '__test_batch_e_legacy__.db');
    if (existsSync(legacyDb)) rmSync(legacyDb);
    const raw = new Database(legacyDb);
    raw.exec(`CREATE TABLE tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, owner_id TEXT NOT NULL,
      plan TEXT DEFAULT 'free' CHECK (plan IN ('free','starter','professional','enterprise','pro','advanced')),
      subscription_status TEXT DEFAULT 'trialing' CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired')),
      stripe_customer_id TEXT, stripe_subscription_id TEXT, subscription_period_end TEXT,
      trial_ends_at TEXT, settings TEXT DEFAULT '{}', parent_tenant_id TEXT, custom_domain TEXT,
      white_label_branding TEXT DEFAULT '{}', notification_email TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at)
      VALUES ('t1', 'Old', 'old', 'u1', '2026-01-01', '2026-01-01');`);
    raw.close();
    const migrated: any = createDatabase(legacyDb);
    try {
      const ddl = migrated.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tenants'").get().sql;
      expect(ddl).toContain("'paused'");
      migrated.prepare("UPDATE tenants SET subscription_status = 'paused' WHERE id = 't1'").run();
      expect(migrated.prepare("SELECT subscription_status AS s FROM tenants WHERE id = 't1'").get().s).toBe('paused');
    } finally {
      try { migrated.close(); } catch { /* already closed */ }
      if (existsSync(legacyDb)) rmSync(legacyDb);
    }
  });
});
