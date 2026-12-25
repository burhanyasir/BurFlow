import { describe, it, expect, beforeEach } from 'vitest';
import { requireAllowedOrigin, guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';
import { requireTenant, invalidateTenantCache } from '../middleware/tenant';

// Latency 2026-12-25 06:32 (Team 3): cold-cache public widget auth was
// the last sequential sync-bridge chain on the visitor path —
// resolveTenant (findById + findBySlug) -> requireTenant findById ->
// checkAllowedOrigin config get, each an Atomics.wait op (3.5s
// watchdog; a dropped Neon connection adds worker respawn init up to
// 6s + retry inside the SAME synchronous block, which is how one
// turn froze the event loop for ~9.6s). With the async pool present
// these reads must go through it; the sync repos must not be touched.
// Sync fallback (no pool) and every status/code must stay identical.

const TENANT = { id: 'tenant-0632', slug: 'acme-0632', subscriptionStatus: 'active' };
const fakeAsyncDb = { dialect: 'postgres' } as any;

function syncForbiddenRepos(config: any) {
  const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };
  const tenantRepo = {
    findById: boom('findById'),
    findBySlug: boom('findBySlug'),
    findByIdOrSlugAsync: async (_db: any, idOrSlug: string) =>
      (idOrSlug === TENANT.id || idOrSlug === TENANT.slug) ? TENANT : null,
    findByIdAsync: async (_db: any, id: string) => (id === TENANT.id ? TENANT : null),
  } as any;
  const configRepo = {
    get: boom('widgetConfig.get'),
    getAsync: async () => config,
  } as any;
  return { tenantRepo, configRepo };
}

function run(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(reqOverrides.headers || {})) {
    headers[key.toLowerCase()] = value as string;
  }
  const req: any = {
    method: 'GET', path: '/public-token', url: '/public-token',
    query: {}, body: {}, tenantId: TENANT.id, ...reqOverrides, headers,
    get: (name: string) => headers[name.toLowerCase()],
  };
  let status = 200; let body: any = null; let nextCalled = false; let nextErr: any = null;
  const res: any = {
    status(code: number) { status = code; return res; },
    json(payload: any) { body = payload; return res; },
  };
  const done = Promise.resolve(middleware(req, res, (err?: any) => { nextCalled = true; nextErr = err || null; }));
  return done.then(() => ({ req, status, body, nextCalled, nextErr }));
}

describe('async public-widget auth (latency-0632)', () => {
  beforeEach(() => {
    invalidateWidgetAuthCache();
    invalidateTenantCache();
    process.env.NODE_ENV = 'test';
    delete process.env.ALLOW_DEMO_SEED;
  });

  it('requireAllowedOrigin resolves tenant+config via async pool, sync repos untouched', async () => {
    const { tenantRepo, configRepo } = syncForbiddenRepos({ allowedDomains: ['shop.example.com'] });
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const ok = await run(mw, { headers: { Origin: 'https://shop.example.com' } });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);
    const bad = await run(mw, { headers: { Origin: 'https://evil.example.net' } });
    expect(bad.nextCalled).toBe(false);
    expect(bad.status).toBe(403);
  });

  it('slug resolves to id via async pool; unknown tenant stays uniform 404', async () => {
    const { tenantRepo, configRepo } = syncForbiddenRepos({ allowedDomains: [] });
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const bySlug = await run(mw, { tenantId: TENANT.slug });
    expect(bySlug.nextCalled).toBe(true);
    expect(bySlug.req.tenantId).toBe(TENANT.id);
    const missing = await run(mw, { tenantId: 'nope-0632' });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Tenant not found');
  });

  it('async lookup failure is 503, never an allow or a hang', async () => {
    const { tenantRepo, configRepo } = syncForbiddenRepos({ allowedDomains: [] });
    tenantRepo.findByIdOrSlugAsync = async () => { throw new Error('pool down'); };
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const r = await run(mw);
    expect(r.nextCalled).toBe(false);
    expect(r.status).toBe(503);
  });

  it('guardPublicWidgetRoutes mint path uses async pool', async () => {
    const { tenantRepo, configRepo } = syncForbiddenRepos({ allowedDomains: ['shop.example.com'] });
    const mw = guardPublicWidgetRoutes(tenantRepo, configRepo, fakeAsyncDb);
    const ok = await run(mw, {
      query: { tenantId: TENANT.slug },
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(ok.nextCalled).toBe(true);
    expect(ok.req.tenantId).toBe(TENANT.id);
    const blocked = await run(mw, { query: { tenantId: TENANT.slug } });
    expect(blocked.status).toBe(403);
  });

  it('requireTenant public path reads via async pool; JWT path stays sync-fresh', async () => {
    const { tenantRepo } = syncForbiddenRepos(null);
    const mw = requireTenant(tenantRepo, { asyncDb: fakeAsyncDb } as any);
    const pub = await run(mw, { tenantId: TENANT.id, headers: {}, params: {} });
    expect(pub.nextCalled).toBe(true);
    expect(pub.req.tenant.id).toBe(TENANT.id);
    const missing = await run(mw, { tenantId: 'nope-0632', headers: {}, params: {} });
    expect(missing.status).toBe(404);
    // findById parity: slug alone must not satisfy requireTenant.
    const bySlug = await run(mw, { tenantId: TENANT.slug, headers: {}, params: {} });
    expect(bySlug.status).toBe(404);
  });

  it('paused widget still 403 WIDGET_PAUSED via async config', async () => {
    const { tenantRepo, configRepo } = syncForbiddenRepos({ allowedDomains: [], widgetPaused: true });
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const r = await run(mw);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('WIDGET_PAUSED');
  });
});
