/**
 * Security64 (hourly hunt 2026-12-26 07:53): visitor-behavior ingest
 * (POST /api/widget/behavior) was bounded only per IP+tenant
 * (60/min, inline in index.ts). Each batch carries up to 20 events,
 * so rotating source IPs past the per-IP limiter wrote unbounded
 * analytics_events rows for one tenant and poisoned the owner's
 * visitor funnel (fake page_view / add_to_cart / checkout_view)
 * without limit. Its twins already carry per-tenant bounds: chat
 * 100/min per tenant, widget handoff 30/min per tenant (and
 * security63 shared that budget with support request-human).
 * Behavior ingest must carry its own per-tenant bound, generous
 * enough for a busy storefront (300 batches/min) but finite, and
 * one tenant's flood must not consume another tenant's budget.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase, UserRepository, TenantRepository } from '@conversation-engine/saas-core';
import {
  createVisitorBehaviorIngestRoutes,
  visitorBehaviorIpLimiter,
  visitorBehaviorTenantLimiter,
  VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN,
} from '../routes/visitor-behavior';

let db: any;
let server: http.Server;
let port = 0;
let ipCounter = 0;
let tenantA = '';
let tenantB = '';

function post(tenantId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({
      consent: 'not_denied',
      sessionKey: `sess_flood_${ipCounter}`,
      events: [{ type: 'page_view', path: '/' }],
    });
    ipCounter += 1;
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/widget/behavior', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
          // Rotating source IPs: the per-IP limiter must not be the bound.
          'X-Forwarded-For': `198.51.100.${(ipCounter % 250) + 1}`,
          'X-Test-Tenant': tenantId,
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
}

function rowCount(tenantId: string): number {
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM analytics_events WHERE tenant_id = ?',
  ).get(tenantId) as any;
  return Number(row.c);
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const ownerA = userRepo.create({ email: 'owner-a@synthetic.example', password: 'password123', name: 'Owner A' });
  const ownerB = userRepo.create({ email: 'owner-b@synthetic.example', password: 'password123', name: 'Owner B' });
  tenantA = tenantRepo.create({ name: 'Tenant A', ownerId: ownerA.id }).id;
  tenantB = tenantRepo.create({ name: 'Tenant B', ownerId: ownerB.id }).id;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  // Tenant stub stands in for publicChatAuth+requireTenant (verified
  // token tenant); limiters mount in the same order as index.ts.
  app.use('/api/widget/behavior', (req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'];
    next();
  }, visitorBehaviorIpLimiter, visitorBehaviorTenantLimiter,
  createVisitorBehaviorIngestRoutes(db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('security64: POST /api/widget/behavior per-tenant bound', () => {
  it('exports a finite per-tenant cap', () => {
    expect(typeof visitorBehaviorTenantLimiter).toBe('function');
    expect(VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN).toBeGreaterThan(0);
    expect(VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN).toBeLessThanOrEqual(600);
  });

  it('bounds rotating-IP flood for one tenant; other tenant unaffected', async () => {
    const cap = VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN;
    let accepted = 0;
    let rejected = 0;
    for (let i = 0; i < cap + 20; i++) {
      const status = await post(tenantA);
      if (status === 202) accepted += 1;
      else if (status === 429) rejected += 1;
      else throw new Error(`unexpected status ${status}`);
    }
    expect(accepted).toBe(cap);
    expect(rejected).toBe(20);
    expect(rowCount(tenantA)).toBe(cap);

    // Another tenant keeps its own budget.
    expect(await post(tenantB)).toBe(202);
    expect(rowCount(tenantB)).toBe(1);
  }, 60_000);
});
