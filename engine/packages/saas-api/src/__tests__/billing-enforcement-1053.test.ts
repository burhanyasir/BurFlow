import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, TeamMemberRepository, InvitationRepository, ActivityRepository,
  KnowledgeBaseRepository, KbDocumentRepository, SubscriptionRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository, ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createTeamRoutes, createInvitationAcceptRoutes } from '../routes/team';
import { createKnowledgeBaseRoutes } from '../routes/knowledge-base';
import { createBillingRoutes } from '../routes/billing';
import { createActivationRoutes } from '../routes/admin-activation';

const TEST_DB = join(__dirname, '__test_billing_enforcement_1053__.db');
const JWT_SECRET = '<MASKED_SECRET_001>';

let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let subRepo: SubscriptionRepository;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let app: express.Express;
let ownerToken = '';
let tenantId = '';
let ownerId = '';

async function request(method: string, path: string, body?: any, token?: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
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

function setPlan(plan: string, status = 'active') {
  if (!subRepo.findByTenant(tenantId)) subRepo.init(tenantId, 'free');
  subRepo.update(tenantId, {
    plan: plan as any,
    status: status as any,
    currentPeriodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
    trialEnd: null,
  });
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  subRepo = new SubscriptionRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);

  const a = express();
  a.use(express.json());
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET, new WidgetConfigRepository(db)));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/team', auth, createInvitationAcceptRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo, subRepo));
  a.use('/api/team', auth, tenantGuard, createTeamRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo, subRepo));
  a.use('/api/knowledge-bases', auth, tenantGuard, createKnowledgeBaseRoutes(kbRepo, docRepo, subRepo));
  a.use('/api/billing', auth, tenantGuard, createBillingRoutes(
    subRepo, tenantRepo, new InvoiceRepository(db), new PaymentRepository(db),
    new BillingEventRepository(db), conversationRepo, usageRepo, docRepo,
  ));
  a.use('/api/admin', auth, tenantGuard, createActivationRoutes(
    new UnansweredQuestionRepository(db), new UnansweredQuestionClusterRepository(db),
    new KnowledgeSuggestionRepository(db), new CitationAnalyticsRepository(db),
    new ConversationInsightsRepository(db), tenantRepo, usageRepo, subRepo,
    conversationRepo, messageRepo,
  ));
  app = a;

  const res = await request('POST', '/api/auth/signup', {
    email: 'enforce-owner@example.com', password: 'password123', name: 'Owner', companyName: 'Enforce Co',
  });
  ownerToken = res.body.token;
  tenantId = res.body.tenantId || res.body.tenant?.id || tenantRepo.findByOwner(res.body.user.id)[0].id;
  ownerId = res.body.user.id;
  setPlan('free');
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('plan limit enforcement (billing hunt 1053)', () => {
  it('free plan: owner occupies the single team seat, invites are refused with 402', async () => {
    const res = await request('POST', '/api/team/invite', { email: 'seat1@example.com', role: 'viewer' }, ownerToken);
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(res.body.metric).toBe('teamMembers');
    expect(res.body.limit).toBe(1);
    expect(invitationRepo.listByTenant(tenantId, 'pending')).toHaveLength(0);
  });

  it('starter plan: invites allowed up to 5 seats counting owner + pending, then refused', async () => {
    setPlan('starter');
    for (const n of [1, 2, 3, 4]) {
      const res = await request('POST', '/api/team/invite', { email: `seat${n}@example.com`, role: 'viewer' }, ownerToken);
      expect(res.status).toBe(201);
    }
    const over = await request('POST', '/api/team/invite', { email: 'seat5@example.com', role: 'viewer' }, ownerToken);
    expect(over.status).toBe(402);
    expect(over.body.limit).toBe(5);
    expect(over.body.current).toBe(5);
  });

  it('accepting an invite after a downgrade to free is refused (no seat bypass)', async () => {
    const pending = invitationRepo.listByTenant(tenantId, 'pending')
      .find((i) => i.email === 'seat1@example.com')!;
    const signup = await request('POST', '/api/auth/signup', {
      email: 'seat1@example.com', password: 'password123', name: 'Seat One', companyName: 'Seat Co',
    });
    userRepo.update(signup.body.user.id, { emailVerified: true });
    setPlan('free');
    const raw = (pending as any).token;
    // Invitation rows store only the hash; mint a fresh known-token invite
    // directly so the accept path can be exercised end to end.
    const known = invitationRepo.create(
      tenantId, 'seat1@example.com', 'viewer' as any, ownerId, 'Owner',
      'known-accept-token-1053', new Date(Date.now() + 86400000).toISOString(),
    );
    expect(known.id).toBeTruthy();
    void raw;
    const res = await request('POST', '/api/team/invitations/accept/known-accept-token-1053', {}, signup.body.token);
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(teamRepo.findByTenantAndUser(tenantId, signup.body.user.id)).toBeFalsy();
  });

  it('free plan: second knowledge base is refused; starter allows it', async () => {
    setPlan('free');
    const first = await request('POST', '/api/knowledge-bases', { name: 'KB One' }, ownerToken);
    expect(first.status).toBe(201);
    const second = await request('POST', '/api/knowledge-bases', { name: 'KB Two' }, ownerToken);
    expect(second.status).toBe(402);
    expect(second.body.metric).toBe('knowledgeBases');
    expect(second.body.limit).toBe(1);

    setPlan('starter');
    const allowed = await request('POST', '/api/knowledge-bases', { name: 'KB Two' }, ownerToken);
    expect(allowed.status).toBe(201);
  });

  it('free plan: documents beyond 5 are refused on the manual document route', async () => {
    setPlan('free');
    const kb = kbRepo.listByTenant(tenantId)[0];
    for (let n = 0; n < 5; n += 1) {
      const res = await request('POST', `/api/knowledge-bases/${kb.id}/documents`,
        { filename: `doc${n}.pdf`, sourceType: 'pdf' }, ownerToken);
      expect(res.status).toBe(201);
    }
    const over = await request('POST', `/api/knowledge-bases/${kb.id}/documents`,
      { filename: 'doc-over.pdf', sourceType: 'pdf' }, ownerToken);
    expect(over.status).toBe(402);
    expect(over.body.metric).toBe('documents');
    expect(over.body.limit).toBe(5);
  });

  it('past_due grace keeps paid limits (dashboard and enforcement agree)', async () => {
    setPlan('starter', 'past_due');
    // Period end already passed, as at a failed renewal.
    subRepo.update(tenantId, { currentPeriodEnd: new Date(Date.now() - 86400000).toISOString() });
    const res = await request('POST', '/api/knowledge-bases', { name: 'KB Grace' }, ownerToken);
    expect(res.status).toBe(201);
  });

  it('cancelled paid plan: usage meter reports the free limit enforcement applies', async () => {
    setPlan('pro', 'cancelled');
    const res = await request('GET', '/api/admin/usage/current', undefined, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.monthlyQuota).toBe(100);
    expect(res.body.planLimit).toBe(100);
  });

  it('checkout for the free plan is a clear 409, not a fake unconfigured checkout', async () => {
    const res = await request('POST', '/api/billing/checkout', { plan: 'free', interval: 'month' }, ownerToken);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('free_plan_no_checkout');
  });

  it('billing/current exposes a scheduled cancellation recorded by the webhook', async () => {
    setPlan('pro');
    const endsAt = new Date(Date.now() + 12 * 86400000).toISOString();
    subRepo.update(tenantId, {
      currentPeriodEnd: endsAt,
      scheduledChangeAction: 'cancel',
      scheduledChangeAt: endsAt,
    } as any);
    const res = await request('GET', '/api/billing/current', undefined, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.planId).toBe('pro');
    expect(res.body.cancelAtPeriodEnd).toBe(true);
    expect(res.body.scheduledChangeAction).toBe('cancel');
    expect(res.body.scheduledChangeAt).toBe(endsAt);
  });
});
