import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createOwnerAuthRoutes } from '../routes/owner-auth';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { createBillingRoutes } from '../routes/billing';
import {
  effectiveRole, effectiveRoleAsync, adminOrOwner, ownerOnly, staffOrAbove,
} from '../middleware/roles';
import { UserRepository, hashPassword } from '@conversation-engine/saas-core';

// Latency sup-1832: 1553 moved the dashboard auth chain, 1632 the
// API-key chain and 1753 the subscription/support/widget manual-JWT
// gates onto the async pool. The same sync-bridge class remained in:
//   - owner-auth manual JWT gate: GET /me userRepo.findById and
//     POST /login userRepo.findByEmail (no async twin existed)
//   - owner-admin ownerOnly gate: userRepo.findById on every
//     /api/owner/* request (plan-override included)
//   - middleware/roles effectiveRole whenever a caller passes a
//     TenantRepository (admin, admin-activation, agency, billing
//     gates + billing /current direct calls, copilot-autopilot,
//     onboarding, knowledge-quality ownerGate). No-arg gates read
//     only the claim tenantGuard already refreshed async (1553) —
//     no DB, untouched.
// Async twins: verbatim SQL, same freshness (no cache added —
// revocation/demotion still next-request), exact sync fallback when
// no pool / no twin is wired, identical statuses/codes/order,
// fail-closed viewer on role-lookup error exactly like the sync path.

const SECRET = 'lat1832-secret';
const OWNER_EMAIL = 'platform-owner-1832@test.com';
const OWNER_PASS = 'owner-pass-1832';
const TENANT_ID = 'tenant-1832';
const OTHER_TENANT_ID = 'tenant-other-1832';
const USER_ID = 'user-1832';
const fakeAsyncDb = { dialect: 'postgres' } as any;
// Computed once: bcrypt per fixture made the suite load-sensitive.
const OWNER_HASH = hashPassword(OWNER_PASS);
const ACCOUNT_HASH = hashPassword('account-pass-1832');
const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };

const ownerToken = (tv = 3, extra: Record<string, any> = {}) => jwt.sign(
  { sub: USER_ID, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv, ...extra },
  SECRET, { algorithm: 'HS256' });

function request(app: express.Express, method: string, path: string, body?: any, token?: string) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; text: string }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* text body */ }
          resolve({ status: res.statusCode, body: parsed, text: data });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

/** Sync-forbidden user repo whose async twins answer from fixtures. */
function asyncUserRepo(opts: { tv?: number; user?: any; failAsync?: boolean } = {}) {
  const calls: string[] = [];
  const user = opts.user === undefined
    ? {
        id: USER_ID, email: OWNER_EMAIL, name: 'Owner', tokenVersion: opts.tv ?? 3,
        emailVerified: true, passwordHash: ACCOUNT_HASH,
      }
    : opts.user;
  const repo = {
    findById: boom('userRepo.findById'),
    findByEmail: boom('userRepo.findByEmail'),
    findByIdAsync: async (_db: any, id: string) => {
      calls.push(`user.findByIdAsync:${id}`);
      if (opts.failAsync) throw new Error('pool down');
      return user && id === USER_ID ? user : null;
    },
    findByEmailAsync: async (_db: any, email: string) => {
      calls.push(`user.findByEmailAsync:${email}`);
      if (opts.failAsync) throw new Error('pool down');
      return user && email === OWNER_EMAIL ? user : null;
    },
  } as any;
  return { repo, calls };
}

function ownerAuthApp(opts: Parameters<typeof asyncUserRepo>[0] & { asyncDb?: any } = {}) {
  const { repo, calls } = asyncUserRepo(opts);
  const app = express();
  app.use(express.json());
  app.use('/api/owner/auth', createOwnerAuthRoutes(
    repo, {} as any, SECRET, opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb));
  return { app, calls };
}

function ownerAdminApp(opts: Parameters<typeof asyncUserRepo>[0] & { asyncDb?: any } = {}) {
  const { repo, calls } = asyncUserRepo(opts);
  const db = { prepare: () => ({ get: () => ({ c: 2 }), all: () => [], run: () => ({ changes: 1 }) }) } as any;
  const app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    repo, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    SECRET, {} as any, db, db, undefined,
    opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb));
  return { app, calls };
}

