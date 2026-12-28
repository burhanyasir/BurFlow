import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

/**
 * dash1753 — owner panel numbers must not silently truncate at a
 * fixed scan cap. /usage and the filtered /tenants list scanned only
 * the newest 1,000 tenants: past that, total/nearLimit/overLimit
 * undercounted, the tenant actually closest to its chat limit could
 * be missing from the top of the list, and search/plan/status/sort
 * could not see older businesses at all — with nothing disclosing
 * the cut. /billing/unmatched reported total = page size, and the
 * overview capped tenants/subscriptions at 10,000, so totalTenants,
 * MRR and plan distribution undercounted past it.
 */

const JWT_SECRET = 'dash1753-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

function makeApp(db: any) {
  const app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    new UserRepository(db), new TenantRepository(db), new ConversationRepository(db),
    new UsageRepository(db), new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), new SubscriptionRepository(db),
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db,
  ));
  return app;
}

function request(app: express.Express, path: string, token: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      r.end();
    });
  });
}

const tenantId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const isoAt = (baseMs: number, i: number) => new Date(baseMs + i * 60_000).toISOString();

function seedTenants(db: any, ownerId: string, count: number, opts: {
  needleName?: string;
  starterOldest?: number;
} = {}) {
  const baseMs = Date.UTC(2025, 0, 1);
  const now = new Date().toISOString();
  const periodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const insTenant = db.prepare(
    `INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'free', 'active', ?, ?)`,
  );
  const insSub = db.prepare(
    `INSERT INTO subscriptions (id, tenant_id, plan, status, current_period_start, current_period_end, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`,
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const created = isoAt(baseMs, i); // i=0 oldest; lists are newest-first
      const name = i === 0 && opts.needleName ? opts.needleName : `Filler ${i}`;
      insTenant.run(tenantId(i), name, `filler-${i}`, ownerId, created, created);
      const plan = opts.starterOldest && i < opts.starterOldest ? 'starter' : 'free';
      insSub.run(`sub-${i}`, tenantId(i), plan, now, periodEnd, created, created);
    }
  });
  tx();
}

describe('dash1753 owner scan caps (1,005 tenants)', () => {
  const TEST_DB = join(__dirname, '__test_dash1753__.db');
  let db: any;
  let app: express.Express;
  let ownerToken: string;

  beforeAll(() => {
    process.env.OWNER_EMAIL = OWNER_EMAIL;
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    const userRepo = new UserRepository(db);
    const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
    const tenantOwner = userRepo.create({ email: 'shops@test.com', password: 'password123', name: 'Shops' });
    app = makeApp(db);

    // The oldest business is the one closest to its limit: 95 chats
    // this month on free (limit 100). 1,004 newer quiet businesses
    // push it past the old 1,000-row scan.
    seedTenants(db, tenantOwner.id, 1005, { needleName: 'Needle Near Limit' });
    const now = new Date().toISOString();
    const insConv = db.prepare(
      'INSERT INTO conversations (id, tenant_id, session_id, started_at, status) VALUES (?, ?, ?, ?, ?)',
    );
    const tx = db.transaction(() => {
      for (let i = 0; i < 95; i++) insConv.run(`conv-${i}`, tenantId(0), `s-${i}`, now, 'ended');
      const insBill = db.prepare(
        `INSERT INTO billing_events (id, tenant_id, paddle_event_id, event_type, status, payload, processed_at, created_at)
         VALUES (?, NULL, ?, 'membership.created', 'dead_letter:unattributed', '{}', ?, ?)`,
      );
      for (let i = 0; i < 150; i++) insBill.run(`bill-${i}`, `evt-${i}`, now, isoAt(Date.UTC(2025, 5, 1), i));
    });
    tx();

    ownerToken = jwt.sign(
      { sub: ownerUser.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 },
      JWT_SECRET, { algorithm: 'HS256' },
    );
  }, 60_000);

  afterAll(() => {
    try { db?.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    delete process.env.OWNER_EMAIL;
  }, 60_000);

  it('usage total/nearLimit cover every business, closest-to-limit first', async () => {
    const res = await request(app, '/api/owner/usage?limit=8', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1005);
    expect(res.body.nearLimit).toBe(1);
    expect(res.body.overLimit).toBe(0);
    expect(res.body.items[0].tenantId).toBe(tenantId(0));
    expect(res.body.items[0].chatsThisMonth).toBe(95);
    expect(res.body.items[0].percentUsed).toBe(95);
  }, 60_000);

  it('tenant search and plan filter see past the newest 1,000', async () => {
    const found = await request(app, '/api/owner/tenants?search=needle', ownerToken);
    expect(found.status).toBe(200);
    expect(found.body.total).toBe(1);
    expect(found.body.tenants[0].id).toBe(tenantId(0));

    const byPlan = await request(app, '/api/owner/tenants?plan=free&limit=5', ownerToken);
    expect(byPlan.body.total).toBe(1005);
    expect(byPlan.body.tenants).toHaveLength(5);

    const byUsage = await request(app, '/api/owner/tenants?sort=usage&limit=5', ownerToken);
    expect(byUsage.body.total).toBe(1005);
    expect(byUsage.body.tenants[0].id).toBe(tenantId(0));
    expect(byUsage.body.tenants[0].usageThisMonth).toBe(95);
  }, 60_000);

  it('unmatched billing total is the real count, not the page size', async () => {
    const res = await request(app, '/api/owner/billing/unmatched', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(100);
    expect(res.body.total).toBe(150);

    const wide = await request(app, '/api/owner/billing/unmatched?limit=200', ownerToken);
    expect(wide.body.items).toHaveLength(150);
    expect(wide.body.total).toBe(150);
  }, 60_000);
});

describe('dash1753 owner overview past 10,000 tenants', () => {
  const TEST_DB = join(__dirname, '__test_dash1753_overview__.db');
  let db: any;
  let app: express.Express;
  let ownerToken: string;

  beforeAll(() => {
    process.env.OWNER_EMAIL = OWNER_EMAIL;
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    const userRepo = new UserRepository(db);
    const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
    const tenantOwner = userRepo.create({ email: 'shops@test.com', password: 'password123', name: 'Shops' });
    app = makeApp(db);
    // 10,001 businesses; the 5 paying starter subscriptions are the
    // oldest rows, past both old 10,000-row scans.
    seedTenants(db, tenantOwner.id, 10001, { starterOldest: 5 });
    ownerToken = jwt.sign(
      { sub: ownerUser.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 },
      JWT_SECRET, { algorithm: 'HS256' },
    );
  }, 60_000);

  afterAll(() => {
    try { db?.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    delete process.env.OWNER_EMAIL;
  }, 60_000);

  it('overview totals, MRR and plan distribution cover every row', async () => {
    const res = await request(app, '/api/owner/overview', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.totalTenants).toBe(10001);
    expect(res.body.activeSubscriptions).toBe(10001);
    expect(res.body.planDistribution).toEqual({ starter: 5, free: 9996 });
    expect(res.body.mrr).toBe(5 * 29);
    expect(res.body.knowledge.tenantsWithoutKnowledge).toBe(10001);
  }, 60_000);
});
