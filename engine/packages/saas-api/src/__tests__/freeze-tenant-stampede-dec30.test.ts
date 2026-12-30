// Freeze fast-track 2026-12-30: resolveTenantAsync had no in-flight
// dedupe — a cold-cache burst (deploy/cold-wake, cache TTL expiry
// under load) fired N identical tenant queries at a pool of max 5,
// queueing chat turns behind duplicate reads. Concurrent resolves
// for the same tenant must share one pool query; semantics
// (positive-only cache, stale-on-error, 404) unchanged.
import { describe, it, expect, beforeEach } from 'vitest';
import { requireAllowedOrigin, invalidateWidgetAuthCache } from '../middleware/auth';

const TENANT = { id: 'tenant-freeze', slug: 'acme-freeze', subscriptionStatus: 'active' };
const fakeAsyncDb = { dialect: 'postgres' } as any;

function run(middleware: any) {
  const req: any = {
    method: 'GET', path: '/public-token', url: '/public-token',
    query: {}, body: {}, tenantId: TENANT.id, headers: {},
    get: () => undefined,
  };
  let status = 200; let nextCalled = false;
  const res: any = {
    status(code: number) { status = code; return res; },
    json() { return res; },
  };
  return Promise.resolve(middleware(req, res, () => { nextCalled = true; }))
    .then(() => ({ req, status, nextCalled }));
}

describe('tenant resolve stampede (freeze-dec30)', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });

  it('10 concurrent cold-cache resolves share one pool query', async () => {
    let calls = 0;
    const tenantRepo = {
      findById: () => { throw new Error('sync must not run'); },
      findBySlug: () => { throw new Error('sync must not run'); },
      findByIdOrSlugAsync: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 60));
        return TENANT;
      },
    } as any;
    const configRepo = { getAsync: async () => ({ allowedDomains: [] }) } as any;
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const results = await Promise.all(Array.from({ length: 10 }, () => run(mw)));
    expect(results.every((r) => r.nextCalled)).toBe(true);
    expect(calls).toBe(1);
  });

  it('failed resolve does not poison the next attempt', async () => {
    let calls = 0;
    const tenantRepo = {
      findByIdOrSlugAsync: async () => {
        calls++;
        if (calls === 1) throw new Error('database operation timed out after 3500ms');
        return TENANT;
      },
    } as any;
    const configRepo = { getAsync: async () => ({ allowedDomains: [] }) } as any;
    const mw = requireAllowedOrigin(configRepo, tenantRepo, fakeAsyncDb);
    const first = await run(mw);
    expect(first.nextCalled).toBe(false);
    const second = await run(mw);
    expect(second.nextCalled).toBe(true);
    expect(calls).toBe(2);
  });
});
