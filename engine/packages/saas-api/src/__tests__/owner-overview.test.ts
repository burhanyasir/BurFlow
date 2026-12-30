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

const TEST_DB = join(__dirname, '__test_owner_overview__.db');
const JWT_SECRET = 'test-secret-at-least-32-characters-long!!';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;
let customerToken: string;

function request(method: string, path: string, token?: string) {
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
  const leadRepo = new LeadRepository(db);
  const subRepo = new SubscriptionRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), leadRepo, new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db,
  ));

  const user = userRepo.create({ email: 'shop@test.com', password: 'password123', name: 'Shop Owner' });
  const tenant = tenantRepo.create({ name: 'Real Shop', ownerId: user.id });
  // No subscription row: overview must still count this tenant.
  conversationRepo.create(tenant.id, 'session-1');
  leadRepo.create({
    tenantId: tenant.id, sessionId: 'session-1', email: 'buyer@test.com',
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'form',
  });
  const user2 = userRepo.create({ email: 'paid@test.com', password: 'password123', name: 'Paid Owner' });
  const paid = tenantRepo.create({ name: 'Paid Shop', ownerId: user2.id });
  subRepo.init(paid.id, 'pro');
  subRepo.update(paid.id, { plan: 'pro', status: 'active' });
  tenantRepo.update(paid.id, { plan: 'pro', subscriptionStatus: 'active' });

  // Real owner login tokens carry the owner user's id + token version;
  // ownerOnly revocation-checks both, so mint the same shape here.
  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign({ sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 }, JWT_SECRET, { algorithm: 'HS256' });
  customerToken = jwt.sign({ sub: user.id, email: 'shop@test.com', role: 'owner', tenantId: tenant.id }, JWT_SECRET, { algorithm: 'HS256' });
});

afterAll(() => {
  try { db?.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('owner overview', () => {
  it('counts tenants without subscriptions and real activity', async () => {
    const res = await request('GET', '/api/owner/overview', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.totalTenants).toBe(2);
    expect(res.body.mrr).toBe(49);
    expect(res.body.activeSubscriptions).toBe(1);
    expect(res.body.totalConversations).toBe(1);
    expect(res.body.totalLeads).toBe(1);
    expect(res.body.recentLeads[0].email).toBe('buyer@test.com');
    expect(res.body.recentLeads[0].tenantName).toBe('Real Shop');
    expect(res.body.knowledge.tenantsWithoutKnowledge).toBe(2);
    expect(res.body.whop.checkoutTotal).toBe(6);
    expect(res.body.system.database).toBe('connected');
    expect(res.body.ops.period).toMatch(/^\d{4}-\d{2}$/);
    expect(res.body.ops.usage.messages).toBe(0);
    expect(res.body.ops.knowledgeGaps).toBe(0);
    expect(Array.isArray(res.body.ops.topQuestions)).toBe(true);
    expect(Array.isArray(res.body.ops.auditRecent)).toBe(true);
  });

  it('tenant list filters by plan and carries leads/usage', async () => {
    const res = await request('GET', '/api/owner/tenants?plan=pro', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.tenants[0].name).toBe('Paid Shop');
    expect(res.body.tenants[0]).toHaveProperty('leadsCount');
    expect(res.body.tenants[0]).toHaveProperty('usageThisMonth');
  });

  it('customer token cannot read overview', async () => {
    const res = await request('GET', '/api/owner/overview', customerToken);
    expect(res.status).toBe(403);
  });
});
