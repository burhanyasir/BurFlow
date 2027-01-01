import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { requireTenant, enforceTenantAccess } from '../middleware/tenant';

// Team 6/7 secops0432 fresh probe class: conflicting tenant identifiers
// in ONE request. requireTenant picked the first supplied identifier
// (params > query > header) and enforceTenantAccess the first of
// (param, body), silently ignoring a second identifier naming a
// DIFFERENT tenant. The guard then validated tenant A while a handler
// reading the other source would act on tenant B — the stated contract
// ("a client-supplied tenant that differs from the claim is rejected
// outright") must hold for every supplied identifier, not the first.
const A = 'tenant-aaaa';
const B = 'tenant-bbbb';

const tenantRepo = {
  findById: (id: string) =>
    id === A || id === B ? { id, slug: id, ownerId: 'user-1' } : null,
  hasTenantAccess: (tenantId: string, userId: string) =>
    tenantId === A && userId === 'user-1',
  roleForUser: (tenantId: string, userId: string) =>
    tenantId === A && userId === 'user-1' ? 'owner' : null,
};

let server: http.Server;
let port: number;

function request(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method,
        headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let body: any = raw;
          try { body = JSON.parse(raw); } catch { /* keep raw */ }
          resolve({ status: res.statusCode || 0, body });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Synthetic authenticated user: JWT claim tenant A (set the way the
  // auth middleware sets it), unless x-test-user: none.
  app.use((req: any, _res: any, next: any) => {
    if (req.headers['x-test-user'] !== 'none') {
      req.user = { sub: 'user-1', email: 'a@example.test', tenantId: A, role: 'owner' };
      req.tenantId = A;
    }
    next();
  });
  app.get('/guard/:tenantId', requireTenant(tenantRepo as any), (req: any, res: any) =>
    res.json({ ok: true, tenantId: req.tenantId }));
  app.get('/guard', requireTenant(tenantRepo as any), (req: any, res: any) =>
    res.json({ ok: true, tenantId: req.tenantId }));
  app.post('/enforce/:tenantId', enforceTenantAccess(), (req: any, res: any) =>
    res.json({ ok: true, tenantId: req.tenantId, bodyTenantId: req.body?.tenantId ?? null }));
  app.post('/enforce', enforceTenantAccess(), (req: any, res: any) =>
    res.json({ ok: true, tenantId: req.tenantId }));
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

describe('secops0432: conflicting tenant identifiers', () => {
  it('requireTenant: param A + query B is rejected, not first-wins', async () => {
    const res = await request('GET', `/guard/${A}?tenantId=${B}`);
    expect(res.status).toBe(403);
  });

  it('requireTenant: query A + header B is rejected, not first-wins', async () => {
    const res = await request('GET', `/guard?tenantId=${A}`, { headers: { 'x-tenant-id': B } });
    expect(res.status).toBe(403);
  });

  it('requireTenant: param B + query A is rejected (foreign first)', async () => {
    const res = await request('GET', `/guard/${B}?tenantId=${A}`);
    expect(res.status).toBe(403);
  });

  it('requireTenant: agreeing identifiers (param+query+header all A) still pass', async () => {
    const res = await request('GET', `/guard/${A}?tenantId=${A}`, { headers: { 'x-tenant-id': A } });
    expect(res.status).toBe(200);
    expect(res.body.tenantId).toBe(A);
  });

  it('requireTenant: single foreign identifier still rejected (existing rule)', async () => {
    const res = await request('GET', '/guard', { headers: { 'x-tenant-id': B } });
    expect(res.status).toBe(403);
  });

  it('enforceTenantAccess: param A + body B is rejected, not first-wins', async () => {
    const res = await request('POST', `/enforce/${A}`, { body: { tenantId: B } });
    expect(res.status).toBe(403);
  });

  it('enforceTenantAccess: param A + body A passes; body-only B rejected', async () => {
    const ok = await request('POST', `/enforce/${A}`, { body: { tenantId: A } });
    expect(ok.status).toBe(200);
    const bad = await request('POST', '/enforce', { body: { tenantId: B } });
    expect(bad.status).toBe(403);
  });

  it('enforceTenantAccess: non-string body tenantId (array/object) never matches', async () => {
    const arr = await request('POST', '/enforce', { body: { tenantId: [A] } });
    expect(arr.status).toBe(403);
    const obj = await request('POST', `/enforce/${A}`, { body: { tenantId: { id: A } } });
    expect(obj.status).toBe(403);
  });
});
