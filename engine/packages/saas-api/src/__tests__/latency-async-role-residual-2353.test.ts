import { describe, it, expect } from 'vitest';
import express from 'express';
import { createAuthRoutes } from '../routes/auth';
import { createTenantRoutes } from '../routes/tenants';
import { createLeadRoutes } from '../routes/leads';
import { generateToken, hashPassword } from '@conversation-engine/saas-core';

// Latency hunt-2353: lat2232 residual — the last handler-body sync
// roleForUser reads (sync bridge = Atomics.wait freezes the event
// loop for every other visitor):
//   - auth.ts    roleForTenant (login/refresh/password/google via
//                issueSession), GET /me per-tenant role map,
//                PUT /password claim-tenant check,
//                POST /refresh hint-tenant check
//   - tenants.ts PUT /:id admin/owner gate
//   - leads.ts   PATCH /:id assignee membership check
// None of the three factories received asyncDb. This slice wires it
// (optional trailing param / opts field, exact sync fallback when no
// pool / no twin), same verdicts/statuses, DB role beats JWT, no
// cache so demotion bites on the next request. Fail-closed exactly
// as before: roleForTenant pool error -> 'viewer' token; gate/check
// pool errors -> the handler's existing 500 (no access granted, no
// lead update), never a JWT-claimed or assumed role.

const USER_ID = 'user-2353';
const ASSIGNEE = 'assignee-2353';
const TENANT = 'tenant-2353';
const TENANT2 = 'tenant2-2353';
const LEAD_ID = '123e4567-e89b-42d3-a456-426614174000';
const SECRET = 'lat2353-secret';
const PASSWORD = 'correct-horse-2353';
const fakeAsyncDb = { dialect: 'postgres' } as any;
const boom = () => { throw new Error('sync roleForUser must not run when asyncDb present'); };

function request(app: express.Express, method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method,
          headers: { 'Content-Type': 'application/json', ...headers },
        },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode, body: parsed });
          });
        });
      r.end(payload);
    });
  });
}

