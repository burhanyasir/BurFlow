import { describe, it, expect, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { publicChatAuth, serverToServerAuth, invalidateWidgetAuthCache } from '../middleware/auth';
import { ApiKeyRepository, generateApiKey } from '@conversation-engine/saas-core';

// Latency sup-1632: dashboard JWT chain moved to the async pool
// (1553), but the API-key branch of BOTH publicChatAuth (chat /
// behavior / handoff mounts) and serverToServerAuth (order feed)
// still paid 3 sequential sync-bridge ops per request —
// findByPrefix -> resolveTenant (cache-miss) -> updateLastUsed
// (a WRITE on every authenticated request) — plus serverToServerAuth
// still checked the JWT token version synchronously. Each op can
// freeze the event loop for the 3.5s watchdog + respawn/retry during
// a Neon stall. Async-pool twins: verbatim SQL/order, same
// revocation/expiry freshness (no cache added), exact sync fallback
// when no pool, identical statuses/codes.

const SECRET = 'lat1632-secret';
const TENANT = { id: 'tenant-1632', slug: 'acme-1632', ownerId: 'user-1632', subscriptionStatus: 'active' };
const fakeAsyncDb = { dialect: 'postgres' } as any;
const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };

const { raw: RAW_KEY, prefix: PREFIX, hash: HASH } = generateApiKey();
const RECORD = {
  id: 'key-1632', tenantId: TENANT.id, keyPrefix: PREFIX, keyHash: HASH,
  role: 'admin', permissions: undefined, expiresAt: null,
};

function run(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqOverrides.headers || {})) headers[k.toLowerCase()] = v as string;
  const req: any = {
    method: 'POST', path: '/api/chat', url: '/api/chat', query: {}, params: {}, body: {},
    ...reqOverrides, headers, get: (n: string) => headers[n.toLowerCase()],
  };
  let status = 200; let body: any = null; let nextCalled = false;
  const res: any = { status(c: number) { status = c; return res; }, json(p: any) { body = p; return res; } };
  return Promise.resolve(middleware(req, res, () => { nextCalled = true; }))
    .then(() => ({ req, status, body, nextCalled }));
}

function asyncApiKeyRepo(record: any = RECORD) {
  const calls: string[] = [];
  return {
    calls,
    findByPrefix: boom('apiKeyRepo.findByPrefix'),
    updateLastUsed: boom('apiKeyRepo.updateLastUsed'),
    findByPrefixAsync: async (_db: any, prefix: string) => {
      calls.push(`findByPrefixAsync:${prefix}`);
      return record && prefix === record.keyPrefix ? record : null;
    },
    updateLastUsedAsync: async (_db: any, id: string) => { calls.push(`updateLastUsedAsync:${id}`); },
  } as any;
}

const asyncTenantRepo = (tenant: any = TENANT) => ({
  findById: boom('tenantRepo.findById'),
  findBySlug: boom('tenantRepo.findBySlug'),
  findByIdOrSlugAsync: async (_db: any, id: string) => (tenant && id === tenant.id ? tenant : null),
} as any);

const asyncUserRepo = (tv: number | null) => ({
  findById: boom('userRepo.findById'),
  findByIdAsync: async () => (tv === null ? null : { tokenVersion: tv }),
} as any);

const token = (tv = 3) => jwt.sign(
  { sub: 'user-1632', email: 'o@example.com', role: 'owner', tenantId: TENANT.id, tv },
  SECRET, { algorithm: 'HS256' });

