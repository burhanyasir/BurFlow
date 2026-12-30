import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
 * dash1753-dec29 — owner "Monthly plan value (estimate)" priced every
 * active plan at its MONTHLY list price, annual subscribers included.
 * An annual Advanced plan ($950/year, ~$79.17/month) beside a monthly
 * Starter ($29) rendered $128/month although the plans' monthly value
 * is $108.17 — the dash1653 unit class on the money headline: the
 * yearly price was never divided by its 12 months. The bound Whop
 * variant id recorded on the subscription (paddlePriceId, written by
 * the webhook) already identifies the interval, the same signal
 * billing's currentInterval reads.
 */

const JWT_SECRET = 'dash1753-test-secret';
const OWNER_EMAIL = 'platform-owner@dash1753.test';
const ENV_KEYS = [
  'OWNER_EMAIL',
  'WHOP_PLAN_ADVANCED_YEARLY',
  'WHOP_PLAN_STARTER_MONTHLY',
  'WHOP_VARIANT_PRO_YEARLY',
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.WHOP_PLAN_ADVANCED_YEARLY = 'plan_adv_year';
  process.env.WHOP_PLAN_STARTER_MONTHLY = 'plan_starter_month';
  // Alias spelling: current Whop payloads call the price a variant.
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
      email: `tenant${i}@dash1753.test`, password: 'password123', name: `Tenant ${i}`,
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

describe('owner monthly plan value weights annual plans by 12 (dash1753-dec29)', () => {
  it('annual Advanced counts at yearly/12 beside a monthly Starter', async () => {
    const res = await overviewWith([
      { plan: 'advanced', status: 'active', paddlePriceId: 'plan_adv_year' },
      { plan: 'starter', status: 'active', paddlePriceId: 'plan_starter_month' },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.activeSubscriptions).toBe(2);
    // 950/12 + 29 = 108.1666..., not 99 + 29 = 128.
    expect(res.body.mrr).toBe(108.17);
  });

  it('annual Pro via the variant-alias env counts at yearly/12', async () => {
    const res = await overviewWith([
      { plan: 'pro', status: 'active', paddlePriceId: 'plan_pro_year' },
    ]);
    expect(res.status).toBe(200);
    // 470/12 = 39.1666..., not the $49 monthly list price.
    expect(res.body.mrr).toBe(39.17);
  });

  it('guard: monthly, unknown-variant and trialing rows keep the old reading', async () => {
    const res = await overviewWith([
      { plan: 'pro', status: 'active', paddlePriceId: 'plan_pro_month_unconfigured' },
      // No recorded variant (manual override): interval is not
      // invented, the monthly list price stands as before.
      { plan: 'advanced', status: 'active' },
      { plan: 'starter', status: 'trialing', paddlePriceId: 'plan_starter_month' },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.activeSubscriptions).toBe(2);
    expect(res.body.trialSubscriptions).toBe(1);
    expect(res.body.mrr).toBe(49 + 99);
  });
});