function jwtPayload(token: string): any {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

interface Opts {
  role?: string | null | ((tenantId: string, userId: string) => string | null);
  failAsync?: boolean;
  asyncDb?: any;
  withTwin?: boolean;
  syncRole?: boolean;
}

function makeTenantRepo(opts: Opts, calls: string[]) {
  const roleOf = (tenantId: string, userId: string) =>
    typeof opts.role === 'function' ? opts.role(tenantId, userId)
      : opts.role === undefined ? 'owner' : opts.role;
  const tenantRow = (id: string) => ({
    id, name: `Ws ${id}`, slug: id, plan: 'pro', subscriptionStatus: 'active',
    ownerId: USER_ID, settings: {}, createdAt: '2026-01-01',
  });
  const repo: any = {
    roleForUser: opts.syncRole
      ? (tenantId: string, userId: string) => { calls.push(`sync:${tenantId}:${userId}`); return roleOf(tenantId, userId); }
      : boom,
    findById: (id: string) => tenantRow(id),
    findByOwner: () => [tenantRow(TENANT)],
    findByMember: () => [tenantRow(TENANT2)],
    update: (id: string, patch: any) => ({ ...tenantRow(id), ...patch }),
  };
  if (opts.withTwin !== false) {
    repo.roleForUserAsync = async (_db: any, tenantId: string, userId: string) => {
      calls.push(`async:${tenantId}:${userId}`);
      if (opts.failAsync) throw new Error('pool down');
      return roleOf(tenantId, userId);
    };
  }
  return repo;
}

function makeAuthApp(opts: Opts = {}) {
  const calls: string[] = [];
  const user: any = {
    id: USER_ID, email: 'u@test.com', name: 'U', avatarUrl: null,
    emailVerified: true, tokenVersion: 0, passwordHash: hashPassword(PASSWORD),
  };
  const userRepo: any = {
    findByEmail: (email: string) => (email === user.email ? user : null),
    findById: (id: string) => (id === USER_ID ? user : null),
    update: (_id: string, patch: any) => Object.assign(user, patch),
    incrementTokenVersion: () => { user.tokenVersion += 1; return user; },
  };
  const refreshTokenRepo: any = {
    create: () => undefined,
    revokeAllForUser: () => undefined,
    findByTokenHash: () => ({ userId: USER_ID, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    findByTokenHashIncludingRevoked: () => null,
    rotate: () => ({ userId: USER_ID }),
  };
  const tenantRepo = makeTenantRepo(opts, calls);
  const asyncDb = opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb;
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    userRepo, tenantRepo, refreshTokenRepo, SECRET,
    undefined, undefined, undefined, undefined, undefined, asyncDb,
  ));
  const authHeader = {
    Authorization: `Bearer ${generateToken(
      { sub: USER_ID, email: user.email, name: 'U', tenantId: TENANT, role: 'owner', tv: 0 } as any, SECRET)}`,
  };
  return { app, calls, authHeader, user };
}

function makeTenantApp(opts: Opts = {}) {
  const calls: string[] = [];
  const tenantRepo = makeTenantRepo(opts, calls);
  const asyncDb = opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: USER_ID, email: 'u@test.com', name: 'U', role: 'owner', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/tenants', createTenantRoutes(tenantRepo, {} as any, SECRET, { asyncDb } as any));
  return { app, calls };
}

function makeLeadApp(opts: Opts = {}) {
  const calls: string[] = [];
  const tenantRepo = makeTenantRepo(opts, calls);
  const asyncDb = opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb;
  const updates: any[] = [];
  const lead: any = {
    id: LEAD_ID, tenantId: TENANT, sessionId: 's1', email: 'l@test.com', name: 'L',
    qualificationStatus: 'unqualified', leadScore: 10, buyingIntent: 'low',
    source: 'widget', metadata: {}, notes: null,
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
  const leadRepo: any = {
    findById: (id: string) => (id === LEAD_ID ? lead : null),
    updateLead: (_id: string, _tenantId: string, patch: any) => {
      updates.push(patch);
      return { ...lead, ...patch };
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: USER_ID, email: 'u@test.com', name: 'U', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadRepo, undefined, undefined, undefined, tenantRepo, undefined, asyncDb,
  ));
  return { app, calls, updates };
}

describe('latency-2353 auth role reads ride the async pool', () => {
  it('login: DB admin role minted (not owner), async read only', async () => {
    const { app, calls } = makeAuthApp({ role: 'admin' });
    const res = await request(app, 'POST', '/api/auth/login', { email: 'u@test.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(jwtPayload(res.body.token).role).toBe('admin');
    expect(res.body.user.role).toBe('admin');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(c => c.startsWith('async:'))).toBe(true);
  }, 30000);

  it('login: pool error fails closed to viewer token, never owner', async () => {
    const { app } = makeAuthApp({ failAsync: true });
    const res = await request(app, 'POST', '/api/auth/login', { email: 'u@test.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(jwtPayload(res.body.token).role).toBe('viewer');
    expect(res.body.user.role).toBe('viewer');
  }, 30000);

  it('GET /me: per-tenant roles async only, order preserved', async () => {
    const { app, calls, authHeader } = makeAuthApp({
      role: (tenantId) => (tenantId === TENANT ? 'owner' : 'support_agent'),
    });
    const res = await request(app, 'GET', '/api/auth/me', undefined, authHeader);
    expect(res.status).toBe(200);
    expect(res.body.tenants.map((t: any) => [t.id, t.role])).toEqual([
      [TENANT, 'owner'], [TENANT2, 'support_agent'],
    ]);
    expect(calls).toEqual([`async:${TENANT}:${USER_ID}`, `async:${TENANT2}:${USER_ID}`]);
  }, 30000);

  it('GET /me: pool error is a 500, no roles leaked', async () => {
    const { app, authHeader } = makeAuthApp({ failAsync: true });
    const res = await request(app, 'GET', '/api/auth/me', undefined, authHeader);
    expect(res.status).toBe(500);
    expect(res.body.tenants).toBeUndefined();
  }, 30000);

  it('PUT /password: claim tenant kept via async check, fresh token carries DB role', async () => {
    const { app, calls, authHeader } = makeAuthApp({ role: 'admin' });
    const res = await request(app, 'PUT', '/api/auth/password',
      { currentPassword: PASSWORD, newPassword: 'new-password-2353' }, authHeader);
    expect(res.status).toBe(200);
    const payload = jwtPayload(res.body.token);
    expect(payload.tenantId).toBe(TENANT);
    expect(payload.role).toBe('admin');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(c => c.startsWith('async:'))).toBe(true);
  }, 30000);

  it('POST /refresh: hint tenant honoured only via async membership, DB role minted', async () => {
    const { app, calls } = makeAuthApp({
      role: (tenantId) => (tenantId === TENANT2 ? 'support_agent' : 'owner'),
    });
    const res = await request(app, 'POST', '/api/auth/refresh',
      { refreshToken: 'rt-2353', tenantId: TENANT2 });
    expect(res.status).toBe(200);
    const payload = jwtPayload(res.body.token);
    expect(payload.tenantId).toBe(TENANT2);
    expect(payload.role).toBe('support_agent');
    expect(calls.every(c => c.startsWith('async:'))).toBe(true);
    expect(calls).toContain(`async:${TENANT2}:${USER_ID}`);
  }, 30000);

  it('POST /refresh: non-member hint ignored (async null), primary tenant used', async () => {
    const { app } = makeAuthApp({
      role: (tenantId) => (tenantId === TENANT ? 'owner' : null),
    });
    const res = await request(app, 'POST', '/api/auth/refresh',
      { refreshToken: 'rt-2353', tenantId: 'foreign-tenant' });
    expect(res.status).toBe(200);
    expect(jwtPayload(res.body.token).tenantId).toBe(TENANT);
  }, 30000);

  it('auth sync fallback: no asyncDb keeps exact sync role read', async () => {
    const { app, calls } = makeAuthApp({ role: 'admin', asyncDb: null, syncRole: true });
    const res = await request(app, 'POST', '/api/auth/login', { email: 'u@test.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(jwtPayload(res.body.token).role).toBe('admin');
    expect(calls.every(c => c.startsWith('sync:'))).toBe(true);
  }, 30000);

  it('auth sync fallback: asyncDb without twin keeps exact sync role read', async () => {
    const { app, calls } = makeAuthApp({ role: 'admin', withTwin: false, syncRole: true });
    const res = await request(app, 'POST', '/api/auth/login', { email: 'u@test.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(jwtPayload(res.body.token).role).toBe('admin');
    expect(calls.every(c => c.startsWith('sync:'))).toBe(true);
  }, 30000);
});

describe('latency-2353 tenants PUT gate rides the async pool', () => {
  it('admin (DB) passes, async read only', async () => {
    const { app, calls } = makeTenantApp({ role: 'admin' });
    const res = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(calls).toEqual([`async:${TENANT}:${USER_ID}`]);
  }, 30000);

  it('demoted viewer with owner JWT claim is 403 (DB role wins)', async () => {
    const { app } = makeTenantApp({ role: 'viewer' });
    const res = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'Renamed' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Access denied');
  }, 30000);

  it('pool error fails closed: 500, update never applied', async () => {
    const { app } = makeTenantApp({ failAsync: true });
    const res = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'Renamed' });
    expect(res.status).toBe(500);
  }, 30000);

  it('no cache: demotion between requests bites on the next PUT', async () => {
    let current: string | null = 'admin';
    const { app } = makeTenantApp({ role: () => current });
    const first = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'One' });
    expect(first.status).toBe(200);
    current = 'viewer';
    const second = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'Two' });
    expect(second.status).toBe(403);
  }, 30000);

  it('sync fallback: no asyncDb keeps exact sync gate', async () => {
    const { app, calls } = makeTenantApp({ role: 'admin', asyncDb: null, syncRole: true });
    const res = await request(app, 'PUT', `/api/tenants/${TENANT}`, { name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(calls).toEqual([`sync:${TENANT}:${USER_ID}`]);
  }, 30000);
});

describe('latency-2353 leads assignee check rides the async pool', () => {
  it('member assignee accepted, async read only', async () => {
    const { app, calls, updates } = makeLeadApp({ role: 'support_agent' });
    const res = await request(app, 'PATCH', `/api/leads/${LEAD_ID}`, { assignedToUserId: ASSIGNEE });
    expect(res.status).toBe(200);
    expect(calls).toEqual([`async:${TENANT}:${ASSIGNEE}`]);
    expect(updates.length).toBe(1);
  }, 30000);

  it('foreign assignee (async null) is a validation error, lead untouched', async () => {
    const { app, updates } = makeLeadApp({ role: null });
    const res = await request(app, 'PATCH', `/api/leads/${LEAD_ID}`, { assignedToUserId: ASSIGNEE });
    expect(res.status).toBe(400);
    expect(updates.length).toBe(0);
  }, 30000);

  it('pool error fails closed: 500, lead untouched', async () => {
    const { app, updates } = makeLeadApp({ failAsync: true });
    const res = await request(app, 'PATCH', `/api/leads/${LEAD_ID}`, { assignedToUserId: ASSIGNEE });
    expect(res.status).toBe(500);
    expect(updates.length).toBe(0);
  }, 30000);

  it('sync fallback: no asyncDb keeps exact sync assignee check', async () => {
    const { app, calls } = makeLeadApp({ role: 'support_agent', asyncDb: null, syncRole: true });
    const res = await request(app, 'PATCH', `/api/leads/${LEAD_ID}`, { assignedToUserId: ASSIGNEE });
    expect(res.status).toBe(200);
    expect(calls).toEqual([`sync:${TENANT}:${ASSIGNEE}`]);
  }, 30000);
});
