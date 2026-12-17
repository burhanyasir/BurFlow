import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAdminRoutes } from '../routes/admin';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';

// Regression coverage for the cross-tenant admin hole: a fresh customer owns
// their own tenant, so tenant-owner checks alone let them list every tenant
// (with owner emails) and activate any paid plan for free. Those endpoints
// must require the platform-owner panel identity. Also covers subscription
// request approve/reject with the 32-char hex IDs the request route mints
// (dashed-UUID validation used to 400 every real ID).

const TEST_DB = join(__dirname, '__test_admin_owner_gate__.db');
const JWT_SECRET = 'test-admin-owner-gate-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let customerToken: string;
let customerTenantId: string;
let ownerToken: string;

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

beforeAll(async () => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  // subscription_requests ships via engine/migrations/003_*.sql, not
  // createDatabase — mirror that schema here.
  db.prepare(`CREATE TABLE IF NOT EXISTS subscription_requests (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_email TEXT NOT NULL,
    user_name TEXT, requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'monthly',
    status TEXT DEFAULT 'pending', owner_notes TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();

  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const analyticsRepo = new AnalyticsRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const leadRepo = new LeadRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/admin', auth, tenantGuard, createAdminRoutes(
    userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo,
    apiKeyRepo, analyticsRepo, subRepo, messageRepo, leadRepo, handoffReqRepo,
  ));
  app.use('/api/billing/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));
  app.use('/api/owner/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));

  // A brand-new customer: owns their tenant, nothing more.
  const signup = await request('POST', '/api/auth/signup', {
    email: 'fresh-customer@test.com', password: 'password123',
    name: 'Fresh Customer', companyName: 'Fresh Co',
  });
  expect(signup.status).toBeLessThan(300);
  customerToken = signup.body.token;
  customerTenantId = signup.body.tenant.id;

  // Owner-panel tokens are minted for a real user row and revocation
  // (token_version) is checked against it — mirror that here.
  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('cross-tenant admin endpoints require platform owner', () => {
  it('fresh customer token gets 403 on GET /api/admin/tenants', async () => {
    const res = await request('GET', '/api/admin/tenants', undefined, customerToken);
    expect(res.status).toBe(403);
    expect(res.body.tenants).toBeUndefined();
  });

  it('fresh customer token gets 403 on POST /api/admin/billing/activate (own tenant)', async () => {
    const res = await request('POST', '/api/admin/billing/activate', { plan: 'advanced' }, customerToken);
    expect(res.status).toBe(403);
  });

  it('fresh customer token gets 403 activating another tenant', async () => {
    const res = await request('POST', '/api/admin/billing/activate', { plan: 'advanced', tenantId: customerTenantId }, customerToken);
    expect(res.status).toBe(403);
  });

  it('tenant-owner role claim without owner panel still gets 403', async () => {
    const forged = jwt.sign(
      { sub: 'x', email: OWNER_EMAIL, name: 'X', tenantId: customerTenantId, role: 'owner' },
      JWT_SECRET, { algorithm: 'HS256' },
    );
    // sub does not own the tenant, so tenantGuard may 403 first — either way
    // the tenant list must not be served.
    const res = await request('GET', '/api/admin/tenants', undefined, forged);
    expect(res.status).toBe(403);
  });
});

describe('subscription request approve/reject with minted IDs', () => {
  it('owner can approve a request whose id is 32-char hex', async () => {
    const submit = await request('POST', '/api/billing/requests/request', { plan: 'pro', billingPeriod: 'monthly' }, customerToken);
    expect(submit.status).toBe(200);
    const row = db.prepare('SELECT id FROM subscription_requests WHERE tenant_id = ?').get(customerTenantId) as any;
    expect(row.id).toMatch(/^[0-9a-f]{32}$/);

    const approve = await request('POST', `/api/owner/requests/${row.id}/approve`, {}, ownerToken);
    expect(approve.status).toBe(200);
    expect(approve.body.plan).toBe('pro');
    const after = db.prepare('SELECT status FROM subscription_requests WHERE id = ?').get(row.id) as any;
    expect(after.status).toBe('approved');
  });

  it('customer token cannot approve requests', async () => {
    const submit = await request('POST', '/api/billing/requests/request', { plan: 'starter', billingPeriod: 'monthly' }, customerToken);
    expect(submit.status).toBe(200);
    const row = db.prepare("SELECT id FROM subscription_requests WHERE tenant_id = ? AND status = 'pending'").get(customerTenantId) as any;
    const approve = await request('POST', `/api/owner/requests/${row.id}/approve`, {}, customerToken);
    expect(approve.status).toBe(403);

    const reject = await request('POST', `/api/owner/requests/${row.id}/reject`, { reason: 'no' }, ownerToken);
    expect(reject.status).toBe(200);
    const after = db.prepare('SELECT status FROM subscription_requests WHERE id = ?').get(row.id) as any;
    expect(after.status).toBe('rejected');
  });

  it('garbage request id still 400s for owner', async () => {
    const res = await request('POST', '/api/owner/requests/not-a-real-id/approve', {}, ownerToken);
    expect(res.status).toBe(400);
  });
});

describe('legacy tenants.plan CHECK relaxation', () => {
  it('rebuilds an old tenants table preserving rows and extra columns', () => {
    const legacyPath = join(__dirname, '__test_legacy_tenants__.db');
    if (existsSync(legacyPath)) rmSync(legacyPath);
    const Database = require('better-sqlite3');
    const legacy = new Database(legacyPath);
    legacy.exec(`
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
        owner_id TEXT NOT NULL,
        plan TEXT DEFAULT 'free' CHECK (plan IN ('free','starter','professional','enterprise')),
        subscription_status TEXT DEFAULT 'trialing',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        paddle_customer_id TEXT
      );
      INSERT INTO tenants (id, name, slug, owner_id, plan, created_at, updated_at, paddle_customer_id)
      VALUES ('t1', 'Legacy Co', 'legacy-co', 'u1', 'starter', '2026-01-01', '2026-01-01', 'cus_1');
    `);
    legacy.close();

    const migrated = createDatabase(legacyPath);
    try {
      migrated.prepare(`UPDATE tenants SET plan = 'advanced' WHERE id = 't1'`).run();
      const row = migrated.prepare(`SELECT plan, paddle_customer_id FROM tenants WHERE id = 't1'`).get() as any;
      expect(row.plan).toBe('advanced');
      expect(row.paddle_customer_id).toBe('cus_1');
    } finally {
      migrated.close();
      if (existsSync(legacyPath)) rmSync(legacyPath);
    }
  });
});
