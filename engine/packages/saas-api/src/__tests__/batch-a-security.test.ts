import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, TeamMemberRepository, InvitationRepository,
  ActivityRepository, EnhancedApiKeyRepository, SubscriptionRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository, ConversationRepository, UsageRepository,
  KbDocumentRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware, guardPublicWidgetRoutes } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createTeamRoutes } from '../routes/team';
import { createApiKeyRoutes } from '../routes/api-keys';
import { createWidgetRoutes } from '../routes/widget';
import { createBillingRoutes } from '../routes/billing';
import { createWhopWebhookRoutes, parseWhopEvent } from '../routes/whop-webhooks';

// Batch A part 1 regressions:
//  P0-1 Whop flat payload (variant_id / customer_email / membership_id)
//       + tenant binding + dead-letter log
//  P0-2 POST /api/widget/verify public-config whitelist
//  P0-4 team role in JWT + viewer restrictions

const TEST_DB = join(__dirname, '__test_batch_a__.db');
const JWT_SECRET = 'batch-a-jwt-secret';
const WHOP_SECRET = 'ws_batch_a_secret';

let db: Database.Database;
let app: express.Express;
let tenantRepo: TenantRepository;
let userRepo: UserRepository;
let teamRepo: TeamMemberRepository;
let subRepo: SubscriptionRepository;
let eventRepo: BillingEventRepository;
let widgetConfigRepo: WidgetConfigRepository;

let ownerToken = '';
let ownerTenantId = '';
let viewerToken = '';
let viewerRefresh = '';
let viewerUserId = '';

async function request(method: string, path: string, body?: any, token?: string, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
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
      if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body));
      r.end();
    });
  });
}

