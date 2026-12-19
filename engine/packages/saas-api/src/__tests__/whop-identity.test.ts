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
  KbDocumentRepository, KnowledgeBaseRepository, ApiKeyRepository,
  AnalyticsRepository, MessageRepository, LeadRepository,
  HandoffRequestRepository, TeamMemberRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createBillingRoutes } from '../routes/billing';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { createWhopWebhookRoutes, parseWhopEvent } from '../routes/whop-webhooks';

// Whop tenant identity: both payload shapes, metadata variants, ambiguous /
// unknown attribution dead-letters, idempotency, downgrade, and the owner
// reconciliation list + resolve path.

const TEST_DB = join(__dirname, '__test_whop_identity__.db');
const JWT_SECRET = 'test-jwt-secret-whop-identity';
const WHOP_SECRET = 'ws_test_whop_identity';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let userRepo: UserRepository;
let subRepo: SubscriptionRepository;
let ownerToken = '';
let tenantA = '';
let tenantB = '';
let ambiguousTenant1 = '';
let userAId = '';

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
        res.on('end', () => { server.close(); let body: any = null; try { body = data ? JSON.parse(data) : null; } catch { body = { raw: data.slice(0, 200) }; } resolve({ status: res.statusCode, body }); });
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
    'webhook-id': eventId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`,
  });
}

function deadLetters(): any[] {
  return db.prepare("SELECT * FROM billing_events WHERE status LIKE 'dead_letter:%' ORDER BY created_at ASC, rowid ASC").all();
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.WHOP_PLAN_PRO_MONTHLY = 'plan_pro_identity_test';
  process.env.WHOP_VARIANT_STARTER_MONTHLY = 'plan_starter_identity_test';
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);
  const eventRepo = new BillingEventRepository(db);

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
  const auth = authMiddleware(JWT_SECRET);
  a.use('/api/billing', auth, requireTenant(tenantRepo), createBillingRoutes(
    subRepo, tenantRepo, new InvoiceRepository(db), new PaymentRepository(db),
    eventRepo, new ConversationRepository(db), new UsageRepository(db), new KbDocumentRepository(db),
  ));
  a.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db,
  ));
  app = a;

  const userA = userRepo.create({ email: 'a@test.com', password: 'password123', name: 'A' });
  userAId = userA.id;
  tenantA = tenantRepo.create({ name: 'Shop A', ownerId: userA.id }).id;
  subRepo.init(tenantA, 'free');
  const userB = userRepo.create({ email: 'b@test.com', password: 'password123', name: 'B' });
  tenantB = tenantRepo.create({ name: 'Shop B', ownerId: userB.id }).id;
  subRepo.init(tenantB, 'free');
  // One user owning two workspaces: email-only attribution is ambiguous.
  const multi = userRepo.create({ email: 'multi@test.com', password: 'password123', name: 'Multi' });
  ambiguousTenant1 = tenantRepo.create({ name: 'Multi One', ownerId: multi.id }).id;
  subRepo.init(ambiguousTenant1, 'free');
  const t2 = tenantRepo.create({ name: 'Multi Two', ownerId: multi.id }).id;
  subRepo.init(t2, 'free');

  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
  delete process.env.WHOP_PLAN_PRO_MONTHLY;
  delete process.env.WHOP_VARIANT_STARTER_MONTHLY;
  delete process.env.WHOP_API_KEY;
  delete process.env.WHOP_ACCOUNT_ID;
});

describe('fixture payload parsing (both shapes)', () => {
  it('flat shape: variant_id / customer_email / metadata.tenantId', () => {
    const parsed = parseWhopEvent({
      type: 'payment.succeeded',
      data: {
        id: 'pay_f1', variant_id: 'plan_pro_identity_test', customer_email: 'X@Test.com',
        membership_id: 'mem_f1', member_id: 'member_f1', metadata: { tenantId: 'tenant-9' },
      },
    });
    expect(parsed).toMatchObject({
      variantId: 'plan_pro_identity_test', customerEmail: 'x@test.com',
      membershipId: 'mem_f1', customerId: 'member_f1', metadataTenantId: 'tenant-9',
    });
  });

  it('nested shape: plan.id / user.email / membership.metadata.workspace_id', () => {
    const parsed = parseWhopEvent({
      type: 'membership.activated',
      data: {
        id: 'mem_n1', plan: { id: 'plan_starter_identity_test' },
        user: { id: 'user_n1', email: 'Nested@Test.com' },
        membership: { id: 'mem_n1', metadata: { workspace_id: 'tenant-7' } },
      },
    });
    expect(parsed.variantId).toBe('plan_starter_identity_test');
    expect(parsed.customerEmail).toBe('nested@test.com');
    expect(parsed.membershipId).toBe('mem_n1');
    expect(parsed.metadataTenantId).toBe('tenant-7');
  });

  it('checkout_configuration metadata carries the tenant id', () => {
    const parsed = parseWhopEvent({
      type: 'payment.succeeded',
      data: {
        id: 'pay_c1', variant_id: 'plan_pro_identity_test', customer_email: 'other@test.com',
        checkout_configuration: { metadata: { tenant_id: 'tenant-5' } },
      },
    });
    expect(parsed.metadataTenantId).toBe('tenant-5');
  });
});

describe('webhook attribution', () => {
  it('nested-shape activation by buyer email', async () => {
    const res = await whopRequest({
      type: 'membership.activated',
      data: { id: 'mem_a1', plan: { id: 'plan_starter_identity_test' }, user: { id: 'user_a1', email: 'a@test.com' } },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantA)!.plan).toBe('starter');
    expect(subRepo.findByTenant(tenantA)!.paddleSubscriptionId).toBe('mem_a1');
  });

  it('metadata tenantId wins over a different payment email', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_b1', variant_id: 'plan_pro_identity_test', total: 49, currency: 'usd',
        customer_email: 'paid-with-other@test.com', membership_id: 'mem_b1',
        member_id: 'member_b1', metadata: { tenantId: tenantB },
      },
    });
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenantB)!.plan).toBe('pro');
  });

  it('duplicate webhook-id is idempotent', async () => {
    const body = {
      type: 'payment.succeeded',
      data: {
        id: 'pay_b1', variant_id: 'plan_pro_identity_test',
        customer_email: 'paid-with-other@test.com', membership_id: 'mem_b1',
        metadata: { tenantId: tenantB },
      },
    };
    const first = await whopRequest(body, 'msg_dup_identity');
    const second = await whopRequest(body, 'msg_dup_identity');
    expect(first.body.received).toBe(true);
    expect(second.body.duplicate).toBe(true);
    expect(subRepo.findByTenant(tenantB)!.plan).toBe('pro');
  });

  it('unknown metadata tenant dead-letters instead of falling through to email', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_bad_meta', variant_id: 'plan_pro_identity_test',
        customer_email: 'a@test.com', membership_id: 'mem_bad_meta',
        metadata: { tenant_id: 'tenant-does-not-exist' },
      },
    });
    expect(res.body.deadLetter).toBe(true);
    expect(res.body.ignored).toBe('metadata-tenant-unknown');
    expect(subRepo.findByTenant(tenantA)!.plan).toBe('starter');
    expect(deadLetters().at(-1).status).toBe('dead_letter:metadata-tenant-unknown');
  });

  it('ambiguous email (two owned workspaces) dead-letters, activates neither', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_amb', variant_id: 'plan_pro_identity_test', total: 49,
        customer_email: 'multi@test.com', membership_id: 'mem_amb',
      },
    }, 'msg_amb_identity');
    expect(res.body.deadLetter).toBe(true);
    expect(res.body.ignored).toBe('tenant-ambiguous');
    expect(subRepo.findByTenant(ambiguousTenant1)!.plan).toBe('free');
  });

  it('unmatched payment dead-letters with tenant-unresolved', async () => {
    const res = await whopRequest({
      type: 'payment.succeeded',
      data: {
        id: 'pay_orphan2', variant_id: 'plan_pro_identity_test', total: 49,
        customer_email: 'ghost@test.com', membership_id: 'mem_orphan2',
      },
    }, 'msg_orphan_identity');
    expect(res.body.ignored).toBe('tenant-unresolved');
  });

  it('bound membership deactivation downgrades; stale one does not', async () => {
    const stale = await whopRequest({
      type: 'membership.deactivated',
      data: { membership_id: 'mem_old', customer_email: 'b@test.com' },
    });
    expect(stale.body.ignored).toBe('stale-membership');
    expect(subRepo.findByTenant(tenantB)!.plan).toBe('pro');

    const bound = await whopRequest({
      type: 'membership.went_invalid',
      data: { membership_id: 'mem_b1', customer_email: 'paid-with-other@test.com' },
    });
    expect(bound.status).toBe(200);
    expect(subRepo.findByTenant(tenantB)!.plan).toBe('free');
    expect(subRepo.findByTenant(tenantB)!.status).toBe('cancelled');
  });
});

describe('owner reconciliation', () => {
  it('lists unmatched payments owner-only, with parsed summary', async () => {
    const anon = await request('GET', '/api/owner/billing/unmatched');
    expect(anon.status).toBe(401);

    const res = await request('GET', '/api/owner/billing/unmatched', undefined, ownerToken);
    expect(res.status).toBe(200);
    const reasons = res.body.items.map((i: any) => i.reason);
    expect(reasons).toContain('tenant-ambiguous');
    expect(reasons).toContain('tenant-unresolved');
    expect(reasons).toContain('metadata-tenant-unknown');
    const orphan = res.body.items.find((i: any) => i.eventId === 'msg_orphan_identity');
    expect(orphan.customerEmail).toBe('ghost@test.com');
    expect(orphan.planId).toBe('pro');
    expect(orphan.amount).toBe(49);
  });

  it('resolving an ambiguous payment activates the named workspace and clears it', async () => {
    const res = await request(
      'POST', '/api/owner/billing/unmatched/msg_amb_identity/resolve',
      { tenantId: ambiguousTenant1 }, ownerToken,
    );
    expect(res.status).toBe(200);
    expect(res.body.resolved).toBe(true);
    expect(res.body.plan).toBe('pro');
    expect(subRepo.findByTenant(ambiguousTenant1)!.plan).toBe('pro');
    expect(subRepo.findByTenant(ambiguousTenant1)!.paddleSubscriptionId).toBe('mem_amb');

    const list = await request('GET', '/api/owner/billing/unmatched', undefined, ownerToken);
    expect(list.body.items.some((i: any) => i.eventId === 'msg_amb_identity')).toBe(false);

    const again = await request(
      'POST', '/api/owner/billing/unmatched/msg_amb_identity/resolve',
      { tenantId: ambiguousTenant1 }, ownerToken,
    );
    expect(again.status).toBe(404);
  });

  it('resolve rejects an unknown tenant', async () => {
    const res = await request(
      'POST', '/api/owner/billing/unmatched/msg_orphan_identity/resolve',
      { tenantId: 'no-such-tenant' }, ownerToken,
    );
    expect(res.status).toBe(404);
  });
});

describe('change-plan switches the existing membership (no double charge)', () => {
  it('calls Whop change_variant on the bound membership instead of a fresh checkout', async () => {
    process.env.WHOP_API_KEY = 'sk_test_change';
    process.env.WHOP_ACCOUNT_ID = 'biz_test';
    const originalFetch = global.fetch;
    let sentUrl = '';
    let sentBody: any = null;
    global.fetch = (async (url: any, init: any) => {
      sentUrl = String(url);
      sentBody = JSON.parse(init.body);
      return { ok: true, json: async () => ({ id: 'mem_a1', variant_id: 'plan_pro_identity_test' }) };
    }) as any;
    try {
      const token = jwt.sign(
        { sub: userAId, email: 'a@test.com', role: 'owner', tenantId: tenantA },
        JWT_SECRET, { algorithm: 'HS256' },
      );
      const res = await request('POST', '/api/billing/change-plan', { plan: 'pro' }, token);
      expect(res.status).toBe(200);
      expect(res.body.changed).toBe(true);
      expect(res.body.plan).toBe('pro');
      expect(sentUrl).toContain('/memberships/mem_a1/change_variant');
      expect(sentBody.variant_id).toBe('plan_pro_identity_test');
      expect(sentBody.proration_behavior).toBe('none');
      expect(subRepo.findByTenant(tenantA)!.paddleSubscriptionId).toBe('mem_a1');
      expect(subRepo.findByTenant(tenantA)!.plan).toBe('pro');
    } finally {
      global.fetch = originalFetch;
      delete process.env.WHOP_API_KEY;
      delete process.env.WHOP_ACCOUNT_ID;
    }
  });
});
