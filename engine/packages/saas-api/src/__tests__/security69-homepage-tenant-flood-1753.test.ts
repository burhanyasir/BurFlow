/**
 * Security69 (OPS 2026-12-26 17:53 PKT): GET /api/widget/homepage-tenant
 * was the last unauthenticated widget bootstrap endpoint with no bound
 * beyond the global 100/min-per-IP limiter — guardPublicWidgetRoutes
 * passes it straight through and the route carried no limiter, so
 * rotating source IPs drove unbounded requests. Every accepted request
 * re-resolves the env-configured homepage tenant with synchronous
 * tenantRepo lookups (findById, then findBySlug on a miss). Its twins
 * already carry ceilings: config/:tenantId and public-token 600/min per
 * tenant (security66), token-authed reads 600/min per tenant
 * (security67), chat history 3000/min per tenant (security68). The
 * homepage tenant is a single env-fixed workspace, so the ceiling is
 * one constant bucket at the same generous bootstrap size, 600/min —
 * one call per homepage page load, finite under IP rotation, and
 * rejected requests must run zero tenant lookups.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import * as widgetModule from '../routes/widget';

const EXPECTED_CAP = 600;
const CAP =
  (widgetModule as any).HOMEPAGE_TENANT_MAX_PER_MIN ?? EXPECTED_CAP;

let server: http.Server;
let port = 0;
let ipCounter = 0;
let tenantLookups = 0;
const savedEnv = process.env.HOMEPAGE_WIDGET_TENANT_ID;

function get(path: string): Promise<{ status: number; body: string }> {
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
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body }));
      },
    );
    r.on('error', reject);
    r.end();
  });
}

beforeAll(async () => {
  process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home';
  const tenantRepo = {
    findById: (id: string) => {
      tenantLookups += 1;
      return id === 'tenant-home'
        ? { id: 'tenant-home', slug: 'burflow-home', name: 'Home', subscriptionStatus: 'active' }
        : null;
    },
    findBySlug: () => { tenantLookups += 1; return null; },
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
  if (savedEnv === undefined) delete process.env.HOMEPAGE_WIDGET_TENANT_ID;
  else process.env.HOMEPAGE_WIDGET_TENANT_ID = savedEnv;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security69 homepage-tenant flood bound', () => {
  it('exports the bootstrap-sized ceiling', () => {
    expect((widgetModule as any).HOMEPAGE_TENANT_MAX_PER_MIN).toBe(EXPECTED_CAP);
  });

  it('rotating-IP flood is capped and rejected requests run zero lookups', async () => {
    const statuses: number[] = [];
    let firstBody = '';
    for (let i = 0; i < CAP + 5; i += 50) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(50, CAP + 5 - i) }, () => get('/api/widget/homepage-tenant')),
      );
      if (i === 0) firstBody = batch[0].body;
      statuses.push(...batch.map((b) => b.status));
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    expect(JSON.parse(firstBody)).toEqual({ tenantId: 'burflow-home' });
    // One findById per accepted request; the 5 rejected ran none.
    expect(tenantLookups).toBe(CAP);
  });
});