async function whopRequest(body: any, id?: string) {
  const payload = JSON.stringify(body);
  const eventId = id || `msg_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', WHOP_SECRET).update(`${eventId}.${ts}.${payload}`).digest('base64');
  return request('POST', '/api/webhooks/whop', payload, undefined, {
    'webhook-id': eventId,
    'webhook-timestamp': ts,
    'webhook-signature': `v1,${sig}`,
  });
}

function deadLetters(): any[] {
  return (db.prepare("SELECT * FROM billing_events WHERE status LIKE 'dead_letter:%' ORDER BY created_at ASC").all() as any[]);
}

beforeAll(async () => {
  process.env.WIDGET_SECRET = 'batch-a-widget-secret';
  process.env.WHOP_PLAN_PRO_MONTHLY = 'plan_pro_monthly_test';
  process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_monthly_test';
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  subRepo = new SubscriptionRepository(db);
  eventRepo = new BillingEventRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);

  const a = express();
  a.use('/api/webhooks/whop', express.raw({ type: 'application/json' }));
  a.use(express.json({ limit: '10mb' }));
  a.use('/api/webhooks/whop', createWhopWebhookRoutes(
    {
      subRepo, tenantRepo, userRepo,
      invoiceRepo: new InvoiceRepository(db),
      paymentRepo: new PaymentRepository(db),
      eventRepo,
      customerRepo: new PaddleCustomerRepository(db),
    },
    { webhookSecret: WHOP_SECRET },
  ));
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, widgetConfigRepo));
  a.use('/api/widget', guardPublicWidgetRoutes(tenantRepo, widgetConfigRepo),
    createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/team', auth, tenantGuard,
    createTeamRoutes(teamRepo, new InvitationRepository(db), new ActivityRepository(db), tenantRepo, userRepo));
  a.use('/api/api-keys', auth, tenantGuard,
    createApiKeyRoutes(new EnhancedApiKeyRepository(db), tenantRepo));
  a.use('/api/billing', auth, tenantGuard, createBillingRoutes(
    subRepo, tenantRepo, new InvoiceRepository(db), new PaymentRepository(db),
    eventRepo, new ConversationRepository(db), new UsageRepository(db), new KbDocumentRepository(db),
  ));
  app = a;

  const signup = await request('POST', '/api/auth/signup', {
    email: 'batch-a-owner@test.com', password: 'password123', name: 'Owner', companyName: 'Batch A Co',
  });
  expect(signup.status).toBe(201);
  ownerToken = signup.body.token;
  ownerTenantId = signup.body.tenant.id;

  // Team-only viewer: account exists, owns no workspace.
  const viewer = userRepo.create({ email: 'batch-a-viewer@test.com', password: 'password123', name: 'Viewer' });
  viewerUserId = viewer.id;
  teamRepo.add(ownerTenantId, viewer.id, viewer.email, viewer.name, 'viewer', 'owner');
  const login = await request('POST', '/api/auth/login', { email: 'batch-a-viewer@test.com', password: 'password123' });
  expect(login.status).toBe(200);
  viewerToken = login.body.token;
  viewerRefresh = login.body.refreshToken;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.WIDGET_SECRET;
  delete process.env.WHOP_PLAN_PRO_MONTHLY;
  delete process.env.WHOP_PLAN_STARTER_MONTHLY;
  delete process.env.WHOP_API_KEY;
  delete process.env.WHOP_ACCOUNT_ID;
});

describe('P0-1 Whop payload parsing', () => {
  it('parses the current flat payload shape', () => {
    const parsed = parseWhopEvent({
      type: 'payment.succeeded',
      data: {
        id: 'pay_1', variant_id: 'plan_pro_monthly_test',
        customer_email: 'Buyer@Test.com', membership_id: 'mem_1',
        member_id: 'member_1', metadata: { tenant_id: 'tenant-123' },
      },
    });
    expect(parsed.variantId).toBe('plan_pro_monthly_test');
    expect(parsed.customerEmail).toBe('buyer@test.com');
    expect(parsed.membershipId).toBe('mem_1');
    expect(parsed.customerId).toBe('member_1');
    expect(parsed.metadataTenantId).toBe('tenant-123');
  });

  it('still parses the older nested payload shape', () => {
    const parsed = parseWhopEvent({
      type: 'membership.activated',
      data: { id: 'mem_2', plan: { id: 'plan_x' }, user: { id: 'user_1', email: 'a@test.com' } },
    });
    expect(parsed.variantId).toBe('plan_x');
    expect(parsed.membershipId).toBe('mem_2');
    expect(parsed.customerEmail).toBe('a@test.com');
  });

  it('activates via metadata tenant binding even when buyer email differs', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_flat_1', variant_id: 'plan_pro_monthly_test', total: 49, currency: 'usd',
        customer_email: 'someone-else@test.com', membership_id: 'mem_flat_1',
        member_id: 'member_flat_1', metadata: { tenant_id: ownerTenantId },
      },
    });
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(ownerTenantId)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('active');
    expect(sub.paddleSubscriptionId).toBe('mem_flat_1');
    expect(sub.paddleCustomerId).toBe('member_flat_1');
    expect(sub.paddlePriceId).toBe('plan_pro_monthly_test');
    expect(tenantRepo.findById(ownerTenantId)!.plan).toBe('pro');
  });

  it('activates via customer_email when no metadata is present', async () => {
    const res = await whopRequest({
      type: 'membership.activated',
      data: {
        variant_id: 'plan_starter_monthly_test',
        customer_email: 'batch-a-owner@test.com', membership_id: 'mem_flat_2',
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(ownerTenantId)!.plan).toBe('starter');
    expect(subRepo.findByTenant(ownerTenantId)!.paddleSubscriptionId).toBe('mem_flat_2');
  });

  it('dead-letters an unknown variant instead of activating a guessed tier', async () => {
    const before = deadLetters().length;
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_unknown', variant_id: 'plan_not_configured',
        customer_email: 'batch-a-owner@test.com', membership_id: 'mem_unknown',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.deadLetter).toBe(true);
    expect(subRepo.findByTenant(ownerTenantId)!.plan).toBe('starter');
    const letters = deadLetters();
    expect(letters.length).toBe(before + 1);
    expect(letters[letters.length - 1].status).toBe('dead_letter:unknown-variant');
    expect(letters[letters.length - 1].tenant_id).toBe(ownerTenantId);
  });

  it('dead-letters a purchase it cannot attribute to any tenant', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_orphan', variant_id: 'plan_pro_monthly_test',
        customer_email: 'nobody@test.com', membership_id: 'mem_orphan',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.deadLetter).toBe(true);
    const letters = deadLetters();
    expect(letters[letters.length - 1].status).toBe('dead_letter:tenant-unresolved');
    expect(letters[letters.length - 1].tenant_id).toBeNull();
  });

  it('ignores deactivation of a stale membership, honours the bound one', async () => {
    // Bound membership is mem_flat_2 (starter). An older membership
    // deactivating must not downgrade the current plan.
    const stale = await whopRequest({
      type: 'membership.deactivated',
      data: { membership_id: 'mem_flat_1', customer_email: 'batch-a-owner@test.com' },
    });
    expect(stale.body.ignored).toBe('stale-membership');
    expect(subRepo.findByTenant(ownerTenantId)!.plan).toBe('starter');

    const bound = await whopRequest({
      type: 'membership.deactivated',
      data: { membership_id: 'mem_flat_2', customer_email: 'batch-a-owner@test.com' },
    });
    expect(bound.status).toBe(200);
    expect(subRepo.findByTenant(ownerTenantId)!.plan).toBe('free');
  });

  it('checkout binds the tenant via Whop checkout configuration metadata', async () => {
    process.env.WHOP_API_KEY = 'test-key';
    process.env.WHOP_ACCOUNT_ID = 'biz_test';
    const originalFetch = global.fetch;
    let sentBody: any = null;
    global.fetch = (async (_url: any, init: any) => {
      sentBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ purchase_url: 'https://whop.com/checkout/ch_test/' }),
      };
    }) as any;
    try {
      const res = await request('POST', '/api/billing/checkout', { plan: 'pro' }, ownerToken);
      expect(res.status).toBe(200);
      expect(res.body.url).toBe('https://whop.com/checkout/ch_test/');
      expect(res.body.tenantBound).toBe(true);
      expect(sentBody.account_id).toBe('biz_test');
      expect(sentBody.variant_id).toBe('plan_pro_monthly_test');
      expect(sentBody.metadata.tenant_id).toBe(ownerTenantId);
    } finally {
      global.fetch = originalFetch;
      delete process.env.WHOP_API_KEY;
      delete process.env.WHOP_ACCOUNT_ID;
    }
  });
});

describe('P0-2 widget verify whitelist', () => {
  it('never returns alert emails or webhook URLs to a widget-token holder', async () => {
    tenantRepo.update(ownerTenantId, { subscriptionStatus: 'active' } as any);
    const patch = await request('PATCH', '/api/widget/config', {
      allowedDomains: ['dashboard.example.com'],
      greeting: 'Hello there',
      notificationEmail: 'alerts@test.com',
      slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/SECRET',
      customWebhookUrl: 'https://example.com/hook-secret',
      alertEmails: 'one@test.com, two@test.com',
      businessProfile: { businessType: 'retail', email: 'owner-private@test.com', phone: '+10000000000' },
    }, ownerToken);
    expect(patch.status).toBe(200);

    const minted = await request('POST', '/api/widget/token', {}, ownerToken);
    expect(minted.status).toBe(200);
    const res = await request('POST', '/api/widget/verify', { token: minted.body.token }, undefined, { Origin: 'https://dashboard.example.com' });
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.config.greeting).toBe('Hello there');
    const serialized = JSON.stringify(res.body);
    for (const secret of [
      'alerts@test.com', 'hooks.slack.com', 'hook-secret',
      'one@test.com', 'two@test.com', 'owner-private@test.com', '+10000000000',
      'notificationEmail', 'slackWebhookUrl', 'customWebhookUrl', 'alertEmails',
      'allowedDomains',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    // Canonical type: stored 'retail' serves as the resolved vertical.
    expect(res.body.config.businessProfile.businessType).toBe('ecommerce');
    expect(res.body.config.businessProfile.business_type).toBe('ecommerce');
  });

  it('public config endpoint strips private business-profile fields too', async () => {
    const minted = await request('POST', '/api/widget/token', {}, ownerToken);
    const res = await request('GET', `/api/widget/config?token=${encodeURIComponent(minted.body.token)}`, undefined, undefined, { Origin: 'https://dashboard.example.com' });
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('owner-private@test.com');
    expect(serialized).not.toContain('alerts@test.com');
    expect(serialized).not.toContain('hooks.slack.com');
  });
});

describe('P0-4 team role in JWT and viewer restrictions', () => {
  it('issues a viewer-role JWT to a viewer member, owner to the owner', () => {
    const viewerPayload = jwt.decode(viewerToken) as any;
    expect(viewerPayload.role).toBe('viewer');
    expect(viewerPayload.tenantId).toBe(ownerTenantId);
    const ownerPayload = jwt.decode(ownerToken) as any;
    expect(ownerPayload.role).toBe('owner');
  });

  it('refresh keeps the viewer role', async () => {
    const res = await request('POST', '/api/auth/refresh', { refreshToken: viewerRefresh });
    expect(res.status).toBe(200);
    expect((jwt.decode(res.body.token) as any).role).toBe('viewer');
    viewerToken = res.body.token;
    viewerRefresh = res.body.refreshToken;
  });

  it('viewer cannot invite, transfer, manage API keys, or change widget config', async () => {
    const invite = await request('POST', '/api/team/invite', { email: 'new@test.com', role: 'viewer' }, viewerToken);
    expect(invite.status).toBe(403);

    const transfer = await request('POST', '/api/team/transfer', { userId: viewerUserId }, viewerToken);
    expect(transfer.status).toBe(403);

    const listKeys = await request('GET', '/api/api-keys', undefined, viewerToken);
    expect(listKeys.status).toBe(403);

    const createKey = await request('POST', '/api/api-keys', { label: 'viewer-key' }, viewerToken);
    expect(createKey.status).toBe(403);

    const widgetPatch = await request('PATCH', '/api/widget/config', { greeting: 'viewer edit' }, viewerToken);
    expect(widgetPatch.status).toBe(403);

    const widgetToken = await request('POST', '/api/widget/token', {}, viewerToken);
    expect(widgetToken.status).toBe(403);
  });

  it('a stale owner-stamped token for a viewer still cannot act as owner', async () => {
    const stale = generateToken({
      sub: viewerUserId, email: 'batch-a-viewer@test.com', name: 'Viewer',
      tenantId: ownerTenantId, role: 'owner',
    }, JWT_SECRET);
    const invite = await request('POST', '/api/team/invite', { email: 'stale@test.com', role: 'admin' }, stale);
    expect(invite.status).toBe(403);
    const createKey = await request('POST', '/api/api-keys', { label: 'stale-key' }, stale);
    expect(createKey.status).toBe(403);
    const widgetPatch = await request('PATCH', '/api/widget/config', { greeting: 'stale edit' }, stale);
    expect(widgetPatch.status).toBe(403);
    const transfer = await request('POST', '/api/team/transfer', { userId: viewerUserId }, stale);
    expect(transfer.status).toBe(403);
  });

  it('support_agent members also cannot invite or mint keys', async () => {
    const support = userRepo.create({ email: 'batch-a-support@test.com', password: 'password123', name: 'Support' });
    teamRepo.add(ownerTenantId, support.id, support.email, support.name, 'support_agent', 'owner');
    const login = await request('POST', '/api/auth/login', { email: 'batch-a-support@test.com', password: 'password123' });
    expect((jwt.decode(login.body.token) as any).role).toBe('support_agent');
    const invite = await request('POST', '/api/team/invite', { email: 'x@test.com', role: 'viewer' }, login.body.token);
    expect(invite.status).toBe(403);
    const createKey = await request('POST', '/api/api-keys', { label: 'support-key' }, login.body.token);
    expect(createKey.status).toBe(403);
  });

  it('owner can still invite and create API keys', async () => {
    const invite = await request('POST', '/api/team/invite', { email: 'invited@test.com', role: 'viewer' }, ownerToken);
    expect(invite.status).toBe(201);
    const createKey = await request('POST', '/api/api-keys', { label: 'owner-key' }, ownerToken);
    expect(createKey.status).toBe(201);
  });
});
