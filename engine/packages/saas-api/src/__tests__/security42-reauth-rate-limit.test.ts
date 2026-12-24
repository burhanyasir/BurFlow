/**
 * security42: re-authentication password guessing had no per-account
 * rate limit. Login is capped per IP+account and per account, but the
 * endpoints a stolen 7-day JWT must re-authenticate against —
 * PUT /api/auth/password, DELETE /api/account, DELETE /api/tenants/:id,
 * POST /api/team/transfer — accepted unlimited current-password
 * guesses (only the global 100/min/IP budget, which rotating IPs
 * bypass), each burning a bcrypt compare. That defeats the reauth
 * barrier for weak passwords and is a CPU-amplification surface.
 * Fix: one shared per-user reauth bucket (10 / 15 min) across all
 * four endpoints, keyed by the authenticated user so IP rotation
 * does not reset it and other users are unaffected.
 *
 * Also: api-keys adminOnly kept the JWT-claimed role when the DB role
 * lookup threw (fail-open), unlike middleware/roles + team which
 * fail closed to viewer. A demoted/removed member whose lookup
 * errors must not keep admin on paper.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAccountRoutes } from '../routes/account';
import { createTenantRoutes } from '../routes/tenants';
import { createTeamRoutes } from '../routes/team';
import { createAuthRoutes } from '../routes/auth';
import { createApiKeyRoutes } from '../routes/api-keys';

const JWT_SECRET = '<redacted>';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let server: any;
let base: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

function tokenFor(user: any, tenantId: string, role = 'owner') {
  return generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId, role, tv: user.tokenVersion ?? 0 },
    JWT_SECRET,
  );
}

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant, token: tokenFor(user, tenant.id) };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const teamRepo = new TeamMemberRepository(db);

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  app.use('/api/account', auth, createAccountRoutes(userRepo, tenantRepo, { knowledgeDb: db }));
  app.use('/api/tenants', auth, tenantGuard, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { knowledgeDb: db }));
  app.use('/api/team', auth, tenantGuard, createTeamRoutes(
    teamRepo, new InvitationRepository(db), new ActivityRepository(db), tenantRepo, userRepo,
  ));
  // API keys with a tenant repo whose role lookup throws (DB error):
  // the gate must fail closed, not keep the claimed owner role.
  const throwingTenantRepo = {
    roleForUser: () => { throw new Error('db down'); },
    findById: () => null,
  } as any;
  const stubKeyRepo = { findByTenant: () => [] } as any;
  app.use('/api/api-keys', auth, createApiKeyRoutes(stubKeyRepo, throwingTenantRepo));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}, 120_000);

afterAll(() => server?.close());

describe('security42 reauth rate limit', () => {
  it('password-change guessing is capped per user; correct password after cap still 429 and unchanged', async () => {
    const { user, token } = makeUser('reauth-a@test.com');
    for (let i = 0; i < 10; i++) {
      const res = await request('PUT', '/api/auth/password',
        { currentPassword: `guess-${i}`, newPassword: 'newpassword123' }, token);
      expect(res.status).toBe(401);
    }
    const capped = await request('PUT', '/api/auth/password',
      { currentPassword: 'guess-11', newPassword: 'newpassword123' }, token);
    expect(capped.status).toBe(429);
    const correctButCapped = await request('PUT', '/api/auth/password',
      { currentPassword: 'password123', newPassword: 'newpassword123' }, token);
    expect(correctButCapped.status).toBe(429);
    expect(userRepo.findById(user.id)).not.toBeNull();
  }, 120_000);

  it('bucket is shared across account-delete, tenant-delete and password-change', async () => {
    const { tenant, token } = makeUser('reauth-b@test.com');
    for (let i = 0; i < 5; i++) {
      expect((await request('DELETE', '/api/account', { password: `guess-${i}` }, token)).status).toBe(400);
    }
    for (let i = 0; i < 5; i++) {
      expect((await request('DELETE', `/api/tenants/${tenant.id}`, { password: `guess-${i}` }, token)).status).toBe(400);
    }
    // 11th reauth attempt on a third endpoint hits the same bucket.
    const capped = await request('PUT', '/api/auth/password',
      { currentPassword: 'password123', newPassword: 'newpassword123' }, token);
    expect(capped.status).toBe(429);
    expect(tenantRepo.findById(tenant.id)).not.toBeNull();
  }, 120_000);

  it('other users are unaffected and a normal password change still works', async () => {
    const { token } = makeUser('reauth-c@test.com');
    const wrong = await request('PUT', '/api/auth/password',
      { currentPassword: 'nope-nope', newPassword: 'newpassword123' }, token);
    expect(wrong.status).toBe(401);
    const ok = await request('PUT', '/api/auth/password',
      { currentPassword: 'password123', newPassword: 'newpassword123' }, token);
    expect(ok.status).toBe(200);
  }, 120_000);

  it('api-keys admin gate fails closed when the DB role lookup throws', async () => {
    const { token } = makeUser('reauth-d@test.com');
    const res = await request('GET', '/api/api-keys', undefined, token);
    expect(res.status).toBe(403);
  }, 120_000);
});
