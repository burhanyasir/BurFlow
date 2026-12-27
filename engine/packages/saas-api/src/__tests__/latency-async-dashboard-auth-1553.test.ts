import { describe, it, expect, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { authMiddleware, publicChatAuth, checkTokenVersionAsync } from '../middleware/auth';
import { requireTenant, invalidateTenantCache } from '../middleware/tenant';

// Latency hunt-1553: the visitor chain converted to the async pool
// (0632), but every dashboard/owner request still paid 4-5 sequential
// sync-bridge (Atomics.wait, 3.5s watchdog + respawn/retry) ops with
// NO cache on the JWT path: authMiddleware token-version findById ->
// requireTenant tenant findById -> hasTenantAccess -> roleForUser
// (tenant owner_id + team_members). Dashboard polls (sessions +
// analytics every 15s, action-inbox bell) froze the event loop for
// visitor chat on every poll during a Neon stall. Async-pool reads
// are equally fresh (same DB, no cache added) — only the blocking
// changes. Sync fallback (no pool) and every status/code identical.

const SECRET = 'lat1553-secret';
const TENANT = { id: 'tenant-1553', slug: 'acme-1553', ownerId: 'user-1553', subscriptionStatus: 'active' };
const fakeAsyncDb = { dialect: 'postgres' } as any;
const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };

function token(tv = 3, tenantId: string | undefined = TENANT.id) {
  return jwt.sign({ sub: 'user-1553', email: 'o@example.com', role: 'owner', tenantId, tv }, SECRET, { algorithm: 'HS256' });
}

function run(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqOverrides.headers || {})) headers[k.toLowerCase()] = v as string;
  const req: any = {
    method: 'GET', path: '/api/admin', url: '/api/admin', query: {}, params: {}, body: {},
    ...reqOverrides, headers, get: (n: string) => headers[n.toLowerCase()],
  };
  let status = 200; let body: any = null; let nextCalled = false; let nextErr: any = null;
  const res: any = { status(c: number) { status = c; return res; }, json(p: any) { body = p; return res; } };
  return Promise.resolve(middleware(req, res, (err?: any) => { nextCalled = true; nextErr = err || null; }))
    .then(() => ({ req, status, body, nextCalled, nextErr }));
}

const asyncUserRepo = (tv: number | null) => ({
  findById: boom('userRepo.findById'),
  findByIdAsync: async () => (tv === null ? null : { tokenVersion: tv }),
} as any);

function asyncTenantRepo(opts: { access?: boolean; role?: string | null; tenant?: any } = {}) {
  return {
    findById: boom('tenantRepo.findById'),
    findBySlug: boom('tenantRepo.findBySlug'),
    hasTenantAccess: boom('hasTenantAccess'),
    roleForUser: boom('roleForUser'),
    findByIdAsync: async (_db: any, id: string) => (id === TENANT.id ? (opts.tenant ?? TENANT) : null),
    findByIdOrSlugAsync: async (_db: any, id: string) => (id === TENANT.id ? TENANT : null),
    hasTenantAccessAsync: async () => opts.access ?? true,
    roleForUserAsync: async () => (opts.role === undefined ? 'admin' : opts.role),
  } as any;
}

