/**
 * fe0832 (Team4 FRONTEND/PRIVACY supervisor 2026-12-28): server-side
 * DNT defence-in-depth for visitor-signal ingest, next after fe0753
 * (Sec-GPC).
 *
 * The widget honours Do Not Track widget-side
 * (navigator.doNotTrack === '1' in behavior.ts browserOptedOut),
 * and fe0753 made the ingest endpoint honour `Sec-GPC: 1`
 * server-side — but the endpoint still never read the `DNT: 1`
 * request header browsers send on every request when DNT is on.
 * A stale cached widget bundle from before the widget-side check,
 * a third-party embed script, or a tampered client could still get
 * page_view / add_to_cart / checkout_view rows written for a
 * visitor who explicitly opted out, whatever consent flag the body
 * claimed.
 *
 * Contract mirrors fe0753 exactly: DNT: 1 -> 202 { recorded: 0 },
 * zero rows, before validation, on both the sync and asyncDb
 * record paths, regardless of body consent flag. 202 (not an
 * error) so a flushing widget clears its queue instead of
 * requeueing the opted-out batch. Only the spec value "1"
 * (whitespace-tolerant, same as the widget's === '1' check) is an
 * opt-out; DNT: 0 / absent / non-"1" values ingest unchanged, and
 * either opt-out signal (Sec-GPC or DNT) alone drops the batch.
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
  path = '/api/widget/behavior',
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    seq += 1;
    const data = JSON.stringify(body ?? {
      consent: 'not_denied',
      sessionKey: `sess_dnt_${seq}`,
      events: [
        { type: 'page_view', path: '/products/vest', pageType: 'product' },
        { type: 'add_to_cart', path: '/products/vest', pageType: 'product' },
      ],
    });
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'POST',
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
  const owner = userRepo.create({ email: 'owner-dnt@synthetic.example', password: 'password123', name: 'Owner DNT' });
  tenantA = tenantRepo.create({ name: 'Tenant DNT', ownerId: owner.id }).id;
  const app = express();
  app.use(express.json());
  // Tenant stub stands in for publicChatAuth+requireTenant (verified
  // token tenant), same as security64 / fe0753.
  const tenantStub = (req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'];
    next();
  };
  app.use('/api/widget/behavior', tenantStub, createVisitorBehaviorIngestRoutes(db));
  // Async path: a pool stub that fails the test if ingest touches it.
  const explodingAsyncDb: any = {
    query: async () => { throw new Error('asyncDb must not be touched under DNT: 1'); },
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

describe('fe0832: POST /api/widget/behavior honours DNT: 1 server-side', () => {
  it('drops the batch: 202 recorded 0, zero rows written', async () => {
    const before = rowCount();
    const res = await post({ DNT: '1' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('wins over a granted consent flag in the body', async () => {
    const before = rowCount();
    const res = await post({ DNT: '1' }, {
      consent: 'granted',
      sessionKey: 'sess_dnt_granted',
      events: [{ type: 'checkout_view', path: '/checkout', pageType: 'checkout' }],
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('tolerates surrounding whitespace in the header value', async () => {
    const before = rowCount();
    const res = await post({ DNT: ' 1 ' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('drops before validation: malformed body under DNT: 1 still 202 recorded 0', async () => {
    const before = rowCount();
    const res = await post({ DNT: '1' }, { consent: 'granted', events: 'not-an-array' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('never touches the asyncDb record path under DNT: 1', async () => {
    const before = rowCount();
    const res = await post({ DNT: '1' }, {
      consent: 'not_denied',
      sessionKey: 'sess_dnt_async',
      events: [{ type: 'page_view', path: '/' }],
    }, '/api/widget/behavior-async');
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('either signal alone drops: Sec-GPC: 0 + DNT: 1', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': '0', DNT: '1' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });

  it('normal ingest unchanged: no DNT header records as before', async () => {
    const before = rowCount();
    const res = await post({});
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('normal ingest unchanged: DNT: 0 records as before', async () => {
    const before = rowCount();
    const res = await post({ DNT: '0' });
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('non-"1" DNT values are not an opt-out (widget checks === "1" only)', async () => {
    const before = rowCount();
    const res = await post({ DNT: 'true' });
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(2);
    expect(rowCount()).toBe(before + 2);
  });

  it('guard: Sec-GPC: 1 still drops when DNT: 0 (fe0753 unchanged)', async () => {
    const before = rowCount();
    const res = await post({ 'Sec-GPC': '1', DNT: '0' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ recorded: 0 });
    expect(rowCount()).toBe(before);
  });
});