/** Sync-forbidden tenant repo; role exists only in the caller's tenant. */
function asyncTenantRepo(opts: { role?: string | null; failAsync?: boolean } = {}) {
  const calls: string[] = [];
  const role = opts.role === undefined ? 'admin' : opts.role;
  const repo = {
    roleForUser: boom('tenantRepo.roleForUser'),
    roleForUserAsync: async (_db: any, tenantId: string, userId: string) => {
      calls.push(`tenant.roleForUserAsync:${tenantId}:${userId}`);
      if (opts.failAsync) throw new Error('pool down');
      return tenantId === TENANT_ID && userId === USER_ID ? role : null;
    },
  } as any;
  return { repo, calls };
}

function runGate(gate: any, req: any) {
  return new Promise<{ status: number | null; body: any; nexted: boolean; nextErr: any }>((resolve) => {
    const res: any = {
      statusCode: null as number | null,
      body: null as any,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { this.body = payload; resolve({ status: this.statusCode, body: payload, nexted: false, nextErr: null }); return this; },
    };
    const next = (err?: any) => resolve({ status: null, body: null, nexted: true, nextErr: err ?? null });
    Promise.resolve(gate(req, res, next)).catch((err) => resolve({ status: null, body: null, nexted: false, nextErr: err }));
  });
}

const memberReq = (extra: Record<string, any> = {}) => ({
  user: { sub: USER_ID, email: 'member1832@test.com', role: 'owner', tenantId: TENANT_ID },
  tenantId: TENANT_ID,
  headers: {},
  ...extra,
}) as any;

// HTTP tests get a generous timeout: the supervisor machine runs many
// teams at once and a 5s default flakes on load, not on assertions.
const itHttp = (name: string, fn: () => Promise<void>) => it(name, fn, 30_000);

