import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { requireAllowedOrigin, guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';

const REAL_TENANT = { id: 'tenant-123', slug: 'acme-store', subscriptionStatus: 'active' };
const DEMO_TENANT = { id: 'demo-tenant', slug: 'demo-tenant', subscriptionStatus: 'trialing' };

function tenantRepoWith(tenants: Array<typeof REAL_TENANT>) {
  return {
    findById: (id: string) => tenants.find((t) => t.id === id) || null,
    findBySlug: (slug: string) => tenants.find((t) => t.slug === slug) || null,
  } as any;
}

function configRepoWith(allowedDomains: string[] | null) {
  return {
    get: () => (allowedDomains === null ? null : { allowedDomains }),
  } as any;
}

function run(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(reqOverrides.headers || {})) {
    headers[key.toLowerCase()] = value as string;
  }
  const req: any = {
    method: 'GET',
    path: '/public-token',
    url: '/public-token',
    query: {},
    body: {},
    tenantId: REAL_TENANT.id,
    ...reqOverrides,
    headers,
    get: (name: string) => headers[name.toLowerCase()],
  };
  let status = 200;
  let body: any = null;
  let nextCalled = false;
  const res: any = {
    status(code: number) { status = code; return res; },
    json(payload: any) { body = payload; return res; },
  };
  middleware(req, res, () => { nextCalled = true; });
  return { req, status, body, nextCalled };
}

