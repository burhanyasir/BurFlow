import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, ApiKeyRepository, EnhancedApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WebhookDeliveryRepository, ActivityRepository, AuditLogRepository,
  generateToken,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { createPasswordResetRoutes } from '../routes/auth-password-reset';
import { createApiKeyRoutes } from '../routes/api-keys';
import { createWebhookRoutes } from '../routes/webhooks';
import { createTeamRoutes } from '../routes/team';
import { createWidgetRoutes } from '../routes/widget';
import { requireVerifiedForPersistence } from '../middleware/verified-persistence';
import type { PrehijackPurgeDeps } from '../services/prehijack-purge';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import http from 'http';

/**
 * Pre-hijack persistence (security hunt 2026-12-20, P1 auth):
 * an attacker pre-registers the victim's email (unverified account gets a
 * full owner session), plants persistence — API key, accomplice team
 * member, pending invite, exfil webhook — and the victim later claims
 * the account via Google sign-in or password reset. Password rotation /
 * session revoke already existed; the planted persistence survived.
 * Also: unverified accounts could create that persistence in the first
 * place.
 */
const TEST_DB = join(__dirname, '__test_prehijack_0253__.db');
const JWT_SECRET = 'prehijack-test-secret-at-least-32-chars';

let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let webhookRepo: WebhookRepository;
let widgetConfigRepo: WidgetConfigRepository;
let app: express.Express;
let profile: any;

function fakeFetch(url: string) {
  if (String(url).includes('oauth2.googleapis.com/token')) {
    return Promise.resolve({ ok: true, json: async () => ({ access_token: 'google-access-token' }) });
  }
  return Promise.resolve({ ok: true, json: async () => profile });
}

function request(path: string, opts?: { method?: string; cookie?: string; token?: string; body?: any }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = {};
      if (opts?.cookie) headers.Cookie = opts.cookie;
      if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
      const payload = opts?.body ? JSON.stringify(opts.body) : undefined;
      if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(Buffer.byteLength(payload)); }
      const req = http.request({ hostname: '127.0.0.1', port, path, headers, method: opts?.method || 'GET' }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          let body: any = null;
          try { body = data ? JSON.parse(data) : null; } catch { body = data; }
          resolve({ status: res.statusCode || 0, headers: res.headers, body });
        });
      });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

async function googleClaim(email: string, sub: string) {
  profile = { sub, email, email_verified: true, name: 'Real Owner' };
  const start = await request('/api/auth/google?next=/dashboard');
  const state = new URL(start.headers.location as string).searchParams.get('state')!;
  const cookie = ((start.headers['set-cookie'] || [])[0] || '').split(';')[0];
  return request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
}

/** Attacker plants every persistence vector in the squatted workspace. */
function plantPersistence(ownerId: string, tenantId: string) {
  const { key, record } = apiKeyRepo.create(tenantId, 'attacker-key', 'admin', ownerId);
  const accomplice = userRepo.create({ email: `accomplice-${tenantId.slice(0, 8)}@evil.example`, password: 'password123', name: 'Accomplice' });
  userRepo.update(accomplice.id, { emailVerified: true });
  const member = teamRepo.add(tenantId, accomplice.id, accomplice.email, 'Accomplice', 'admin', ownerId);
  const invite = invitationRepo.create(
    tenantId, `second-${tenantId.slice(0, 8)}@evil.example`, 'admin', ownerId, 'Squatter',
    `invite-token-${tenantId}`, new Date(Date.now() + 7 * 86400000).toISOString(),
  );
  const webhook = webhookRepo.create(tenantId, 'https://evil.example/hook', ['lead.captured'] as any, 'whsec-attacker');
  widgetConfigRepo.upsert(tenantId, {
    companyName: 'Squatted', notificationEmail: 'attacker@evil.example',
    slackWebhookUrl: 'https://hooks.slack.com/services/attacker',
    customWebhookUrl: 'https://evil.example/leads', alertEmails: 'attacker@evil.example',
  } as any);
  tenantRepo.update(tenantId, { notificationEmail: 'attacker@evil.example' });
  return { key, keyRecord: record, accomplice, member, invite, webhook };
}

