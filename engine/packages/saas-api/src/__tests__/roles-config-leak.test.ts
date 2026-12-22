import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, TeamMemberRepository, InvitationRepository,
  ActivityRepository, EnhancedApiKeyRepository, SubscriptionRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  ConversationRepository, UsageRepository, KbDocumentRepository,
  KnowledgeBaseRepository, LeadRepository, WebhookRepository,
  WebhookDeliveryRepository, AuditLogRepository,
  OnboardingProgressRepository, SessionHandoffService, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware, guardPublicWidgetRoutes } from '../middleware/auth';
import { requireTenant, enforceTenantAccess } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createTeamRoutes, createInvitationAcceptRoutes } from '../routes/team';
import { createApiKeyRoutes } from '../routes/api-keys';
import { createWidgetRoutes } from '../routes/widget';
import { createBillingRoutes } from '../routes/billing';
import { createLeadRoutes } from '../routes/leads';
import { createWebhookRoutes } from '../routes/webhooks';
import { createKnowledgeBaseRoutes } from '../routes/knowledge-base';
import { createAgentChatRoutes } from '../routes/agent-chat';
import { createOnboardingRoutes } from '../routes/onboarding';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';
import { createTenantRoutes } from '../routes/tenants';

// Overnight batch 2 regressions: team-role gates on every mutating /
// bulk-PII route, ownership transfer updating tenants.owner_id, invite
// privilege-escalation, and public widget config secret stripping.

const TEST_DB = join(__dirname, '__test_roles__.db');
const JWT_SECRET = 'roles-test-jwt-secret';
const FAKE_UUID = '123e4567-e89b-12d3-a456-426614174000';

let db: Database.Database;
let app: express.Express;
let tenantRepo: TenantRepository;
let userRepo: UserRepository;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let widgetConfigRepo: WidgetConfigRepository;

let ownerToken = '';
let ownerId = '';
let tenantId = '';
let tenantSlug = '';
let viewerToken = '';
let viewerId = '';
let supportToken = '';
let adminToken = '';
let adminId = '';
let apiKeyId = '';

async function request(method: string, path: string, body?: any, token?: string, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; raw: string }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = null; }
          resolve({ status: res.statusCode, body: parsed, raw: data });
        });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

async function login(email: string): Promise<string> {
  const res = await request('POST', '/api/auth/login', { email, password: 'password123' });
  expect(res.status).toBe(200);
  return res.body.token;
}

beforeAll(async () => {
  process.env.WIDGET_SECRET = 'roles-test-widget-secret';
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  db.exec(`CREATE TABLE IF NOT EXISTS subscription_requests (
    id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT, user_name TEXT,
    requested_plan TEXT, billing_period TEXT, status TEXT,
    created_at TEXT, updated_at TEXT)`);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = { listByConversation: () => ({ messages: [] }) } as any;

  const a = express();
  a.use(express.json({ limit: '10mb' }));
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET, widgetConfigRepo));
  a.use('/api/widget', guardPublicWidgetRoutes(tenantRepo, widgetConfigRepo),
    createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/team', auth, createInvitationAcceptRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo));
  a.use('/api/team', auth, tenantGuard, createTeamRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo));
  a.use('/api/api-keys', auth, tenantGuard, createApiKeyRoutes(new EnhancedApiKeyRepository(db), tenantRepo));
  a.use('/api/billing', auth, tenantGuard, createBillingRoutes(
    new SubscriptionRepository(db), tenantRepo, new InvoiceRepository(db),
    new PaymentRepository(db), new BillingEventRepository(db),
    conversationRepo, new UsageRepository(db), new KbDocumentRepository(db),
  ));
  a.use('/api/billing/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, new SubscriptionRepository(db), JWT_SECRET, db as any));
  const webhookRepo = new WebhookRepository(db);
  const deliveryRepo = new WebhookDeliveryRepository(db);
  a.use('/api/leads', auth, tenantGuard, createLeadRoutes(new LeadRepository(db), webhookRepo, deliveryRepo));
  a.use('/api/webhooks', auth, tenantGuard, createWebhookRoutes(webhookRepo, deliveryRepo, new AuditLogRepository(db)));
  a.use('/api/knowledge-bases', auth, tenantGuard, createKnowledgeBaseRoutes(new KnowledgeBaseRepository(db), new KbDocumentRepository(db)));
  a.use('/api/sessions', auth, tenantGuard, createAgentChatRoutes(
    conversationRepo, messageRepo, new SessionHandoffService(conversationRepo),
  ));
  a.use('/api/onboarding', auth, tenantGuard, createOnboardingRoutes(
    new OnboardingProgressRepository(db), conversationRepo, messageRepo,
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET,
    new KnowledgeBaseRepository(db), widgetConfigRepo, tenantRepo,
  ));
  a.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  app = a;

  const signup = await request('POST', '/api/auth/signup', {
    email: 'roles-owner@test.com', password: 'password123', name: 'Owner', companyName: 'Roles Co',
  });
  expect(signup.status).toBe(201);
  ownerToken = signup.body.token;
  ownerId = signup.body.user.id;
  tenantId = signup.body.tenant.id;
  tenantSlug = signup.body.tenant.slug;
  tenantRepo.update(tenantId, { subscriptionStatus: 'active' } as any);

  const viewer = userRepo.create({ email: 'roles-viewer@test.com', password: 'password123', name: 'Viewer' });
  viewerId = viewer.id;
  teamRepo.add(tenantId, viewer.id, viewer.email, viewer.name, 'viewer', ownerId);
  viewerToken = await login(viewer.email);

  const support = userRepo.create({ email: 'roles-support@test.com', password: 'password123', name: 'Support' });
  teamRepo.add(tenantId, support.id, support.email, support.name, 'support_agent', ownerId);
  supportToken = await login(support.email);

  const admin = userRepo.create({ email: 'roles-admin@test.com', password: 'password123', name: 'Admin' });
  adminId = admin.id;
  teamRepo.add(tenantId, admin.id, admin.email, admin.name, 'admin', ownerId);
  adminToken = await login(admin.email);

  const key = await request('POST', '/api/api-keys', { label: 'owner-key' }, ownerToken);
  expect(key.status).toBe(201);
  apiKeyId = key.body.apiKey.id;
}, 60000);

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.WIDGET_SECRET;
});