describe('async dashboard auth chain (latency-1553)', () => {
  beforeEach(() => { invalidateTenantCache(); process.env.NODE_ENV = 'test'; });

  it('authMiddleware checks token version via async pool, sync untouched', async () => {
    const mw = authMiddleware(SECRET, asyncUserRepo(3), fakeAsyncDb);
    const ok = await run(mw, { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.user.sub).toBe('user-1553');
    expect(ok.req.tenantId).toBe(TENANT.id);
  });

  it('revoked / deleted / unavailable keep exact status+code via async pool', async () => {
    const revoked = await run(authMiddleware(SECRET, asyncUserRepo(4), fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({ error: 'Session revoked', code: 'SESSION_REVOKED' });

    const deleted = await run(authMiddleware(SECRET, asyncUserRepo(null), fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(deleted.status).toBe(401);
    expect(deleted.body.code).toBe('SESSION_REVOKED');

    const downRepo = { findById: boom('findById'), findByIdAsync: async () => { throw new Error('pool down'); } } as any;
    const down = await run(authMiddleware(SECRET, downRepo, fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(down.status).toBe(503);
    expect(down.body).toEqual({ error: 'Session check unavailable' });
  });

  it('checkTokenVersionAsync: no repo ok, legacy tv absent = 0', async () => {
    expect(await checkTokenVersionAsync({ sub: 'u' } as any, undefined, fakeAsyncDb)).toBe('ok');
    expect(await checkTokenVersionAsync({ sub: 'u' } as any, asyncUserRepo(0), fakeAsyncDb)).toBe('ok');
    expect(await checkTokenVersionAsync({ sub: 'u', tv: 1 } as any, asyncUserRepo(0), fakeAsyncDb)).toBe('revoked');
  });

  it('requireTenant JWT path: tenant+access+role via async pool, role refreshed', async () => {
    const mw = requireTenant(asyncTenantRepo({ role: 'support' }), { asyncDb: fakeAsyncDb });
    const ok = await run(mw, { user: { sub: 'user-1553', role: 'owner', tenantId: TENANT.id }, tenantId: TENANT.id });
    expect(ok.nextCalled).toBe(true);
    expect(ok.nextErr).toBeNull();
    expect(ok.req.tenant.id).toBe(TENANT.id);
    expect(ok.req.user.role).toBe('support'); // demotion applies immediately, as sync path
  });

  it('requireTenant JWT path: non-member 403, missing tenant 404, role null -> viewer', async () => {
    const user = { sub: 'user-1553', role: 'owner', tenantId: TENANT.id };
    const denied = await run(requireTenant(asyncTenantRepo({ access: false }), { asyncDb: fakeAsyncDb }),
      { user: { ...user }, tenantId: TENANT.id });
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'Cross-tenant access denied' });

    const missing = await run(requireTenant(asyncTenantRepo(), { asyncDb: fakeAsyncDb }),
      { user: { ...user, tenantId: 'gone-1553' }, tenantId: 'gone-1553' });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Tenant not found' });

    const viewer = await run(requireTenant(asyncTenantRepo({ role: null }), { asyncDb: fakeAsyncDb }),
      { user: { ...user }, tenantId: TENANT.id });
    expect(viewer.nextCalled).toBe(true);
    expect(viewer.req.user.role).toBe('viewer');
  });

  it('publicChatAuth dashboard-JWT branch checks token version via async pool', async () => {
    const mw = publicChatAuth(SECRET, undefined, undefined, asyncUserRepo(3), fakeAsyncDb);
    const ok = await run(mw, { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);
    const revokedMw = publicChatAuth(SECRET, undefined, undefined, asyncUserRepo(9), fakeAsyncDb);
    const bad = await run(revokedMw, { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(bad.nextCalled).toBe(false);
    expect(bad.status).toBe(401);
  });

  it('sync fallback unchanged when no asyncDb (repos without async twins)', async () => {
    const userRepo = { findById: () => ({ tokenVersion: 3 }) } as any;
    const ok = await run(authMiddleware(SECRET, userRepo), { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(ok.nextCalled).toBe(true);

    const tenantRepo = {
      findById: (id: string) => (id === TENANT.id ? TENANT : null),
      hasTenantAccess: () => true,
      roleForUser: () => 'admin',
    } as any;
    const okT = await run(requireTenant(tenantRepo),
      { user: { sub: 'user-1553', role: 'owner', tenantId: TENANT.id }, tenantId: TENANT.id });
    expect(okT.nextCalled).toBe(true);
    expect(okT.req.user.role).toBe('admin');
  });
});
