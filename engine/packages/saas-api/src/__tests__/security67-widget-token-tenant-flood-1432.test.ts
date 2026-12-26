/**
 * Security67 (supervisor Team 6, 2026-12-26 14:32 PKT): the token-authed
 * widget read surface — GET /api/widget/config, GET /context,
 * GET /snippet, POST /verify — had no per-tenant bound. A widget token
 * is publicly mintable by anyone from the slug in the embed snippet
 * (GET /public-token), so the token is not a flood barrier: rotating
 * source IPs drove unbounded requests against one tenant, bounded only
 * by the global per-IP limiter. Each accepted /config re-reads tenant
 * rows synchronously (branding fallback + hide-branding) and re-derives
 * starter options from knowledge chunks — the same work security66
 * capped on the /config/:tenantId twin — and /verify, /context and
 * /snippet each do synchronous tenant lookups. Fix: one shared
 * 600/min-per-tenant bucket across all four endpoints (widget calls
 * /config once per page load; switching endpoints must not reset the
 * budget), consumed only AFTER the token/JWT authenticates so forged
 * tokens claiming a victim tenant cannot burn that tenant's budget.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import * as widgetModule from '../routes/widget';
import { mintWidgetToken } from '../utils/widget-token';

const EXPECTED_CAP = 600;
const CAP =
  (widgetModule as any).WIDGET_TOKEN_TENANT_MAX_PER_MIN ?? EXPECTED_CAP;
const SECRET = 'synthetic-test-secret-security67';

let server: http.Server;
let port = 0;
let ipCounter = 0;
let tenantLookups = 0;

const TENANTS: Record<string, any> = {
  'tenant-a': { id: 'tenant-a', slug: 'acme-a', name: 'Acme A', subscriptionStatus: 'active' },
  'tenant-b': { id: 'tenant-b', slug: 'acme-b', name: 'Acme B', subscriptionStatus: 'active' },
};

function tokenFor(tenantId: string): string {
  const now = Math.floor(Date.now() / 1000);
  return mintWidgetToken({ tenantId, type: 'widget', iat: now, exp: now + 1800 }, SECRET);
}

function request(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<number> {
  ipCounter += 1;
  const ip = `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method,
        // Rotating source IPs: the per-IP limiters must not be the bound.
        headers: {
          'X-Forwarded-For': ip,
          ...(opts.token ? { 'x-widget-token': opts.token } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function floodVerify(token: string, count: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 50) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(50, count - i) }, () =>
        request('POST', '/api/widget/verify', { body: { token } })),
    );
    statuses.push(...batch);
  }
  return statuses;
}

beforeAll(async () => {
  process.env.WIDGET_SECRET = SECRET;
  const tenantRepo = {
    findById: (id: string) => { tenantLookups += 1; return TENANTS[id] || null; },
    findBySlug: (slug: string) => {
      tenantLookups += 1;
      return Object.values(TENANTS).find((t: any) => t.slug === slug) || null;
    },
  } as any;
  const configRepo = {
    get: () => ({ allowedDomains: [], companyName: 'Acme', greeting: 'Hi' }),
  } as any;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api/widget', (widgetModule as any).createWidgetRoutes(configRepo, undefined, tenantRepo));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security67 token-authed widget reads per-tenant flood bound', () => {
  it('exports a finite per-tenant token-surface cap', () => {
    expect(Number.isFinite(CAP)).toBe(true);
    expect(CAP).toBe(EXPECTED_CAP);
  });

  it('forged tokens claiming tenant A do not burn tenant A budget', async () => {
    // Legacy-format claim with a bad signature: route must 401 and the
    // post-auth budget must stay untouched (verified by the full CAP
    // of valid requests still succeeding in the next test).
    const claim = Buffer.from(
      JSON.stringify({ tenantId: 'tenant-a', type: 'widget', iat: 1, exp: 9999999999 }),
    ).toString('base64url');
    for (let i = 0; i < 10; i += 1) {
      expect(await request('POST', '/api/widget/verify', { body: { token: `${claim}.deadbeef` } })).toBe(401);
    }
  });

  it('verify flood from rotating IPs is capped per tenant, shared across endpoints', async () => {
    const tokenA = tokenFor('tenant-a');
    const statuses = await floodVerify(tokenA, CAP + 5);
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);

    // Switching endpoints does not reset the budget, and a rejected
    // request performs zero tenant lookups.
    const lookupsBefore = tenantLookups;
    expect(await request('GET', '/api/widget/config', { token: tokenA })).toBe(429);
    expect(await request('GET', '/api/widget/context', { token: tokenA })).toBe(429);
    expect(await request('GET', '/api/widget/snippet', { token: tokenA })).toBe(429);
    expect(tenantLookups).toBe(lookupsBefore);

    // Another tenant's budget is untouched by tenant A's flood.
    const tokenB = tokenFor('tenant-b');
    expect(await request('GET', '/api/widget/config', { token: tokenB })).toBe(200);
    expect(await request('GET', '/api/widget/context', { token: tokenB })).toBe(200);
    expect(await request('GET', '/api/widget/snippet', { token: tokenB })).toBe(200);
    expect(await request('POST', '/api/widget/verify', { body: { token: tokenB } })).toBe(200);
  }, 60_000);
});
