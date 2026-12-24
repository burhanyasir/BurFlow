/**
 * hunt2153: security45 fail-closed path consumes the verification
 * token it claims to make retryable.
 *
 * POST /verify-email nulls verificationToken/Expiry in the same
 * update that flips emailVerified, then runs the pre-hijack purge.
 * On purge error it restores emailVerified=false "so a retry
 * re-runs the purge" — but the token is already gone, so the
 * mailbox owner's retry with the same link gets
 * "Invalid or expired verification token" and the account stays
 * unverified until a fresh resend (which the 500 response never
 * tells them to request). The fail-closed restore must put the
 * token + expiry back so the same link can retry the purge.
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

const JWT_SECRET = 'hunt2153-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let server: any;
let base: string;
let purgeFailuresLeft = 1;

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
  const refreshTokenRepo = new RefreshTokenRepository(db);
  // Flaky purge: first claim attempt throws (transient DB error),
  // the retry delegates to the real repos and succeeds.
  const flakyTenantRepo = Object.create(tenantRepo);
  flakyTenantRepo.findByOwner = (ownerId: string) => {
    if (purgeFailuresLeft > 0) {
      purgeFailuresLeft -= 1;
      throw new Error('transient purge failure (hunt2153)');
    }
    return tenantRepo.findByOwner(ownerId);
  };
  const prehijackDeps: PrehijackPurgeDeps = {
    tenantRepo: flakyTenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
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

describe('hunt2153 verify-email purge-failure retry', () => {
  it('same verification link can retry after a transient purge failure', async () => {
    const user = userRepo.create({ email: 'retry2153@test.com', password: 'password123', name: 'Retry' });
    tenantRepo.create({ name: 'Retry2153', ownerId: user.id });
    const expiry = new Date(Date.now() + 86400000).toISOString();
    userRepo.update(user.id, {
      verificationToken: 'verify-token-2153',
      verificationTokenExpiry: expiry,
    });

    const first = await post('/api/auth/verify-email', { token: 'verify-token-2153' });
    expect(first.status).toBe(500);
    // Fail closed: still unverified, and the link must still work.
    const mid = userRepo.findById(user.id)!;
    expect(mid.emailVerified).toBe(false);
    expect(mid.verificationToken).toBe(hashToken('verify-token-2153'));
    expect(mid.verificationTokenExpiry).toBe(expiry);

    const retry = await post('/api/auth/verify-email', { token: 'verify-token-2153' });
    expect(retry.status).toBe(200);
    const after = userRepo.findById(user.id)!;
    expect(after.emailVerified).toBe(true);
    expect(after.verificationToken).toBeFalsy();
  }, 120_000);
});
