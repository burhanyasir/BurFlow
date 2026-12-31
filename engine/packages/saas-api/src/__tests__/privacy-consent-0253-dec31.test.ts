/**
 * Privacy consent gate 2026-12-31 (server half): consent-granted-only.
 * The ingest validator accepted 'not_denied' (no opt-out signal) as
 * consent, so a stale cached widget still on the opt-out model could
 * record visitors who never granted anything. Now only an explicit
 * 'granted' marker records; not_denied / denied / missing are dropped
 * at validation and at the route (400, zero rows).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase, UserRepository, TenantRepository } from '@conversation-engine/saas-core';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';
import { validateVisitorBatch } from '../services/visitor-behavior';

let db: any;
let server: http.Server;
let port = 0;
let tenantA = '';
let seq = 0;

function post(body: any): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/widget/behavior', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
          'X-Test-Tenant': tenantA,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({
          status: res.statusCode || 0,
          body: raw ? JSON.parse(raw) : null,
        }));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
}

function batch(consent?: string) {
  seq += 1;
  return {
    ...(consent === undefined ? {} : { consent }),
    sessionKey: `sess_consent_${seq}`,
    events: [{ type: 'page_view', path: '/products/vest', pageType: 'product' }],
  };
}

function rowCount(): number {
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM analytics_events WHERE tenant_id = ?',
  ).get(tenantA) as any;
  return Number(row.c);
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({ email: 'owner-consent@synthetic.example', password: 'password123', name: 'Owner Consent' });
  tenantA = tenantRepo.create({ name: 'Tenant Consent', ownerId: owner.id }).id;
  const app = express();
  app.use(express.json());
  const tenantStub = (req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'];
    next();
  };
  app.use('/api/widget/behavior', tenantStub, createVisitorBehaviorIngestRoutes(db));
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

describe('privacy-consent-0253 server gate', () => {
  it('validator: only granted passes', () => {
    expect(validateVisitorBatch(batch('granted'), tenantA).ok).toBe(true);
    expect(validateVisitorBatch(batch('not_denied'), tenantA).ok).toBe(false);
    expect(validateVisitorBatch(batch('denied'), tenantA).ok).toBe(false);
    expect(validateVisitorBatch(batch(undefined), tenantA).ok).toBe(false);
  });

  it('route: non-granted batches record zero rows, granted records', async () => {
    const before = rowCount();
    for (const consent of ['not_denied', 'denied', undefined]) {
      const res = await post(batch(consent));
      expect(res.status).toBe(400);
    }
    expect(rowCount()).toBe(before);

    const ok = await post(batch('granted'));
    expect(ok.status).toBe(202);
    expect(rowCount()).toBe(before + 1);
  });
});
