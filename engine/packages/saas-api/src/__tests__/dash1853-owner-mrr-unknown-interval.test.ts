import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

/**
 * dash1853 — dash1753-dec29 residual: the owner panel sub-copy claims
 * "annual plans at yearly price ÷ 12" unqualified, but an active paid
 * row whose billing interval is not recorded (variant id absent —
 * manual override — or not in env — rotated/unset Whop plan env) is
 * priced at the MONTHLY list price. An annual subscriber in that
 * state overstates the headline with no disclosure anywhere. The
 * interval cannot be invented (period span is not evidence either:
 * webhook renewals keep the original currentPeriodStart, so a loyal
 * monthly row's span grows past a year), so the overview must name
 * how many active paid plans were counted at monthly list price
 * without a recorded interval, and the panel must say so.
 */

const JWT_SECRET = 'dash1853-test-secret';
const OWNER_EMAIL = 'platform-owner@dash1853.test';
const ENV_KEYS = [
  'OWNER_EMAIL',
  'WHOP_PLAN_ADVANCED_YEARLY',
  'WHOP_PLAN_ADVANCED_MONTHLY',
  'WHOP_PLAN_STARTER_MONTHLY',
  'WHOP_VARIANT_PRO_YEARLY',
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.WHOP_PLAN_ADVANCED_YEARLY = 'plan_adv_year';
  process.env.WHOP_PLAN_ADVANCED_MONTHLY = 'plan_adv_month';
  process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_month';
  process.env.WHOP_VARIANT_PRO_YEARLY = 'plan_pro_year';
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

interface SeedSub {
  plan: string;
  status: string;
  paddlePriceId?: string;
}

function overviewWith(subs: SeedSub[]): Promise<{ status: number; body: any }> {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db,
  ));
  subs.forEach((seed, i) => {
    const user = userRepo.create({
      email: `tenant${i}@dash1853.test`, password: 'password123', name: `Tenant ${i}`,
    });
    const tenant = tenantRepo.create({ name: `Shop ${i}`, ownerId: user.id });
    subRepo.init(tenant.id, seed.plan as any);
    subRepo.update(tenant.id, {
      plan: seed.plan as any,
      status: seed.status as any,
      ...(seed.paddlePriceId ? { paddlePriceId: seed.paddlePriceId } : {}),
    });
    tenantRepo.update(tenant.id, {
      plan: seed.plan as any, subscriptionStatus: seed.status as any,
    });
  });
  const ownerUser = userRepo.create({
    email: OWNER_EMAIL, password: 'password123', name: 'Owner',
  });
  const token = jwt.sign(
    {
      sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner',
      role: 'owner', panel: 'owner', tv: ownerUser.tokenVersion ?? 0,
    },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  return new Promise((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/owner/overview', method: 'GET',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            try { db.close(); } catch { /* already closed */ }
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.end();
    });
  });
}

describe('owner monthly plan value names unrecorded-interval rows (dash1853)', () => {
  it('counts active paid rows with no variant or an unknown variant', async () => {
    const res = await overviewWith([
      // Manual override: no variant recorded.
      { plan: 'advanced', status: 'active' },
      // Variant id not in env (rotated/unset): interval unrecorded.
      { plan: 'pro', status: 'active', paddlePriceId: 'plan_pro_rotated' },
      // Known annual + known monthly: interval recorded, not counted.
      { plan: 'advanced', status: 'active', paddlePriceId: 'plan_adv_year' },
      { plan: 'starter', status: 'active', paddlePriceId: 'plan_starter_month' },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.mrrUnknownIntervalCount).toBe(2);
    // Pricing itself unchanged: unknown rows at monthly list.
    expect(res.body.mrr).toBe(256.17); // 99 + 49 + 950/12 + 29
  });

  it('guard: known intervals, free and non-active rows count zero', async () => {
    const res = await overviewWith([
      { plan: 'advanced', status: 'active', paddlePriceId: 'plan_adv_month' },
      { plan: 'pro', status: 'active', paddlePriceId: 'plan_pro_year' },
      { plan: 'free', status: 'active' },
      { plan: 'advanced', status: 'trialing' },
      { plan: 'pro', status: 'cancelled' },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.mrrUnknownIntervalCount).toBe(0);
    expect(res.body.mrr).toBe(138.17); // 99 + 470/12
  });

  it('panel sub-copy discloses the count instead of claiming yearly/12 for all', () => {
    const panel = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/OwnerAdminPanel.tsx'),
      'utf8',
    );
    expect(panel).toContain('mrrUnknownIntervalCount');
    expect(panel).toContain('no recorded billing interval');
  });
});
