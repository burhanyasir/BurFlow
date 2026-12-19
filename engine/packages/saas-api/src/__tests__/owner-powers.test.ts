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

const TEST_DB = join(__dirname, '__test_owner_powers__.db');
const JWT_SECRET = 'owner-powers-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;
let customerToken: string;
let wrongEmailToken: string;
let revokedToken: string;
let shopTenantId: string;
let quietTenantId: string;

function request(method: string, path: string, token?: string, body?: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const signupRepo = new SignupEventRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, signupRepo, db,
  ));

  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  const shopUser = userRepo.create({ email: 'shop@test.com', password: 'password123', name: 'Shop Owner' });
  const shop = tenantRepo.create({ name: 'Busy Shop', ownerId: shopUser.id });
  shopTenantId = shop.id;
  subRepo.init(shop.id, 'free');
  const quietUser = userRepo.create({ email: 'quiet@test.com', password: 'password123', name: 'Quiet Owner' });
  const quiet = tenantRepo.create({ name: 'Quiet Shop', ownerId: quietUser.id });
  quietTenantId = quiet.id;
  subRepo.init(quiet.id, 'starter');
  subRepo.update(quiet.id, { plan: 'starter', status: 'active' });

  // 90 chats this month on the free plan (limit 100) = 90% used.
  for (let i = 0; i < 90; i++) conversationRepo.create(shop.id, `session-${i}`);
  conversationRepo.create(quiet.id, 'quiet-1');

  // Visitor activity for the busy shop only.
  const now = new Date().toISOString();
  const insertEvent = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  insertEvent.run('ev1', shop.id, 'visitor_page_view', JSON.stringify({ sessionHash: 's1', path: '/products/vest', pageType: 'product', source: 'google' }), now);
  insertEvent.run('ev2', shop.id, 'visitor_add_to_cart', JSON.stringify({ sessionHash: 's1', path: '/products/vest', pageType: 'product' }), now);

  signupRepo.create({ userId: shopUser.id, email: 'shop@test.com', name: 'Shop Owner', companyName: 'Busy Shop' });
  signupRepo.create({ email: 'gone@test.com', name: 'Gone Person' });

  const sign = (claims: any) => jwt.sign(claims, JWT_SECRET, { algorithm: 'HS256' });
  ownerToken = sign({ sub: ownerUser.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 });
  customerToken = sign({ sub: shopUser.id, email: 'shop@test.com', role: 'owner', tenantId: shop.id });
  wrongEmailToken = sign({ sub: shopUser.id, email: 'shop@test.com', role: 'owner', panel: 'owner', tv: shopUser.tokenVersion ?? 0 });
  revokedToken = sign({ sub: ownerUser.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: (ownerUser.tokenVersion ?? 0) + 99 });
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('owner powers', () => {
  it('platform health counts real chats in the last 24h', async () => {
    const res = await request('GET', '/api/owner/platform-health', ownerToken);
    expect(res.status).toBe(200);
    // Regression: this queried conversations.created_at (no such
    // column) and always came back null.
    expect(res.body.chats24h).toBe(91);
    expect(res.body.visitorEvents24h).toBe(2);
    expect(res.body.signups24h).toBe(2);
    expect(res.body.businesses).toBe(2);
    expect(res.body.unmatchedBilling).toBe(0);
  });

  it('usage lists closest-to-limit first with real percent', async () => {
    const res = await request('GET', '/api/owner/usage', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.nearLimit).toBe(1);
    expect(res.body.items[0].name).toBe('Busy Shop');
    expect(res.body.items[0].chatsThisMonth).toBe(90);
    expect(res.body.items[0].chatLimit).toBe(100);
    expect(res.body.items[0].percentUsed).toBe(90);
  });

  it('plan override from usage changes the limit straight away', async () => {
    const res = await request('POST', `/api/owner/tenants/${shopTenantId}/plan`, ownerToken, { plan: 'starter' });
    expect(res.status).toBe(200);
    const usage = await request('GET', '/api/owner/usage', ownerToken);
    const busy = usage.body.items.find((i: any) => i.tenantId === shopTenantId);
    expect(busy.plan).toBe('starter');
    expect(busy.chatLimit).toBe(3000);
    expect(busy.percentUsed).toBe(3);
  });

  it('owner sees any business visitors, isolated per tenant', async () => {
    const res = await request('GET', `/api/owner/tenants/${shopTenantId}/visitors?days=30`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.totalSessions).toBe(1);
    expect(res.body.topPaths[0].path).toBe('/products/vest');
    const quiet = await request('GET', `/api/owner/tenants/${quietTenantId}/visitors?days=30`, ownerToken);
    expect(quiet.body.totalSessions).toBe(0);
    const missing = await request('GET', '/api/owner/tenants/123e4567-e89b-12d3-a456-426614174000/visitors', ownerToken);
    expect(missing.status).toBe(404);
  });

  it('signups link to the business they became, unknown stays null', async () => {
    const res = await request('GET', '/api/owner/signups', ownerToken);
    expect(res.status).toBe(200);
    const shop = res.body.items.find((i: any) => i.email === 'shop@test.com');
    expect(shop.tenantId).toBe(shopTenantId);
    expect(shop.tenantName).toBe('Busy Shop');
    expect(shop.currentPlan).toBe('starter');
    const gone = res.body.items.find((i: any) => i.email === 'gone@test.com');
    expect(gone.tenantId).toBeNull();
    expect(gone.currentPlan).toBeNull();
  });

  it('auth gates: anon, customer, wrong email and revoked all refused', async () => {
    for (const path of ['/api/owner/platform-health', '/api/owner/usage', '/api/owner/signups', '/api/owner/billing/unmatched']) {
      expect((await request('GET', path)).status).toBe(401);
      expect((await request('GET', path, customerToken)).status).toBe(403);
      expect((await request('GET', path, wrongEmailToken)).status).toBe(403);
      expect((await request('GET', path, revokedToken)).status).toBe(401);
    }
    const write = await request('POST', `/api/owner/tenants/${shopTenantId}/plan`, customerToken, { plan: 'advanced' });
    expect(write.status).toBe(403);
  });
});
