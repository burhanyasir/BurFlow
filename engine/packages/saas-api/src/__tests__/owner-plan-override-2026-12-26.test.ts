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
  TeamMemberRepository, SignupEventRepository, effectivePlanId,
} from '@conversation-engine/saas-core';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { createQuotaGuard } from '../middleware/quota-guard';

/**
 * Owner plan override (2026-12-26): demo tenants are real tenant rows
 * whose stored plan period ended, so quota meters them as free and
 * chat 429s. The owner panel could change plan (30d default, same-plan
 * re-select was a UI no-op) or add days (never reactivates status),
 * but had no "set plan + expiry" path — the homepage tenant's
 * Advanced-to-2027-01-15 override was done by hand. This endpoint is
 * that mechanism, exposed owner-only, addressable by slug (how demo
 * tenants are known) or UUID, with a validated future expiry.
 */
const TEST_DB = join(__dirname, '__test_owner_override__.db');
const JWT_SECRET = 'test-secret-owner-override';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let subRepo: SubscriptionRepository;
let ownerToken: string;
let counter = 0;

function request(method: string, path: string, body?: any, token?: string) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); let parsed: any = null; try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; } resolve({ status: res.statusCode, body: parsed }); });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

/** Demo-shaped tenant: stored Advanced, period already ended. */
function makeExpiredDemo() {
  counter += 1;
  const user = userRepo.create({ email: `demo${counter}@test.com`, password: 'password123', name: `Demo ${counter}` });
  const tenant = tenantRepo.create({ name: `Demo ${counter}`, ownerId: user.id });
  subRepo.init(tenant.id, 'advanced' as any);
  const past = new Date(Date.now() - 86400000).toISOString();
  subRepo.update(tenant.id, {
    plan: 'advanced' as any, status: 'active' as any,
    currentPeriodStart: new Date(Date.now() - 31 * 86400000).toISOString(),
    currentPeriodEnd: past, trialEnd: null, cancelledAt: null,
  });
  tenantRepo.update(tenant.id, { plan: 'advanced' as any, subscriptionStatus: 'active' as any, subscriptionPeriodEnd: past });
  return { user, tenant: tenantRepo.findById(tenant.id)! };
}