describe('viewer is read-only everywhere', () => {
  it('viewer gets 403 on billing mutations and payment history', async () => {
    for (const [method, path, body] of [
      ['POST', '/api/billing/checkout', { plan: 'pro' }],
      ['POST', '/api/billing/change-plan', { plan: 'pro' }],
      ['POST', '/api/billing/cancel', {}],
      ['POST', '/api/billing/resume', {}],
      ['POST', '/api/billing/manage', {}],
      ['GET', '/api/billing/payment-history', undefined],
      ['POST', '/api/billing/requests/request', { plan: 'pro' }],
    ] as const) {
      const res = await request(method, path, body, viewerToken);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    // Read-only billing views still work, without membership identifiers.
    const current = await request('GET', '/api/billing/current', undefined, viewerToken);
    expect(current.status).toBe(200);
    expect(current.body.whopMembershipId).toBeNull();
  });

  it('viewer gets 403 on leads export/update, webhooks, knowledge bases, onboarding, sessions', async () => {
    for (const [method, path, body] of [
      ['GET', '/api/leads/export', undefined],
      ['PATCH', `/api/leads/${FAKE_UUID}`, { notes: 'x' }],
      ['POST', '/api/leads/webhook', { email: 'a@test.com' }],
      ['GET', '/api/webhooks', undefined],
      ['POST', '/api/webhooks', { url: 'https://example.com/hook', events: ['lead.captured'] }],
      ['POST', '/api/knowledge-bases', { name: 'Viewer KB' }],
      ['DELETE', `/api/knowledge-bases/${FAKE_UUID}`, undefined],
      ['PUT', '/api/onboarding/progress', { currentStep: 'x' }],
      ['POST', `/api/sessions/${FAKE_UUID}/takeover`, {}],
      ['GET', `/api/api-keys/${apiKeyId}/usage`, undefined],
    ] as const) {
      const res = await request(method, path, body, viewerToken);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it('a stale owner-stamped viewer token still cannot cancel billing or invite', async () => {
    const stale = generateToken({
      sub: viewerId, email: 'roles-viewer@test.com', name: 'Viewer',
      tenantId, role: 'owner',
    }, JWT_SECRET);
    expect((await request('POST', '/api/billing/cancel', {}, stale)).status).toBe(403);
    expect((await request('POST', '/api/team/invite', { email: 's@test.com', role: 'admin' }, stale)).status).toBe(403);
    expect((await request('GET', '/api/leads/export', undefined, stale)).status).toBe(403);
  });
});

describe('support_agent can do customer work but not admin work', () => {
  it('support passes lead/session gates, fails export and billing', async () => {
    // 404 (not 403) proves the role gate passed and the handler ran.
    expect((await request('PATCH', `/api/leads/${FAKE_UUID}`, { notes: 'x' }, supportToken)).status).toBe(404);
    expect((await request('POST', `/api/sessions/${FAKE_UUID}/takeover`, {}, supportToken)).status).toBe(404);
    expect((await request('GET', '/api/leads/export', undefined, supportToken)).status).toBe(403);
    expect((await request('POST', '/api/billing/checkout', { plan: 'pro' }, supportToken)).status).toBe(403);
    expect((await request('POST', '/api/knowledge-bases', { name: 'Support KB' }, supportToken)).status).toBe(403);
  });
});

describe('admin cannot escalate to owner', () => {
  it('admin invite as owner and role-promotion to owner are rejected', async () => {
    const inviteOwner = await request('POST', '/api/team/invite', { email: 'boss@test.com', role: 'owner' }, adminToken);
    expect(inviteOwner.status).toBe(400);
    const ownerInviteOwner = await request('POST', '/api/team/invite', { email: 'boss2@test.com', role: 'owner' }, ownerToken);
    expect(ownerInviteOwner.status).toBe(400);

    const members = await request('GET', '/api/team/members', undefined, ownerToken);
    const viewerMember = members.body.find((m: any) => m.userId === viewerId);
    const promote = await request('PUT', `/api/team/members/${viewerMember.id}/role`, { role: 'owner' }, ownerToken);
    expect(promote.status).toBe(400);
    expect(tenantRepo.roleForUser(tenantId, viewerId)).toBe('viewer');
  });

  it('admin can invite non-owners; invitation list never echoes tokens', async () => {
    const invite = await request('POST', '/api/team/invite', { email: 'invitee@test.com', role: 'viewer' }, adminToken);
    expect(invite.status).toBe(201);
    // Create returns the token once to its admin/owner creator for
    // delivery; the list below must never echo it.
    expect(invite.body.token).toBeTruthy();
    const list = await request('GET', '/api/team/invitations', undefined, adminToken);
    expect(list.status).toBe(200);
    for (const inv of list.body) expect(inv.token).toBeUndefined();
    // The stored token still exists server-side for the accept flow.
    expect(invitationRepo.listByTenant(tenantId, 'pending')
      .find(i => i.email === 'invitee@test.com')?.token).toBeTruthy();
  });

  it('admin can start checkout but cannot cancel the subscription', async () => {
    const checkout = await request('POST', '/api/billing/checkout', { plan: 'pro' }, adminToken);
    expect(checkout.status).not.toBe(403);
    expect((await request('POST', '/api/billing/cancel', {}, adminToken)).status).toBe(403);
    expect((await request('POST', '/api/billing/resume', {}, adminToken)).status).toBe(403);
  });

  it('a legacy team row claiming owner is capped at admin', () => {
    const other = userRepo.create({ email: 'legacy-owner@test.com', password: 'password123', name: 'Legacy' });
    teamRepo.add(tenantId, other.id, other.email, other.name, 'owner', ownerId);
    expect(tenantRepo.roleForUser(tenantId, other.id)).toBe('admin');
    const row = teamRepo.findByTenantAndUser(tenantId, other.id)!;
    teamRepo.remove(row.id, tenantId);
  });
});

describe('invitation accept requires the invitee identity', () => {
  it('another signed-in user cannot accept; the invitee can, without a tenant claim', async () => {
    const invitee = userRepo.create({ email: 'joiner@test.com', password: 'password123', name: 'Joiner' });
    // Pre-hijack guard: only a verified mailbox may accept.
    userRepo.update(invitee.id, { emailVerified: true } as any);
    const invite = await request('POST', '/api/team/invite', { email: 'joiner@test.com', role: 'support_agent' }, ownerToken);
    expect(invite.status).toBe(201);
    // Create returns the raw token once; the stored row carries only
    // its hash, which must not work as a bearer token (security20).
    const rawToken = invite.body.token;
    expect(rawToken).toBeTruthy();

    const wrongUser = await request('POST', `/api/team/invitations/accept/${rawToken}`, {}, viewerToken);
    expect(wrongUser.status).toBe(403);
    expect(teamRepo.findByTenantAndUser(tenantId, invitee.id)).toBeNull();

    // Invitee owns no workspace, so their login token has no tenant claim.
    const inviteeToken = await login('joiner@test.com');
    const accepted = await request('POST', `/api/team/invitations/accept/${rawToken}`, {}, inviteeToken);
    expect(accepted.status).toBe(200);
    expect(teamRepo.findByTenantAndUser(tenantId, invitee.id)?.role).toBe('support_agent');
  }, 60000);
});

describe('public widget config strips secrets on every public surface', () => {
  it('verify, token config and slug config never leak webhook URLs or alert emails', async () => {
    const patch = await request('PATCH', '/api/widget/config', {
      greeting: 'Hello there',
      // Fresh tenants are allowlistRequired with no domains seeded
      // (no website at signup), so mint/config fail closed until the
      // owner adds their domain — configure it like a real owner.
      allowedDomains: ['shop.example.com'],
      notificationEmail: 'alerts@test.com',
      slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/SECRET',
      customWebhookUrl: 'https://example.com/hook-secret',
      alertEmails: 'one@test.com, two@test.com',
      businessProfile: { businessType: 'retail', email: 'owner-private@test.com', phone: '+10000000000' },
    }, ownerToken);
    expect(patch.status).toBe(200);

    const origin = { Origin: 'https://shop.example.com' };
    const minted = await request('GET', `/api/widget/public-token?tenantId=${encodeURIComponent(tenantSlug)}`, undefined, undefined, origin);
    expect(minted.status).toBe(200);
    const surfaces = [
      await request('POST', '/api/widget/verify', { token: minted.body.token }, undefined, origin),
      await request('GET', `/api/widget/config?token=${encodeURIComponent(minted.body.token)}`, undefined, undefined, origin),
      await request('GET', `/api/widget/config/${encodeURIComponent(tenantSlug)}`, undefined, undefined, origin),
      await request('GET', `/api/widget/context?token=${encodeURIComponent(minted.body.token)}`, undefined, undefined, origin),
    ];
    for (const res of surfaces) {
      expect(res.status).toBe(200);
      for (const secret of [
        'alerts@test.com', 'hooks.slack.com', 'hook-secret', 'one@test.com',
        'owner-private@test.com', '+10000000000', 'notificationEmail',
        'slackWebhookUrl', 'customWebhookUrl', 'alertEmails', 'allowedDomains',
      ]) {
        expect(res.raw).not.toContain(secret);
      }
    }
    // Viewer cannot reconfigure or run the install check either.
    expect((await request('PATCH', '/api/widget/config', { greeting: 'viewer' }, viewerToken)).status).toBe(403);
    expect((await request('POST', '/api/widget/verify-install', { url: 'https://example.com' }, viewerToken)).status).toBe(403);
  });
});

describe('ownership transfer moves tenants.owner_id', () => {
  it('previous owner becomes admin and loses owner-only rights; new owner gains them', async () => {
    const signup = await request('POST', '/api/auth/signup', {
      email: 'transfer-owner@test.com', password: 'password123', name: 'First', companyName: 'Transfer Co',
    });
    expect(signup.status).toBe(201);
    const firstToken = signup.body.token;
    const firstId = signup.body.user.id;
    const tId = signup.body.tenant.id;
    tenantRepo.update(tId, { subscriptionStatus: 'active' } as any);

    const second = userRepo.create({ email: 'transfer-second@test.com', password: 'password123', name: 'Second' });
    teamRepo.add(tId, second.id, second.email, second.name, 'admin', firstId);
    const secondToken = await login(second.email);

    const transfer = await request('POST', '/api/team/transfer', { userId: second.id, password: 'password123' }, firstToken);
    expect(transfer.status).toBe(200);
    expect(tenantRepo.findById(tId)!.ownerId).toBe(second.id);
    expect(tenantRepo.roleForUser(tId, second.id)).toBe('owner');
    expect(tenantRepo.roleForUser(tId, firstId)).toBe('admin');

    // Old owner's still-valid token no longer passes owner-only gates.
    expect((await request('POST', '/api/billing/cancel', {}, firstToken)).status).toBe(403);
    expect((await request('DELETE', `/api/tenants/${tId}`, undefined, firstToken)).status).toBe(403);
    expect((await request('POST', '/api/team/transfer', { userId: firstId }, firstToken)).status).toBe(403);

    // New owner can invite and transfer back.
    const invite = await request('POST', '/api/team/invite', { email: 'after-transfer@test.com', role: 'viewer' }, secondToken);
    expect(invite.status).toBe(201);
    const back = await request('POST', '/api/team/transfer', { userId: firstId, password: 'password123' }, secondToken);
    expect(back.status).toBe(200);
    expect(tenantRepo.findById(tId)!.ownerId).toBe(firstId);
    expect(tenantRepo.roleForUser(tId, second.id)).toBe('admin');
  }, 60000);
});

describe('owner happy path preserved', () => {
  it('owner can invite, mint keys, export leads, list webhooks and manage billing reads', async () => {
    expect((await request('POST', '/api/team/invite', { email: 'happy@test.com', role: 'admin' }, ownerToken)).status).toBe(201);
    expect((await request('POST', '/api/api-keys', { label: 'happy-key' }, ownerToken)).status).toBe(201);
    expect((await request('GET', '/api/leads/export', undefined, ownerToken)).status).toBe(200);
    expect((await request('GET', '/api/webhooks', undefined, ownerToken)).status).toBe(200);
    expect((await request('GET', '/api/billing/payment-history', undefined, ownerToken)).status).toBe(200);
    expect((await request('POST', '/api/knowledge-bases', { name: 'Owner KB' }, ownerToken)).status).toBe(201);
    expect(adminId).toBeTruthy();
  });
});
