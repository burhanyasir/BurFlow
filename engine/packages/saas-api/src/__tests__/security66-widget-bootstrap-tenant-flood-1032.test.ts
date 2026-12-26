/**
 * Security66 (supervisor Team 6, 2026-12-26 10:32 PKT): the
 * unauthenticated widget bootstrap pair — GET /api/widget/config/:tenantId
 * and GET /api/widget/public-token — had no per-tenant bound. Config was
 * bounded only by the global 100/min-per-IP limiter and public-token by
 * 60/min per IP+tenant, so rotating source IPs drove unbounded requests
 * against one tenant. Each accepted config request re-reads tenant rows
 * synchronously (branding fallback + hide-branding, several findById/
 * findBySlug calls on the sync bridge in production), re-derives starter
 * options/business profile from the tenant's knowledge chunks, and each
 * public-token request does a tenant lookup + config read + token mint.
 * Twins already carry per-tenant caps: chat 100/min, visitor behavior
 * 300/min, widget handoff 30/min (security63/64). Bootstrap runs once per
 * store page load, so the tenant cap is a generous 600/min per endpoint —
 * finite, and one tenant's flood never consumes another tenant's budget.
 * In production guardPublicWidgetRoutes runs first and sets req.tenantId
 * to the resolved tenant id, so invalid/demo/allowlist-rejected requests
 * burn no budget and slug/id spellings share one bucket.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import * as widgetModule from '../routes/widget';

const EXPECTED_CAP = 600;
const CAP =
  (widgetModule as any).WIDGET_BOOTSTRAP_TENANT_MAX_PER_MIN ?? EXPECTED_CAP;

let server: http.Server;
let port = 0;
let ipCounter = 0;
let tenantLookups = 0;

const TENANTS: Record<string, any> = {
  'tenant-a': { id: 'tenant-a', slug: 'acme-a', name: 'Acme A', subscriptionStatus: 'active' },
  'tenant-b': { id: 'tenant-b', slug: 'acme-b', name: 'Acme B', subscriptionStatus: 'active' },
};

function get(path: string): Promise<number> {
  ipCounter += 1;
  const ip = `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'GET',
        // Rotating source IPs: the per-IP limiters must not be the bound.
        headers: { 'X-Forwarded-For': ip },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end();
  });
}

async function flood(path: string, count: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 50) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(50, count - i) }, () => get(path)),
    );
    statuses.push(...batch);
  }
  return statuses;
}

beforeAll(async () => {
  process.env.WIDGET_SECRET = 'synthetic-test-secret-security66';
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

describe('security66 widget bootstrap per-tenant flood bound', () => {
  it('exports a finite per-tenant bootstrap cap', () => {
    expect(Number.isFinite(CAP)).toBe(true);
    expect(CAP).toBe(EXPECTED_CAP);
  });

  it('config/:tenantId flood from rotating IPs is capped per tenant', async () => {
    const statuses = await flood('/api/widget/config/tenant-a', CAP + 5);
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);

    // Rejected requests must not reach the handler's tenant lookups.
    const lookupsBefore = tenantLookups;
    expect(await get('/api/widget/config/tenant-a')).toBe(429);
    expect(tenantLookups).toBe(lookupsBefore);

    // Another tenant's budget is untouched by tenant A's flood.
    expect(await get('/api/widget/config/tenant-b')).toBe(200);
  }, 60_000);

  it('public-token flood from rotating IPs is capped per tenant', async () => {
    const statuses = await flood('/api/widget/public-token?tenantId=tenant-a', CAP + 5);
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);

    const lookupsBefore = tenantLookups;
    expect(await get('/api/widget/public-token?tenantId=tenant-a')).toBe(429);
    expect(tenantLookups).toBe(lookupsBefore);

    expect(await get('/api/widget/public-token?tenantId=tenant-b')).toBe(200);
  }, 60_000);
});