describe('async API-key auth chain (latency-1632)', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });

  it('publicChatAuth API-key branch: prefix+tenant+lastUsed via async pool, order kept', async () => {
    const repo = asyncApiKeyRepo();
    const mw = publicChatAuth(SECRET, repo, asyncTenantRepo(), undefined, fakeAsyncDb);
    const ok = await run(mw, { headers: { 'x-api-key': RAW_KEY } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);
    expect(repo.calls).toEqual([`findByPrefixAsync:${PREFIX}`, 'updateLastUsedAsync:key-1632']);
  });

  it('publicChatAuth API-key: unknown key 401, suspended tenant 403, read-only write 403 code', async () => {
    const unknown = await run(
      publicChatAuth(SECRET, asyncApiKeyRepo(null), asyncTenantRepo(), undefined, fakeAsyncDb),
      { headers: { 'x-api-key': RAW_KEY } });
    expect(unknown.nextCalled).toBe(false);
    expect(unknown.status).toBe(401);

    const suspended = await run(
      publicChatAuth(SECRET, asyncApiKeyRepo(), asyncTenantRepo({ ...TENANT, subscriptionStatus: 'canceled' }), undefined, fakeAsyncDb),
      { headers: { 'x-api-key': RAW_KEY } });
    expect(suspended.status).toBe(403);
    expect(suspended.body).toEqual({ error: 'Tenant is not active' });

    invalidateWidgetAuthCache(); // suspended row above is tenant-cached (60s TTL, both paths)
    const readOnly = { ...RECORD, role: 'end-user', permissions: ['read'] };
    const denied = await run(
      publicChatAuth(SECRET, asyncApiKeyRepo(readOnly), asyncTenantRepo(), undefined, fakeAsyncDb),
      { headers: { 'x-api-key': RAW_KEY } });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('API_KEY_PERMISSION_DENIED');
  });

  it('serverToServerAuth API-key branch via async pool, marks apiKeyAuth', async () => {
    const repo = asyncApiKeyRepo();
    const mw = serverToServerAuth(SECRET, repo, asyncTenantRepo(), undefined, fakeAsyncDb);
    const ok = await run(mw, { headers: { 'x-api-key': RAW_KEY } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);
    expect(ok.req.apiKeyAuth).toBe(true);
    expect(repo.calls).toEqual([`findByPrefixAsync:${PREFIX}`, 'updateLastUsedAsync:key-1632']);
  });

  it('serverToServerAuth JWT branch: token version via async pool, revoked 401, unavailable 503', async () => {
    const ok = await run(serverToServerAuth(SECRET, undefined, undefined, asyncUserRepo(3), fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);

    const revoked = await run(serverToServerAuth(SECRET, undefined, undefined, asyncUserRepo(9), fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(revoked.nextCalled).toBe(false);
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({ error: 'Invalid or expired token' });

    const downRepo = { findById: boom('findById'), findByIdAsync: async () => { throw new Error('pool down'); } } as any;
    const down = await run(serverToServerAuth(SECRET, undefined, undefined, downRepo, fakeAsyncDb),
      { headers: { Authorization: `Bearer ${token(3)}` } });
    expect(down.status).toBe(503);
    expect(down.body).toEqual({ error: 'Session check unavailable' });
  });

  it('sync fallback unchanged when no asyncDb (repos without async twins)', async () => {
    const calls: string[] = [];
    const syncRepo = {
      findByPrefix: (p: string) => { calls.push('findByPrefix'); return p === PREFIX ? RECORD : null; },
      updateLastUsed: (id: string) => { calls.push(`updateLastUsed:${id}`); },
    } as any;
    const syncTenant = { findById: (id: string) => (id === TENANT.id ? TENANT : null), findBySlug: () => null } as any;
    const ok = await run(publicChatAuth(SECRET, syncRepo, syncTenant), { headers: { 'x-api-key': RAW_KEY } });
    expect(ok.nextCalled).toBe(true);
    expect(calls).toEqual(['findByPrefix', 'updateLastUsed:key-1632']);

    const okS2s = await run(serverToServerAuth(SECRET, syncRepo, syncTenant), { headers: { 'x-api-key': RAW_KEY } });
    expect(okS2s.nextCalled).toBe(true);
    expect(okS2s.req.apiKeyAuth).toBe(true);
  });

  it('ApiKeyRepository async twins: verbatim SQL, expiry fail-closed, lastUsed write', async () => {
    const repo = new ApiKeyRepository({} as any);
    const seen: Array<[string, any[]]> = [];
    const row = {
      id: 'key-1632', tenant_id: TENANT.id, label: 'k', key_prefix: PREFIX, key_hash: HASH,
      salt: 's', role: 'admin', last_used_at: null, expires_at: null, created_at: 'x',
      revoked_at: null, created_by: null, permissions: null, total_requests: 0, updated_at: null,
    };
    const db = {
      dialect: 'postgres',
      get: async (sql: string, params: any[]) => { seen.push([sql, params]); return row; },
      run: async (sql: string, params: any[]) => { seen.push([sql, params]); return { changes: 1 }; },
    } as any;
    const found = await (repo as any).findByPrefixAsync(db, PREFIX);
    expect(found.id).toBe('key-1632');
    expect(found.tenantId).toBe(TENANT.id);
    expect(seen[0]).toEqual([
      'SELECT * FROM tenant_api_keys WHERE key_prefix = ? AND revoked_at IS NULL', [PREFIX]]);

    const expiredDb = { ...db, get: async () => ({ ...row, expires_at: '2000-01-01T00:00:00.000Z' }) } as any;
    expect(await (repo as any).findByPrefixAsync(expiredDb, PREFIX)).toBeNull();
    const corruptDb = { ...db, get: async () => ({ ...row, expires_at: 'not-a-date' }) } as any;
    expect(await (repo as any).findByPrefixAsync(corruptDb, PREFIX)).toBeNull();

    await (repo as any).updateLastUsedAsync(db, 'key-1632');
    const last = seen[seen.length - 1];
    expect(last[0]).toBe('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?');
    expect(last[1][1]).toBe('key-1632');
    expect(Number.isNaN(Date.parse(last[1][0]))).toBe(false);
  });
});
