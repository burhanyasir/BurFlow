// dash1753 dashboard hunt: signup "Brand colour found" counted a
// different population than its denominator. GET /owner/signups/stats
// counted EVERY widget_configs row with a detected colour (owner-
// created businesses, demo tenants, BurFlow's own tenant, second
// businesses) and divided by signup_events, so the SignupDashboard
// tile could read "4 · 133% of all signups" — a percentage of signups
// that never signed up. The numerator must be signups whose own
// business has a detected colour, counted once per signup.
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

const TEST_DB = join(__dirname, '__test_dash1753_signup_stats__.db');
const JWT_SECRET = 'dash1753-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;

function request(path: string, token: string) {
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

function seedConfig(tenantId: string, colour: string | null) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO widget_configs (id, tenant_id, company_name, detected_primary_color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`cfg-${tenantId}`, tenantId, 'Biz', colour, now, now);
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const signupRepo = new SignupEventRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), new SubscriptionRepository(db),
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, signupRepo, db,
  ));

  // Signup A: business with a detected colour, plus a SECOND business
  // also with a colour — still one signup.
  const a = userRepo.create({ email: 'a@test.com', password: 'password123', name: 'A' });
  signupRepo.create({ userId: a.id, email: a.email, name: 'A' });
  seedConfig(tenantRepo.create({ name: 'A Shop', ownerId: a.id }).id, '#123456');
  seedConfig(tenantRepo.create({ name: 'A Second', ownerId: a.id }).id, '#654321');

  // Signup B: business scanned, no colour detected (empty string from
  // a legacy writer must not count as found either).
  const b = userRepo.create({ email: 'b@test.com', password: 'password123', name: 'B' });
  signupRepo.create({ userId: b.id, email: b.email, name: 'B' });
  seedConfig(tenantRepo.create({ name: 'B Shop', ownerId: b.id }).id, '');

  // Legacy signup C: no user_id stored, linked by email only — the
  // same link GET /signups already uses for "where they are".
  const c = userRepo.create({ email: 'c@test.com', password: 'password123', name: 'C' });
  signupRepo.create({ email: c.email, name: 'C' });
  seedConfig(tenantRepo.create({ name: 'C Shop', ownerId: c.id }).id, '#abcdef');

  // Not a signup at all: owner-created / demo business with a colour.
  const demo = userRepo.create({ email: 'demo@test.com', password: 'password123', name: 'Demo' });
  seedConfig(tenantRepo.create({ name: 'Demo Shop', ownerId: demo.id }).id, '#fedcba');

  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('dash1753 signup stats brand-colour population', () => {
  it('counts only signups whose own business has a detected colour, once each', async () => {
    const res = await request('/api/owner/signups/stats', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    // A and C, not A's second business and not the demo business.
    expect(res.body.scannedWebsites).toBe(2);
  });

  it('conversion rate is a real share of signups, never above 100%', async () => {
    const res = await request('/api/owner/signups/stats', ownerToken);
    expect(res.body.conversionRate).toBe(67);
    expect(res.body.conversionRate).toBeLessThanOrEqual(100);
  });
});
