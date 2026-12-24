/**
 * security45: the email-verification link is the third mailbox-owner
 * claim path, and it was the only one without pre-hijack handling.
 *
 * Google claim and password-reset claim of a still-unverified account
 * purge planted persistence (API keys, accomplice member, pending
 * invites, exfil webhooks, notification targets) and revoke sessions,
 * because the unverified account may be a squatter pre-registering the
 * victim's email. POST /verify-email only flipped emailVerified: a
 * victim clicking the verification link laundered the squat into a
 * verified account — planted persistence and live squatter sessions
 * survived, and every later claim then saw a "verified" account and
 * skipped the purge forever.
 *
 * Fix: verify-email runs the same purge + refresh revoke + token
 * version bump as the other claim paths (password is kept: the legit
 * signup -> verify -> login flow must not break; a squatter password
 * is handled by the reset/Google claim paths). Fail closed on purge
 * error, restoring the unverified flag so a retry re-runs the purge.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, ApiKeyRepository, TeamMemberRepository,
  InvitationRepository, WebhookRepository, hashToken,
} from '@conversation-engine/saas-core';
import { createVerifyRoutes } from '../routes/auth-verify';
import type { PrehijackPurgeDeps } from '../services/prehijack-purge';

const JWT_SECRET = 'security45-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let refreshTokenRepo: RefreshTokenRepository;
let apiKeyRepo: ApiKeyRepository;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let webhookRepo: WebhookRepository;
let widgetConfigRepo: WidgetConfigRepository;
let server: any;
let base: string;

async function post(path: string, body: any) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  refreshTokenRepo = new RefreshTokenRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);
  webhookRepo = new WebhookRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  const prehijackDeps: PrehijackPurgeDeps = {
    tenantRepo, apiKeyRepo, teamMemberRepo: teamRepo,
    invitationRepo, webhookRepo, widgetConfigRepo,
  };

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createVerifyRoutes(userRepo, JWT_SECRET, refreshTokenRepo, prehijackDeps));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}, 120_000);

afterAll(() => server?.close());

describe('security45 verify-email pre-hijack claim', () => {
  it('verifying a squatted unverified account purges planted persistence and revokes sessions', async () => {
    const squatter = userRepo.create({ email: 'victim45@test.com', password: 'password123', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Squatted45', ownerId: squatter.id });
    userRepo.update(squatter.id, {
      verificationToken: 'verify-token-45',
      verificationTokenExpiry: new Date(Date.now() + 86400000).toISOString(),
    });

    // Planted persistence (legacy/pre-gate rows) + live squatter session.
    const { record: keyRecord } = apiKeyRepo.create(tenant.id, 'attacker-key', 'admin', squatter.id);
    const accomplice = userRepo.create({ email: 'accomplice45@evil.example', password: 'password123', name: 'Accomplice' });
    teamRepo.add(tenant.id, accomplice.id, accomplice.email, 'Accomplice', 'admin', squatter.id);
    invitationRepo.create(
      tenant.id, 'second45@evil.example', 'admin', squatter.id, 'Squatter',
      'invite-token-45', new Date(Date.now() + 7 * 86400000).toISOString(),
    );
    webhookRepo.create(tenant.id, 'https://evil.example/hook', ['lead.captured'] as any, 'whsec-attacker');
    widgetConfigRepo.upsert(tenant.id, {
      companyName: 'Squatted45', notificationEmail: 'attacker@evil.example',
      slackWebhookUrl: 'https://hooks.slack.com/services/attacker',
      customWebhookUrl: 'https://evil.example/leads', alertEmails: 'attacker@evil.example',
    } as any);
    tenantRepo.update(tenant.id, { notificationEmail: 'attacker@evil.example' });
    refreshTokenRepo.create(squatter.id, 'squatter-refresh-45', new Date(Date.now() + 86400000).toISOString());
    const tvBefore = userRepo.findById(squatter.id)!.tokenVersion ?? 0;

    const res = await post('/api/auth/verify-email', { token: 'verify-token-45' });
    expect(res.status).toBe(200);

    const after = userRepo.findById(squatter.id)!;
    expect(after.emailVerified).toBe(true);
    // Planted persistence purged, same as Google/reset claim.
    expect(apiKeyRepo.findByTenant(tenant.id)).toHaveLength(0);
    expect(apiKeyRepo.findByPrefix(keyRecord.keyPrefix)).toBeNull();
    expect(teamRepo.findByTenant(tenant.id).filter((m) => m.userId === accomplice.id)).toHaveLength(0);
    expect(invitationRepo.listByTenant(tenant.id, 'pending')).toHaveLength(0);
    expect(webhookRepo.listByTenant(tenant.id).every((w) => !w.isActive)).toBe(true);
    const cfg = widgetConfigRepo.get(tenant.id)!;
    expect(cfg.notificationEmail).toBeUndefined();
    expect(cfg.slackWebhookUrl).toBeUndefined();
    expect(cfg.customWebhookUrl).toBeUndefined();
    expect(tenantRepo.findById(tenant.id)!.notificationEmail).not.toBe('attacker@evil.example');
    // Live squatter sessions die: refresh revoked, access JWTs version-bumped.
    expect(refreshTokenRepo.findByTokenHash(hashToken('squatter-refresh-45'))).toBeFalsy();
    expect(after.tokenVersion ?? 0).toBeGreaterThan(tvBefore);
  }, 120_000);

  it('legit unverified signup still verifies cleanly with nothing planted', async () => {
    const user = userRepo.create({ email: 'legit45@test.com', password: 'password123', name: 'Legit' });
    tenantRepo.create({ name: 'Legit45', ownerId: user.id });
    userRepo.update(user.id, {
      verificationToken: 'verify-token-legit45',
      verificationTokenExpiry: new Date(Date.now() + 86400000).toISOString(),
    });
    const res = await post('/api/auth/verify-email', { token: 'verify-token-legit45' });
    expect(res.status).toBe(200);
    expect(userRepo.findById(user.id)!.emailVerified).toBe(true);
  }, 120_000);
});