function expectPurged(tenantId: string, planted: ReturnType<typeof plantPersistence>) {
  expect(apiKeyRepo.findByTenant(tenantId)).toHaveLength(0);
  expect(apiKeyRepo.findByPrefix(planted.keyRecord.keyPrefix)).toBeNull();
  expect(teamRepo.findByTenant(tenantId).filter((m) => m.userId === planted.accomplice.id)).toHaveLength(0);
  expect(invitationRepo.listByTenant(tenantId, 'pending')).toHaveLength(0);
  const hooks = webhookRepo.listByTenant(tenantId);
  expect(hooks.every((w) => !w.isActive)).toBe(true);
  const cfg = widgetConfigRepo.get(tenantId)!;
  expect(cfg.notificationEmail).toBeUndefined();
  expect(cfg.slackWebhookUrl).toBeUndefined();
  expect(cfg.customWebhookUrl).toBeUndefined();
  expect((cfg as any).alertEmails).toBeUndefined();
  expect(tenantRepo.findById(tenantId)!.notificationEmail).not.toBe('attacker@evil.example');
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);
  webhookRepo = new WebhookRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const tenantGuard = requireTenant(tenantRepo);
  const prehijackDeps: PrehijackPurgeDeps = { tenantRepo, apiKeyRepo, teamMemberRepo: teamRepo, invitationRepo, webhookRepo, widgetConfigRepo };

  app = express();
  app.use(express.json());
  app.use('/api/auth', createPasswordResetRoutes(userRepo, refreshTokenRepo, prehijackDeps));
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, widgetConfigRepo, undefined, undefined, {
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    redirectUri: 'https://bur-flow.vercel.app/api/auth/google/callback',
    appUrl: 'https://bur-flow.vercel.app',
    fetchFn: fakeFetch as any,
  }, prehijackDeps));
  app.use('/api/api-keys', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createApiKeyRoutes(new EnhancedApiKeyRepository(db), tenantRepo, new AuditLogRepository(db)));
  app.use('/api/webhooks', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createWebhookRoutes(webhookRepo, new WebhookDeliveryRepository(db), new AuditLogRepository(db)));
  app.use('/api/team', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createTeamRoutes(teamRepo, invitationRepo, new ActivityRepository(db), tenantRepo, userRepo));
  app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo, { primaryDb: db } as any, userRepo));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('pre-hijack persistence purge on claim', () => {
  it('Google claim of an unverified account purges planted keys/members/invites/webhooks', async () => {
    const squatter = userRepo.create({ email: 'victim-google@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Squatted Co', ownerId: squatter.id });
    const planted = plantPersistence(squatter.id, tenant.id);

    const res = await googleClaim('victim-google@company.com', 'google-sub-victim-google');
    expect(res.status).toBe(302);
    expect(userRepo.findByEmail('victim-google@company.com')!.emailVerified).toBe(true);
    expectPurged(tenant.id, planted);
  });

  it('password-reset claim of an unverified account purges persistence and marks email verified', async () => {
    const squatter = userRepo.create({
      email: 'victim-reset@company.com', password: 'attacker-chosen-1', name: 'Squatter',
      verificationToken: 'verify-token-reset', verificationTokenExpiry: new Date(Date.now() + 86400000).toISOString(),
    } as any);
    const tenant = tenantRepo.create({ name: 'Squatted Reset Co', ownerId: squatter.id });
    const planted = plantPersistence(squatter.id, tenant.id);
    userRepo.update(squatter.id, {
      resetToken: 'reset-token-victim', resetTokenExpiry: new Date(Date.now() + 3600000).toISOString(),
    } as any);

    const res = await request('/api/auth/reset-password', { method: 'POST', body: { token: 'reset-token-victim', password: 'victim-new-pass-1' } });
    expect(res.status).toBe(200);
    const after = userRepo.findByEmail('victim-reset@company.com')!;
    // The reset link went to the mailbox: ownership is proven.
    expect(after.emailVerified).toBe(true);
    expectPurged(tenant.id, planted);
  });

  it('Google sign-in to an already-verified account does NOT purge legit persistence', async () => {
    const owner = userRepo.create({ email: 'legit-google@company.com', password: 'password123', name: 'Legit' });
    userRepo.update(owner.id, { emailVerified: true });
    const tenant = tenantRepo.create({ name: 'Legit Co', ownerId: owner.id });
    const planted = plantPersistence(owner.id, tenant.id);

    const res = await googleClaim('legit-google@company.com', 'google-sub-legit');
    expect(res.status).toBe(302);
    expect(apiKeyRepo.findByTenant(tenant.id)).toHaveLength(1);
    expect(teamRepo.findByTenant(tenant.id).filter((m) => m.userId === planted.accomplice.id)).toHaveLength(1);
    expect(invitationRepo.listByTenant(tenant.id, 'pending')).toHaveLength(1);
    expect(webhookRepo.listByTenant(tenant.id)[0].isActive).toBe(true);
  });

  it('password reset of an already-verified account does NOT purge legit persistence', async () => {
    const owner = userRepo.create({ email: 'legit-reset@company.com', password: 'password123', name: 'Legit' });
    userRepo.update(owner.id, {
      emailVerified: true,
      resetToken: 'reset-token-legit', resetTokenExpiry: new Date(Date.now() + 3600000).toISOString(),
    } as any);
    const tenant = tenantRepo.create({ name: 'Legit Reset Co', ownerId: owner.id });
    plantPersistence(owner.id, tenant.id);

    const res = await request('/api/auth/reset-password', { method: 'POST', body: { token: 'reset-token-legit', password: 'legit-new-pass-1' } });
    expect(res.status).toBe(200);
    expect(apiKeyRepo.findByTenant(tenant.id)).toHaveLength(1);
    expect(webhookRepo.listByTenant(tenant.id)[0].isActive).toBe(true);
  });
});