describe('requireAllowedOrigin (fail-closed)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    invalidateWidgetAuthCache();
    process.env.NODE_ENV = 'test';
    delete process.env.ALLOW_DEMO_SEED;
  });

  afterEach(() => {
    if (savedEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (savedEnv.ALLOW_DEMO_SEED === undefined) delete process.env.ALLOW_DEMO_SEED;
    else process.env.ALLOW_DEMO_SEED = savedEnv.ALLOW_DEMO_SEED;
  });

  it('rejects a configured allowlist when Origin is missing', () => {
    const mw = requireAllowedOrigin(configRepoWith(['shop.example.com']), tenantRepoWith([REAL_TENANT]));
    const result = run(mw);
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(403);
  });

  it('rejects a configured allowlist when Origin does not match', () => {
    const mw = requireAllowedOrigin(configRepoWith(['shop.example.com']), tenantRepoWith([REAL_TENANT]));
    const result = run(mw, { headers: { Origin: 'https://evil.example.net' } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(403);
  });

  it('allows a matching Origin, a Referer fallback, and wildcard subdomains', () => {
    const mw = requireAllowedOrigin(
      configRepoWith(['shop.example.com', '*.example.org']),
      tenantRepoWith([REAL_TENANT]),
    );
    expect(run(mw, { headers: { Origin: 'https://shop.example.com' } }).nextCalled).toBe(true);
    expect(run(mw, { headers: { Referer: 'https://shop.example.com/products/1' } }).nextCalled).toBe(true);
    expect(run(mw, { headers: { Origin: 'https://store.example.org' } }).nextCalled).toBe(true);
    // The bare domain itself is not a subdomain of the wildcard entry.
    expect(run(mw, { headers: { Origin: 'https://example.org' } }).status).toBe(403);
  });

  it('allows an existing active tenant with no allowlist configured', () => {
    const mw = requireAllowedOrigin(configRepoWith([]), tenantRepoWith([REAL_TENANT]));
    expect(run(mw, { headers: { Origin: 'https://any-store.example.com' } }).nextCalled).toBe(true);
    const noConfig = requireAllowedOrigin(configRepoWith(null), tenantRepoWith([REAL_TENANT]));
    expect(run(noConfig, { headers: { Origin: 'https://any-store.example.com' } }).nextCalled).toBe(true);
  });

  it('rejects a nonexistent tenant even with no allowlist', () => {
    const mw = requireAllowedOrigin(configRepoWith([]), tenantRepoWith([REAL_TENANT]));
    const result = run(mw, { tenantId: 'no-such-tenant', headers: { Origin: 'https://shop.example.com' } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(404);
  });

  it('rejects an inactive tenant indistinguishably from a nonexistent one', () => {
    // Enumeration uniformity (security9): 404, not 403 — a distinct
    // 'not active' response confirmed the slug exists and revealed
    // its billing state to unauthenticated probing.
    const cancelled = { ...REAL_TENANT, subscriptionStatus: 'cancelled' };
    const mw = requireAllowedOrigin(configRepoWith([]), tenantRepoWith([cancelled]));
    const result = run(mw, { headers: { Origin: 'https://shop.example.com' } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(404);
  });

  it('does not allow the request when the config lookup throws', () => {
    const brokenConfig = { get: () => { throw new Error('db down'); } } as any;
    const mw = requireAllowedOrigin(brokenConfig, tenantRepoWith([REAL_TENANT]));
    const result = run(mw, { headers: { Origin: 'https://shop.example.com' } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(503);
  });

  it('does not allow the request when the tenant lookup throws', () => {
    const brokenTenants = {
      findById: () => { throw new Error('db down'); },
      findBySlug: () => null,
    } as any;
    const mw = requireAllowedOrigin(configRepoWith([]), brokenTenants);
    const result = run(mw, { headers: { Origin: 'https://shop.example.com' } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(503);
  });
});

describe('guardPublicWidgetRoutes (token minting + demo branding)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    invalidateWidgetAuthCache();
    process.env.NODE_ENV = 'test';
    delete process.env.ALLOW_DEMO_SEED;
  });

  afterEach(() => {
    if (savedEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (savedEnv.ALLOW_DEMO_SEED === undefined) delete process.env.ALLOW_DEMO_SEED;
    else process.env.ALLOW_DEMO_SEED = savedEnv.ALLOW_DEMO_SEED;
  });

  it('blocks public-token minting when a configured allowlist has no Origin', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([REAL_TENANT]), configRepoWith(['shop.example.com']));
    const result = run(mw, { query: { tenantId: REAL_TENANT.slug } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(403);
  });

  it('allows public-token minting for a real tenant with a matching Origin', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([REAL_TENANT]), configRepoWith(['shop.example.com']));
    const result = run(mw, {
      query: { tenantId: REAL_TENANT.slug },
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(result.nextCalled).toBe(true);
    expect(result.req.tenantId).toBe(REAL_TENANT.id);
  });

  it('allows public-token minting for a real tenant with no allowlist', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([REAL_TENANT]), configRepoWith([]));
    const result = run(mw, {
      query: { tenantId: REAL_TENANT.id },
      headers: { Origin: 'https://wagbreeze.example.com' },
    });
    expect(result.nextCalled).toBe(true);
  });

  it('rejects demo tenant minting in production, seeded or not', () => {
    process.env.NODE_ENV = 'production';
    const seeded = guardPublicWidgetRoutes(tenantRepoWith([DEMO_TENANT]), configRepoWith([]));
    const seededResult = run(seeded, {
      query: { tenantId: 'demo-tenant' },
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(seededResult.nextCalled).toBe(false);
    expect(seededResult.status).toBe(404);

    const unseeded = guardPublicWidgetRoutes(tenantRepoWith([]), configRepoWith([]));
    const unseededResult = run(unseeded, {
      query: { tenantId: 'demo-tenant' },
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(unseededResult.nextCalled).toBe(false);
    expect(unseededResult.status).toBe(404);
  });

  it('rejects demo config (branding) in production but allows it with ALLOW_DEMO_SEED', () => {
    process.env.NODE_ENV = 'production';
    const mw = guardPublicWidgetRoutes(tenantRepoWith([DEMO_TENANT]), configRepoWith([]));
    const blocked = run(mw, {
      path: '/config/demo-tenant',
      url: '/config/demo-tenant',
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(blocked.nextCalled).toBe(false);
    expect(blocked.status).toBe(404);

    process.env.ALLOW_DEMO_SEED = 'true';
    const allowed = run(mw, {
      path: '/config/demo-tenant',
      url: '/config/demo-tenant',
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(allowed.nextCalled).toBe(true);
  });

  it('passes unrelated widget paths through to their own auth', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([]), configRepoWith([]));
    const result = run(mw, { method: 'POST', path: '/token', url: '/token' });
    expect(result.nextCalled).toBe(true);
  });
});