describe('async owner-auth gate + roles effectiveRole (latency-1832)', () => {
  const prevEmail = process.env.OWNER_EMAIL;
  const prevPass = process.env.OWNER_PASSWORD;
  beforeAll(() => {
    process.env.OWNER_EMAIL = OWNER_EMAIL;
    process.env.OWNER_PASSWORD = OWNER_HASH;
    process.env.NODE_ENV = 'test';
  });
  afterAll(() => {
    if (prevEmail === undefined) delete process.env.OWNER_EMAIL; else process.env.OWNER_EMAIL = prevEmail;
    if (prevPass === undefined) delete process.env.OWNER_PASSWORD; else process.env.OWNER_PASSWORD = prevPass;
  });

  itHttp('owner-auth GET /me: user row via async pool, identity from DB row', async () => {
    const { app, calls } = ownerAuthApp();
    const ok = await request(app, 'GET', '/api/owner/auth/me', undefined, ownerToken());
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ id: USER_ID, email: OWNER_EMAIL, name: 'Owner' });
    expect(calls).toEqual([`user.findByIdAsync:${USER_ID}`]);
  });

  itHttp('owner-auth GET /me: revoked/deleted 401 SESSION_REVOKED, panel/email 403, invalid 401', async () => {
    const { app } = ownerAuthApp({ tv: 9 });
    const revoked = await request(app, 'GET', '/api/owner/auth/me', undefined, ownerToken(3));
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({ error: 'Session revoked', code: 'SESSION_REVOKED' });

    const { app: deletedApp } = ownerAuthApp({ user: null });
    const deleted = await request(deletedApp, 'GET', '/api/owner/auth/me', undefined, ownerToken());
    expect(deleted.status).toBe(401);
    expect(deleted.body.code).toBe('SESSION_REVOKED');

    const { app: app2, calls } = ownerAuthApp();
    const noPanel = jwt.sign(
      { sub: USER_ID, email: OWNER_EMAIL, role: 'owner', tenantId: TENANT_ID, tv: 3 },
      SECRET, { algorithm: 'HS256' });
    expect((await request(app2, 'GET', '/api/owner/auth/me', undefined, noPanel)).status).toBe(403);
    const impostor = ownerToken(3, { email: 'impostor@test.com' });
    expect((await request(app2, 'GET', '/api/owner/auth/me', undefined, impostor)).status).toBe(403);
    // Claim checks run before any DB read, exactly like the sync gate.
    expect(calls).toEqual([]);
    expect((await request(app2, 'GET', '/api/owner/auth/me', undefined, 'not-a-token')).body)
      .toEqual({ error: 'Invalid token' });
    expect((await request(app2, 'GET', '/api/owner/auth/me')).status).toBe(401);
    const expired = jwt.sign(
      { sub: USER_ID, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: 3 },
      SECRET, { algorithm: 'HS256', expiresIn: -10 });
    expect((await request(app2, 'GET', '/api/owner/auth/me', undefined, expired)).status).toBe(401);
  });

  itHttp('owner-auth GET /me: async pool error keeps exact old verdict (401 Invalid token)', async () => {
    const { app } = ownerAuthApp({ failAsync: true });
    const res = await request(app, 'GET', '/api/owner/auth/me', undefined, ownerToken());
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid token' });
  });

  itHttp('owner-auth POST /login: user row via async pool, owner + account password paths', async () => {
    const { app, calls } = ownerAuthApp();
    const ok = await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: OWNER_PASS });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toEqual({ id: USER_ID, email: OWNER_EMAIL, name: 'Owner' });
    const payload = jwt.verify(ok.body.token, SECRET) as any;
    expect(payload).toMatchObject({ sub: USER_ID, role: 'owner', panel: 'owner', tv: 3 });
    expect(calls).toEqual([`user.findByEmailAsync:${OWNER_EMAIL}`]);

    const account = await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: 'account-pass-1832' });
    expect(account.status).toBe(200);

    const wrong = await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: 'wrong-pass' });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'Invalid credentials' });

    const wrongEmail = await request(app, 'POST', '/api/owner/auth/login',
      { email: 'someone@test.com', password: OWNER_PASS });
    // security-ops jan1: uniform 401 — a distinct 403 was an owner-mailbox oracle.
    expect(wrongEmail.status).toBe(401);
  });

  itHttp('owner-auth POST /login: unknown user 401, pool error 500 Login failed (exact old verdicts)', async () => {
    const { app } = ownerAuthApp({ user: null });
    const unknown = await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: OWNER_PASS });
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual({ error: 'Invalid credentials' });

    const { app: downApp } = ownerAuthApp({ failAsync: true });
    const down = await request(downApp, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: OWNER_PASS });
    expect(down.status).toBe(500);
    expect(down.body).toEqual({ error: 'Login failed' });
  });

  it('UserRepository.findByEmailAsync twin: verbatim SQL, normalised param, same mapRow', async () => {
    const repo = new UserRepository({} as any);
    const seen: Array<[string, any[]]> = [];
    const db = {
      dialect: 'postgres',
      get: async (sql: string, params: any[]) => {
        seen.push([sql, params]);
        return {
          id: USER_ID, email: OWNER_EMAIL, password_hash: 'h', name: 'Owner',
          email_verified: 1, token_version: 3,
        };
      },
    } as any;
    const found = await (repo as any).findByEmailAsync(db, '  Platform-Owner-1832@Test.com ');
    expect(found).toMatchObject({ id: USER_ID, email: OWNER_EMAIL, emailVerified: true, tokenVersion: 3 });
    expect(seen).toEqual([['SELECT * FROM users WHERE lower(email) = ?', [OWNER_EMAIL]]]);
  });

  itHttp('owner-admin ownerOnly gate: token-version via async pool on every owner route', async () => {
    const { app, calls } = ownerAdminApp();
    const ok = await request(app, 'GET', '/api/owner/platform-health', undefined, ownerToken());
    expect(ok.status).toBe(200);
    expect(ok.body.businesses).toBe(2);
    expect(calls).toEqual([`user.findByIdAsync:${USER_ID}`]);

    const { app: revokedApp } = ownerAdminApp({ tv: 9 });
    const revoked = await request(revokedApp, 'GET', '/api/owner/platform-health', undefined, ownerToken(3));
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({ error: 'Session revoked', code: 'SESSION_REVOKED' });

    const { app: app2, calls: calls2 } = ownerAdminApp();
    const impostor = ownerToken(3, { email: 'impostor@test.com' });
    expect((await request(app2, 'GET', '/api/owner/platform-health', undefined, impostor)).status).toBe(403);
    expect(calls2).toEqual([]);
    expect((await request(app2, 'GET', '/api/owner/platform-health')).status).toBe(401);
    expect((await request(app2, 'GET', '/api/owner/platform-health', undefined, 'not-a-token')).body)
      .toEqual({ error: 'Invalid or expired token' });

    const { app: downApp } = ownerAdminApp({ failAsync: true });
    const down = await request(downApp, 'GET', '/api/owner/platform-health', undefined, ownerToken());
    expect(down.status).toBe(401);
    expect(down.body).toEqual({ error: 'Invalid or expired token' });
  });

  it('roles gates: DB role via async pool wins over owner claim, demotion next-request', async () => {
    const { repo, calls } = asyncTenantRepo({ role: 'viewer' });
    const req = memberReq();
    const denied = await runGate(adminOrOwner(repo, fakeAsyncDb), req);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'Admin access required' });
    expect(req.user.role).toBe('viewer');
    expect(calls).toEqual([`tenant.roleForUserAsync:${TENANT_ID}:${USER_ID}`]);

    const { repo: adminRepo } = asyncTenantRepo({ role: 'admin' });
    const adminReq = memberReq();
    const allowed = await runGate(adminOrOwner(adminRepo, fakeAsyncDb), adminReq);
    expect(allowed.nexted).toBe(true);
    expect(adminReq.user.role).toBe('admin');
    // Admin is not owner: ownerOnly still 403 with its exact copy.
    const ownerDenied = await runGate(ownerOnly(adminRepo, fakeAsyncDb), memberReq());
    expect(ownerDenied.status).toBe(403);
    expect(ownerDenied.body).toEqual({ error: 'Owner access required' });

    const { repo: staffRepo } = asyncTenantRepo({ role: 'support_agent' });
    expect((await runGate(staffOrAbove(staffRepo, fakeAsyncDb), memberReq())).nexted).toBe(true);
    expect((await runGate(adminOrOwner(staffRepo, fakeAsyncDb), memberReq())).status).toBe(403);
  });

  it('roles gates: cross-tenant/no-membership viewer, pool error fail-closed viewer, no user 401', async () => {
    const { repo } = asyncTenantRepo({ role: 'admin' });
    const cross = memberReq({ tenantId: OTHER_TENANT_ID });
    cross.user.tenantId = OTHER_TENANT_ID;
    const crossRes = await runGate(adminOrOwner(repo, fakeAsyncDb), cross);
    expect(crossRes.status).toBe(403);
    expect(cross.user.role).toBe('viewer');

    const { repo: downRepo } = asyncTenantRepo({ failAsync: true });
    const downReq = memberReq();
    const down = await runGate(adminOrOwner(downRepo, fakeAsyncDb), downReq);
    expect(down.status).toBe(403);
    expect(down.nextErr).toBeNull();
    expect(downReq.user.role).toBe('viewer');

    const noUser = await runGate(adminOrOwner(repo, fakeAsyncDb), { headers: {} } as any);
    expect(noUser.status).toBe(401);
    expect(noUser.body).toEqual({ error: 'Authentication required' });
  });

  it('effectiveRoleAsync: owner panel bypass + claim-only paths never touch DB', async () => {
    const { repo, calls } = asyncTenantRepo();
    const panelReq = {
      user: { sub: USER_ID, email: OWNER_EMAIL, role: 'owner', panel: 'owner' },
      tenantId: TENANT_ID, headers: {},
    } as any;
    expect(await effectiveRoleAsync(panelReq, repo, fakeAsyncDb)).toBe('owner');
    expect((await runGate(adminOrOwner(repo, fakeAsyncDb), panelReq)).nexted).toBe(true);

    const noTenant = { user: { sub: USER_ID, role: 'admin' }, headers: {} } as any;
    expect(await effectiveRoleAsync(noTenant, repo, fakeAsyncDb)).toBe('admin');
    expect(await effectiveRoleAsync({ headers: {} } as any, repo, fakeAsyncDb)).toBe('');
    expect(await effectiveRoleAsync(memberReq(), undefined, fakeAsyncDb)).toBe('owner');
    expect(calls).toEqual([]);
  });

  itHttp('billing /current + payment-history: effectiveRole via async pool, ids admin-only', async () => {
    const build = (role: string) => {
      const { repo, calls } = asyncTenantRepo({ role });
      const subRepo = {
        findByTenant: () => ({
          plan: 'pro', status: 'active', paddleSubscriptionId: 'mem_1832',
          currentPeriodStart: null, currentPeriodEnd: null, trialEnd: null, cancelledAt: null,
        }),
      } as any;
      const app = express();
      app.use(express.json());
      app.use((req: any, _res: any, next: any) => {
        req.user = { sub: USER_ID, email: 'member1832@test.com', role: 'owner', tenantId: TENANT_ID };
        req.tenantId = TENANT_ID;
        next();
      });
      app.use('/api/billing', createBillingRoutes(
        subRepo, repo,
        { findByTenant: () => ({ invoices: [] }) } as any,
        { findByTenant: () => ({ payments: [] }) } as any,
        {} as any, {} as any,
        { getCurrentMonthConversations: () => 0 } as any,
        { countByStatus: () => ({ total: 0 }) } as any,
        fakeAsyncDb));
      return { app, calls };
    };

    const { app, calls } = build('admin');
    const current = await request(app, 'GET', '/api/billing/current');
    expect(current.status).toBe(200);
    expect(current.body.whopMembershipId).toBe('mem_1832');
    expect(current.body.paddleSubscriptionId).toBe('mem_1832');
    expect(calls).toEqual([`tenant.roleForUserAsync:${TENANT_ID}:${USER_ID}`]);
    expect((await request(app, 'GET', '/api/billing/payment-history')).status).toBe(200);

    const { app: viewerApp } = build('viewer');
    const viewerCurrent = await request(viewerApp, 'GET', '/api/billing/current');
    expect(viewerCurrent.status).toBe(200);
    expect(viewerCurrent.body.whopMembershipId).toBeNull();
    expect(viewerCurrent.body.paddleSubscriptionId).toBeNull();
    expect((await request(viewerApp, 'GET', '/api/billing/payment-history')).status).toBe(403);
  });

  itHttp('sync fallback unchanged when no asyncDb wired (owner-auth, owner-admin, roles, billing)', async () => {
    const calls: string[] = [];
    const user = {
      id: USER_ID, email: OWNER_EMAIL, name: 'Owner', tokenVersion: 3,
      emailVerified: true, passwordHash: ACCOUNT_HASH,
    };
    const userRepo = {
      findById: (id: string) => { calls.push('user.findById'); return id === USER_ID ? user : null; },
      findByEmail: (email: string) => { calls.push('user.findByEmail'); return email === OWNER_EMAIL ? user : null; },
    } as any;
    const tenantRepo = {
      roleForUser: () => { calls.push('tenant.roleForUser'); return 'admin'; },
    } as any;

    // Sync effectiveRole still exported and byte-identical in behaviour.
    expect(effectiveRole(memberReq(), tenantRepo)).toBe('admin');
    expect(await effectiveRoleAsync(memberReq(), tenantRepo, null)).toBe('admin');
    // Pool wired but repo has no twin: exact sync fallback, no crash.
    expect(await effectiveRoleAsync(memberReq(), tenantRepo, fakeAsyncDb)).toBe('admin');
    expect((await runGate(adminOrOwner(tenantRepo), memberReq())).nexted).toBe(true);

    const app = express();
    app.use(express.json());
    app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo, {} as any, SECRET));
    const db = { prepare: () => ({ get: () => ({ c: 2 }), all: () => [], run: () => ({ changes: 1 }) }) } as any;
    app.use('/api/owner', createOwnerAdminRoutes(
      userRepo, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      SECRET, {} as any, db, db));
    app.use((req: any, _res: any, next: any) => {
      req.user = { sub: USER_ID, role: 'owner', tenantId: TENANT_ID };
      req.tenantId = TENANT_ID;
      next();
    });
    app.use('/api/billing', createBillingRoutes(
      { findByTenant: () => ({ plan: 'pro', status: 'active', paddleSubscriptionId: 'mem_1832' }) } as any,
      tenantRepo, {} as any, {} as any, {} as any, {} as any,
      { getCurrentMonthConversations: () => 0 } as any,
      { countByStatus: () => ({ total: 0 }) } as any));

    expect((await request(app, 'GET', '/api/owner/auth/me', undefined, ownerToken())).status).toBe(200);
    expect((await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: OWNER_PASS })).status).toBe(200);
    expect((await request(app, 'GET', '/api/owner/platform-health', undefined, ownerToken())).status).toBe(200);
    const current = await request(app, 'GET', '/api/billing/current');
    expect(current.status).toBe(200);
    expect(current.body.whopMembershipId).toBe('mem_1832');
    expect(calls).toContain('user.findById');
    expect(calls).toContain('user.findByEmail');
    expect(calls).toContain('tenant.roleForUser');
  });
});