function quotaStatus(tenantId: string, used: number): Promise<number> {
  const guard = createQuotaGuard({
    getCurrentMonthConversations: () => used,
    getSubscription: (id) => subRepo.findByTenant(id),
    countCacheTtlMs: 0,
  });
  return new Promise((resolve) => {
    guard({ method: 'POST', tenantId } as any,
      { status: (code: number) => ({ json: () => resolve(code) }) } as any,
      () => resolve(200));
  });
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db,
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

describe('owner plan override', () => {
  it('revives a quota-dead expired demo tenant by slug, same plan, explicit expiry', async () => {
    const { tenant } = makeExpiredDemo();
    expect(effectivePlanId(subRepo.findByTenant(tenant.id))).toBe('free');
    expect(await quotaStatus(tenant.id, 500)).toBe(429);

    const expiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
    const res = await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`,
      { plan: 'advanced', expiresAt }, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, tenantId: tenant.id, slug: tenant.slug, plan: 'advanced', status: 'active', effectivePlan: 'advanced' });
    expect(res.body.periodEnd).toBe(expiresAt);
    expect(res.body.conversationLimit).toBe(25000);

    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.status).toBe('active');
    expect(sub.currentPeriodEnd).toBe(expiresAt);
    const row = tenantRepo.findById(tenant.id)!;
    expect(row.plan).toBe('advanced');
    expect(row.subscriptionStatus).toBe('active');
    expect(row.subscriptionPeriodEnd).toBe(expiresAt);
    expect(await quotaStatus(tenant.id, 500)).toBe(200);
  });

  it('works by UUID and reactivates a cancelled tenant, clearing stale stamps', async () => {
    const { tenant } = makeExpiredDemo();
    subRepo.update(tenant.id, {
      status: 'cancelled' as any, cancelledAt: new Date().toISOString(),
      scheduledChangeAction: 'past_due_grace', scheduledChangeAt: new Date().toISOString(),
    } as any);
    const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
    const res = await request('POST', `/api/owner/tenants/${tenant.id}/plan-override`,
      { plan: 'pro', periodEnd: expiresAt }, ownerToken);
    expect(res.status).toBe(200);
    const sub = subRepo.findByTenant(tenant.id)!;
    expect(sub.plan).toBe('pro');
    expect(sub.status).toBe('active');
    expect(sub.cancelledAt ?? null).toBeNull();
    expect(sub.scheduledChangeAction ?? null).toBeNull();
    expect(effectivePlanId(sub)).toBe('pro');
  });

  it('inits a missing subscription row instead of split-updating', async () => {
    counter += 1;
    const user = userRepo.create({ email: `nosub${counter}@test.com`, password: 'password123', name: 'NoSub' });
    const tenant = tenantRepo.create({ name: 'NoSub', ownerId: user.id });
    const res = await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`,
      { plan: 'starter', expiresAt: new Date(Date.now() + 86400000).toISOString() }, ownerToken);
    expect(res.status).toBe(200);
    expect(subRepo.findByTenant(tenant.id)?.plan).toBe('starter');
  });

  it('rejects past/garbage/absurd expiry and invalid plan without touching the row', async () => {
    const { tenant } = makeExpiredDemo();
    const before = subRepo.findByTenant(tenant.id)!.currentPeriodEnd;
    for (const body of [
      { plan: 'advanced', expiresAt: new Date(Date.now() - 1000).toISOString() },
      { plan: 'advanced', expiresAt: 'not-a-date' },
      { plan: 'advanced', expiresAt: new Date(Date.now() + 3 * 365 * 86400000).toISOString() },
      { plan: 'advanced' },
      { plan: 'gold', expiresAt: new Date(Date.now() + 86400000).toISOString() },
    ]) {
      const res = await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`, body, ownerToken);
      expect(res.status).toBe(400);
    }
    expect(subRepo.findByTenant(tenant.id)!.currentPeriodEnd).toBe(before);
  });

  it('404s an unknown slug/id', async () => {
    const res = await request('POST', '/api/owner/tenants/no-such-demo-xyz/plan-override',
      { plan: 'advanced', expiresAt: new Date(Date.now() + 86400000).toISOString() }, ownerToken);
    expect(res.status).toBe(404);
  });

  it('is owner-panel only: no token 401, tenant owner 403, wrong-email panel token 403', async () => {
    const { user, tenant } = makeExpiredDemo();
    const body = { plan: 'advanced', expiresAt: new Date(Date.now() + 86400000).toISOString() };
    expect((await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`, body)).status).toBe(401);
    const tenantOwnerToken = jwt.sign(
      { sub: user.id, email: user.email, role: 'owner', tenantId: tenant.id },
      JWT_SECRET, { algorithm: 'HS256' },
    );
    expect((await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`, body, tenantOwnerToken)).status).toBe(403);
    const impostor = userRepo.create({ email: 'impostor@test.com', password: 'password123', name: 'Impostor' });
    const impostorToken = jwt.sign(
      { sub: impostor.id, email: 'impostor@test.com', role: 'owner', panel: 'owner', tv: 0 },
      JWT_SECRET, { algorithm: 'HS256' },
    );
    expect((await request('POST', `/api/owner/tenants/${tenant.slug}/plan-override`, body, impostorToken)).status).toBe(403);
    expect(effectivePlanId(subRepo.findByTenant(tenant.id))).toBe('free');
  });

  it('existing /plan no longer accepts a past/garbage periodEnd silently', async () => {
    const { tenant } = makeExpiredDemo();
    for (const periodEnd of [new Date(Date.now() - 86400000).toISOString(), 'garbage']) {
      const res = await request('POST', `/api/owner/tenants/${tenant.id}/plan`,
        { plan: 'advanced', periodEnd }, ownerToken);
      expect(res.status).toBe(400);
    }
    expect(effectivePlanId(subRepo.findByTenant(tenant.id))).toBe('free');
  });
});