describe('unverified accounts cannot create persistence', () => {
  function tokenFor(user: { id: string; email: string; name: string }, tenantId: string) {
    return generateToken({ sub: user.id, email: user.email, name: user.name, tenantId, role: 'owner', tv: 0 } as any, JWT_SECRET);
  }

  it('blocks API-key creation, webhook creation and team invite until verified; cleanup deletes still work', async () => {
    const squatter = userRepo.create({ email: 'unverified@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Unverified Co', ownerId: squatter.id });
    const token = tokenFor(squatter, tenant.id);

    const keyRes = await request('/api/api-keys', { method: 'POST', token, body: { label: 'k', role: 'admin' } });
    expect(keyRes.status).toBe(403);
    expect(keyRes.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(apiKeyRepo.findByTenant(tenant.id)).toHaveLength(0);

    const hookRes = await request('/api/webhooks', { method: 'POST', token, body: { url: 'https://evil.example/hook', events: ['lead.captured'] } });
    expect(hookRes.status).toBe(403);
    expect(webhookRepo.listByTenant(tenant.id)).toHaveLength(0);

    const inviteRes = await request('/api/team/invite', { method: 'POST', token, body: { email: 'accomplice2@evil.example', role: 'admin' } });
    expect(inviteRes.status).toBe(403);
    expect(invitationRepo.listByTenant(tenant.id, 'pending')).toHaveLength(0);

    const targetRes = await request('/api/widget/config', { method: 'PUT', token, body: { slackWebhookUrl: 'https://hooks.slack.com/services/attacker' } });
    expect(targetRes.status).toBe(403);
    expect(targetRes.body.code).toBe('EMAIL_NOT_VERIFIED');
    // Branding fields stay open for onboarding.
    const brandRes = await request('/api/widget/config', { method: 'PUT', token, body: { greeting: 'Hello' } });
    expect(brandRes.status).toBe(200);

    // Reads and cleanup are not blocked.
    const listRes = await request('/api/api-keys', { token });
    expect(listRes.status).toBe(200);
    const planted = plantPersistence(squatter.id, tenant.id);
    const delRes = await request(`/api/api-keys/${planted.keyRecord.id}`, { method: 'DELETE', token });
    expect(delRes.status).toBe(200);
  });

  it('verified owner can still create an API key', async () => {
    const owner = userRepo.create({ email: 'verified@company.com', password: 'password123', name: 'Verified' });
    userRepo.update(owner.id, { emailVerified: true });
    const tenant = tenantRepo.create({ name: 'Verified Co', ownerId: owner.id });
    const token = tokenFor(owner, tenant.id);
    const res = await request('/api/api-keys', { method: 'POST', token, body: { label: 'legit', role: 'admin' } });
    expect(res.status).toBe(201);
  });
});
