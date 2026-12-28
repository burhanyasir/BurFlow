/**
 * fe0753 (Team4 FRONTEND/PRIVACY hunt 2026-12-28): server-side
 * Sec-GPC defence-in-depth for visitor-signal ingest.
 *
 * fe0632 closed the widget side: navigator.globalPrivacyControl
 * stops the widget recording/sending journey signals. But the
 * ingest endpoint (POST /api/widget/behavior) never read the
 * `Sec-GPC: 1` request header browsers (Firefox / DuckDuckGo /
 * Brave) send with every request when GPC is on. Any client that
 * sends signals anyway — stale cached widget bundle from before
 * fe0632, a third-party embed script, a tampered client — had
 * page_view / add_to_cart / checkout_view rows written for a
 * visitor who explicitly opted out. Several US state laws require
 * honouring GPC as an opt-out; the server must drop the batch
 * even when the widget sends it.
 *
 * Contract: Sec-GPC: 1 -> 202 { recorded: 0 }, zero rows, on both
 * the sync and asyncDb record paths, regardless of body consent
 * flag. 202 (not an error) so a flushing widget clears its queue
 * instead of requeueing/retrying the opted-out batch. Normal
 * ingest (no header / Sec-GPC: 0 / non-"1" values) is unchanged.
 * (DNT was untouched here; fe0832 later added the same server-side
 * drop for `DNT: 1` — see fe0832-dnt-server-ingest.test.ts.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase, UserRepository, TenantRepository } from '@conversation-engine/saas-core';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';

let db: any;
let server: http.Server;
let port = 0;
let tenantA = '';
let seq = 0;

function post(
  headers: Record<string, string>,
  body?: any,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    seq += 1;
    const data = JSON.stringify(body ?? {
      consent: 'not_denied',
      sessionKey: `sess_gpc_${seq}`,
      events: [
        { type: 'page_view', path: '/products/vest', pageType: 'product' },
        { type: 'add_to_cart', path: '/products/vest', pageType: 'product' },
      ],
    });
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/widget/behavior', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
          'X-Test-Tenant': tenantA,
          ...headers,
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
  const owner = userRepo.create({ email: 'owner-gpc@synthetic.example', password: 'password123', name: 'Owner GPC' });
  tenantA = tenantRepo.create({ name: 'Tenant GPC', ownerId: owner.id }).id;
  const app = express();
  app.use(express.json());
  // Tenant stub stands in for publicChatAuth+requireTenant (verified
  // token tenant), same as security64.
  const tenantStub = (req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'];
    next();
  };
  app.use('/api/widget/behavior', tenantStub, createVisitorBehaviorIngestRoutes(db));
  // Async path: a pool stub that fails the test if ingest touches it.
  const explodingAsyncDb: any = {
    query: async () => { throw new Error('asyncDb must not be touched under Sec-GPC: 1'); },
  };
  app.use('/api/widget/behavior-async', tenantStub,
    createVisitorBehaviorIngestRoutes(db, explodingAsyncDb));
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

describe('fe0753: POST /api/widget/behavior honours Sec-GPC: 1 server-side', () => {
  it('drops the batch: 202 recorded 0, zero rows written', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': '1' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('wins over a granted consent flag in the body', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': '1' }, {
      consent: 'granted',
      sessionKey: 'sess_gpc_granted',
      events: [{ type: 'checkout_view', path: '/checkout', pageType: 'checkout' }],
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('tolerates surrounding whitespace in the header value', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': ' 1 ' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('never touches the asyncDb record path under Sec-GPC: 1', async () => {
    const before = rowCount();
    const data = JSON.stringify({
      consent: 'not_denied',
      sessionKey: 'sess_gpc_async',
      events: [{ type: 'page_view', path: '/' }],
    });
    const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/widget/behavior-async', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(data)),
            'X-Test-Tenant': tenantA,
            'Sec-GPC': '1',
          },
        },
        (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({
            status: resp.statusCode || 0,
            body: raw ? JSON.parse(raw) : null,
          }));
        },
      );
      r.on('error', reject);
      r.end(data);
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('normal ingest unchanged: no Sec-GPC header records as before', async () => {
    const before = rowCount();
    const res = await post({});
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('normal ingest unchanged: Sec-GPC: 0 records as before', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': '0' });
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('non-"1" Sec-GPC values are not an opt-out (spec defines only "1")', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': 'true' });
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('DNT: 1 alone now also drops server-side (fe0832 superseded the old record expectation)', async () => {
    const before = rowCount();
    const res = await post({ DNT: '1' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });
});
