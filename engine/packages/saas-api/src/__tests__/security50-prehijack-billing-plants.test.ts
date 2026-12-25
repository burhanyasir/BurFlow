import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, ConversationRepository, MessageRepository,
  SubscriptionRepository, generateToken,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { createSupportRoutes } from '../routes/support';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';

/**
 * Security50 (supervisor round 2026-12-25 06:32, carry-over hunt:
 * leads webhook / booking reminders / support payment-confirm /
 * trust / onboarding seed-demo-data). The billing-plant twin of
 * security45-49 was still open:
 *  1. An unverified squatter (full owner session from signup) can
 *     plant a PENDING payment confirmation (fake screenshot) and a
 *     PENDING plan request. The claim purge revokes keys/team/
 *     webhooks and disarms autopilot, but never touches these rows,
 *     so they survive the mailbox owner's claim attributed to the
 *     victim's email — and a platform-owner approval after the claim
 *     activates a paid plan nobody paid for.
 *  2. POST /api/support/payment-confirm had no per-account cap
 *     (security43 capped support tickets for exactly this owner-
 *     inbox flood; subscription requests dedupe pending, payment
 *     confirmations do not), so one free account could bury real
 *     payments under unbounded pending rows.
 * Fix: purge cancels pending billing rows for the claimed account
 * (history rows untouched), and payment-confirm gets the same
 * 10/hour per-user bucket as ticket creation.
 */
const JWT_SECRET = 'security50-test-secret';
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let deps: PrehijackPurgeDeps;
let server: any;
let baseUrl: string;

async function request(path: string, opts: { method?: string; token?: string; body?: any } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* no json */ }
  return { status: res.status, body };
}

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  const token = generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner', tv: user.tokenVersion ?? 0 } as any,
    JWT_SECRET,
  );
  return { user, tenant, token };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;

  const app = express();
  app.use(express.json());
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db),
    new SubscriptionRepository(db), new WidgetConfigRepository(db),
    new TeamMemberRepository(db), db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));
  app.use('/api/billing/requests', createSubscriptionRequestRoutes(
    userRepo, tenantRepo, new SubscriptionRepository(db), JWT_SECRET, db,
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}, 120_000);

afterAll(() => server?.close());

describe('security50 pre-hijack billing plants', () => {
  it('claim purge cancels planted pending payment + plan request; history untouched', async () => {
    const squatter = makeUser('victim-billing@company.com');
    const pay = await request('/api/support/payment-confirm', {
      method: 'POST', token: squatter.token,
      body: { requestedPlan: 'advanced', amount: '99', walletAccount: 'squatter-wallet', screenshotUrl: 'https://example.com/fake.png' },
    });
    expect(pay.status).toBe(200);
    const planReq = await request('/api/billing/requests/request', {
      method: 'POST', token: squatter.token, body: { plan: 'advanced' },
    });
    expect(planReq.status).toBe(200);
    // A settled history row for the same tenant must not be rewritten.
    db.prepare(
      "INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, amount, wallet_account, status, created_at, updated_at) VALUES ('hist1', ?, ?, 'pro', '49', 'w', 'approved', '2026-01-01', '2026-01-01')"
    ).run(squatter.tenant.id, squatter.user.email);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    const payRow = db.prepare('SELECT status FROM payment_confirmations WHERE id = ?').get(pay.body.paymentId) as any;
    expect(payRow.status).not.toBe('pending');
    const reqRow = db.prepare('SELECT status FROM subscription_requests WHERE tenant_id = ?').get(squatter.tenant.id) as any;
    expect(reqRow.status).not.toBe('pending');
    const hist = db.prepare("SELECT status FROM payment_confirmations WHERE id = 'hist1'").get() as any;
    expect(hist.status).toBe('approved');
    expect(result.pendingBillingCancelled).toBe(2);
  }, 120_000);

  it('payment-confirm flooding is capped per user; other users unaffected', async () => {
    const a = makeUser('pay-flood@test.com');
    for (let i = 0; i < 10; i++) {
      const res = await request('/api/support/payment-confirm', {
        method: 'POST', token: a.token,
        body: { requestedPlan: 'pro', amount: '49', walletAccount: 'w' },
      });
      expect(res.status).toBe(200);
    }
    const capped = await request('/api/support/payment-confirm', {
      method: 'POST', token: a.token,
      body: { requestedPlan: 'pro', amount: '49', walletAccount: 'w' },
    });
    expect(capped.status).toBe(429);

    const b = makeUser('pay-real@test.com');
    const ok = await request('/api/support/payment-confirm', {
      method: 'POST', token: b.token,
      body: { requestedPlan: 'pro', amount: '49', walletAccount: 'w' },
    });
    expect(ok.status).toBe(200);
  }, 120_000);
});
