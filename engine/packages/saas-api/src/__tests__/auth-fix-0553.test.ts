/**
 * Auth P1+P2 fix batch (2026-12-19 05:53 hunt):
 * - account/workspace deletion + ownership transfer re-authentication
 *   (password required when a usable password exists; typed email only
 *   for provably password-less sentinel accounts)
 * - per-account login rate-limit bucket (rotating IPs share it)
 * - refresh tenant hint + password-change workspace preservation
 * - idempotent deterministic first-workspace provisioning
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  generateToken, comparePassword, hasUsablePassword, unusablePasswordHash,
  NO_PASSWORD_HASH_PREFIX,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAccountRoutes } from '../routes/account';
import { createTenantRoutes } from '../routes/tenants';
import { createTeamRoutes } from '../routes/team';
import { createAuthRoutes } from '../routes/auth';
import { createRateLimit, loginEmailKey, loginIpEmailKey, hasEmailBody } from '../middleware/rate-limit';

const JWT_SECRET = 'auth-fix-0553-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let teamRepo: TeamMemberRepository;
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

function decode(token: string): any {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  app.use('/api/account', auth, createAccountRoutes(userRepo, tenantRepo, { knowledgeDb: db }));
  app.use('/api/tenants', auth, tenantGuard, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { knowledgeDb: db }));
  app.use('/api/team', auth, tenantGuard, createTeamRoutes(
    teamRepo, new InvitationRepository(db), new ActivityRepository(db), tenantRepo, userRepo,
  ));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('no-password sentinel', () => {
  it('is distinguishable from a usable password and never matches', () => {
    const sentinel = unusablePasswordHash();
    expect(sentinel.startsWith(NO_PASSWORD_HASH_PREFIX)).toBe(true);
    expect(hasUsablePassword(sentinel)).toBe(false);
    expect(comparePassword('anything', sentinel)).toBe(false);
    expect(hasUsablePassword('$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ012')).toBe(true);
    expect(hasUsablePassword('not-a-hash')).toBe(false);
    expect(hasUsablePassword(null)).toBe(false);
  });
});

describe('account deletion re-authentication', () => {
  it('password account: typed email and wrong password rejected, correct password deletes', async () => {
    const user = userRepo.create({ email: 'del-pw@test.com', password: 'password123', name: 'Del Pw' });
    const tenant = tenantRepo.create({ name: 'Del Pw Co', ownerId: user.id });
    const token = tokenFor(user, tenant.id);

    expect((await request('DELETE', '/api/account', { confirmEmail: 'del-pw@test.com' }, token)).status).toBe(400);
    expect((await request('DELETE', '/api/account', { password: 'wrong-password' }, token)).status).toBe(400);
    expect(userRepo.findById(user.id)).not.toBeNull();

    const ok = await request('DELETE', '/api/account', { password: 'password123' }, token);
    expect(ok.status).toBe(200);
    expect(userRepo.findById(user.id)).toBeNull();
  });

  it('sentinel (Google, no password) account: typed email confirms', async () => {
    const user = userRepo.create({ email: 'del-google@test.com', password: 'discarded-random', name: 'Del Google' });
    userRepo.update(user.id, { passwordHash: unusablePasswordHash(), googleSub: 'sub-del-google', emailVerified: true });
    const tenant = tenantRepo.create({ name: 'Del Google Co', ownerId: user.id });
    const token = tokenFor(user, tenant.id);

    expect((await request('DELETE', '/api/account', { confirmEmail: 'other@test.com' }, token)).status).toBe(400);
    const ok = await request('DELETE', '/api/account', { confirmEmail: 'Del-Google@Test.com' }, token);
    expect(ok.status).toBe(200);
    expect(userRepo.findById(user.id)).toBeNull();
  });
});

describe('workspace deletion + ownership transfer re-authentication', () => {
  it('workspace delete requires the owner password', async () => {
    const user = userRepo.create({ email: 'ws-del@test.com', password: 'password123', name: 'Ws Del' });
    const tenant = tenantRepo.create({ name: 'Ws Del Co', ownerId: user.id });
    const token = tokenFor(user, tenant.id);

    expect((await request('DELETE', `/api/tenants/${tenant.id}`, {}, token)).status).toBe(400);
    expect((await request('DELETE', `/api/tenants/${tenant.id}`, { confirmEmail: 'ws-del@test.com' }, token)).status).toBe(400);
    expect(tenantRepo.findById(tenant.id)).not.toBeNull();

    expect((await request('DELETE', `/api/tenants/${tenant.id}`, { password: 'password123' }, token)).status).toBe(200);
    expect(tenantRepo.findById(tenant.id)).toBeNull();
  });

  it('ownership transfer requires the owner password', async () => {
    const owner = userRepo.create({ email: 'xfer-owner@test.com', password: 'password123', name: 'Xfer Owner' });
    const tenant = tenantRepo.create({ name: 'Xfer Co', ownerId: owner.id });
    const member = userRepo.create({ email: 'xfer-member@test.com', password: 'password123', name: 'Xfer Member' });
    teamRepo.add(tenant.id, member.id, member.email, member.name, 'admin', owner.id);
    const token = tokenFor(owner, tenant.id);

    expect((await request('POST', '/api/team/transfer', { userId: member.id }, token)).status).toBe(400);
    expect((await request('POST', '/api/team/transfer', { userId: member.id, confirmEmail: 'xfer-owner@test.com' }, token)).status).toBe(400);
    expect(tenantRepo.findById(tenant.id)!.ownerId).toBe(owner.id);

    const ok = await request('POST', '/api/team/transfer', { userId: member.id, password: 'password123' }, token);
    expect(ok.status).toBe(200);
    expect(tenantRepo.findById(tenant.id)!.ownerId).toBe(member.id);
  });
});

describe('refresh hint + password-change workspace preservation', () => {
  it('refresh honours a membership-verified tenant hint, ignores a foreign one', async () => {
    const signup = await request('POST', '/api/auth/signup', {
      email: 'refresh-hint@test.com', password: 'password123', name: 'Hint', companyName: 'Hint Co',
    });
    expect(signup.status).toBe(201);
    const userId = signup.body.user.id;
    const ownTenantId = signup.body.tenant.id;

    const otherOwner = userRepo.create({ email: 'hint-other@test.com', password: 'password123', name: 'Other' });
    const memberTenant = tenantRepo.create({ name: 'Member Co', ownerId: otherOwner.id });
    teamRepo.add(memberTenant.id, userId, 'refresh-hint@test.com', 'Hint', 'admin', otherOwner.id);

    const hinted = await request('POST', '/api/auth/refresh', {
      refreshToken: signup.body.refreshToken, tenantId: memberTenant.id,
    });
    expect(hinted.status).toBe(200);
    expect(decode(hinted.body.token).tenantId).toBe(memberTenant.id);
    expect(decode(hinted.body.token).role).toBe('admin');

    const foreign = tenantRepo.create({ name: 'Foreign Co', ownerId: otherOwner.id });
    const ignored = await request('POST', '/api/auth/refresh', {
      refreshToken: hinted.body.refreshToken, tenantId: foreign.id,
    });
    expect(ignored.status).toBe(200);
    expect(decode(ignored.body.token).tenantId).toBe(ownTenantId);
    expect(decode(ignored.body.token).role).toBe('owner');
  });

  it('password change keeps the current (member) workspace', async () => {
    const user = userRepo.create({ email: 'pw-keep@test.com', password: 'password123', name: 'Pw Keep' });
    const own = tenantRepo.create({ name: 'Pw Keep Own', ownerId: user.id });
    const otherOwner = userRepo.create({ email: 'pw-keep-other@test.com', password: 'password123', name: 'Other2' });
    const memberTenant = tenantRepo.create({ name: 'Pw Keep Member', ownerId: otherOwner.id });
    teamRepo.add(memberTenant.id, user.id, user.email, user.name, 'viewer', otherOwner.id);
    expect(own.id).not.toBe(memberTenant.id);

    const token = tokenFor(user, memberTenant.id, 'viewer');
    const res = await request('PUT', '/api/auth/password', {
      currentPassword: 'password123', newPassword: 'newpassword456',
    }, token);
    expect(res.status).toBe(200);
    expect(decode(res.body.token).tenantId).toBe(memberTenant.id);
    expect(decode(res.body.token).role).toBe('viewer');
  });
});

describe('per-account login rate-limit bucket', () => {
  function runLimiter(limiter: any, req: any): number {
    let status = 200;
    const res: any = {
      setHeader: () => {},
      status: (code: number) => { status = code; return res; },
      json: () => res,
    };
    limiter(req, res, () => {});
    return status;
  }

  it('email-only bucket is shared across rotating IPs; IP+email bucket is not', () => {
    const emailBucket = createRateLimit({
      windowMs: 900000, max: 3, keyFn: loginEmailKey('login'), skip: (req: any) => !hasEmailBody(req),
    });
    for (let i = 0; i < 3; i++) {
      expect(runLimiter(emailBucket, { ip: `10.0.0.${i}`, body: { email: 'Victim@Test.com' } })).toBe(200);
    }
    // Fourth attempt from yet another IP: capped by the account bucket.
    expect(runLimiter(emailBucket, { ip: '10.0.0.99', body: { email: 'victim@test.com' } })).toBe(429);
    // A different account is unaffected; missing email is skipped.
    expect(runLimiter(emailBucket, { ip: '10.0.0.99', body: { email: 'someone@test.com' } })).toBe(200);
    expect(runLimiter(emailBucket, { ip: '10.0.0.99', body: {} })).toBe(200);

    const ipBucket = createRateLimit({ windowMs: 900000, max: 1, keyFn: loginIpEmailKey });
    expect(runLimiter(ipBucket, { ip: '1.1.1.1', body: { email: 'a@test.com' } })).toBe(200);
    expect(runLimiter(ipBucket, { ip: '2.2.2.2', body: { email: 'a@test.com' } })).toBe(200);
    expect(runLimiter(ipBucket, { ip: '1.1.1.1', body: { email: 'a@test.com' } })).toBe(429);
  });
});

describe('idempotent first-workspace provisioning', () => {
  it('concurrent-style duplicate create adopts the winner row', () => {
    const user = userRepo.create({ email: 'idem@test.com', password: 'password123', name: 'Idem' });
    const id = `tenant-${user.id.replace(/-/g, '')}`;
    const first = tenantRepo.createIdempotent({ id, name: "Idem's Organization", ownerId: user.id, notificationEmail: user.email });
    const second = tenantRepo.createIdempotent({ id, name: "Idem's Organization", ownerId: user.id, notificationEmail: user.email });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.tenant.id).toBe(first.tenant.id);
    expect(tenantRepo.findByOwner(user.id)).toHaveLength(1);
  });
});
