import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createTenantRoutes } from '../routes/tenants';

// Slice A (dec30): owner-facing tenant currency. PUT accepts a
// supported ISO code, null clears back to KB detection, invalid is
// a 400 and never stored; GET echoes the field.
let server: http.Server;
let base: string;
let tenant: any;
let updates: any[];

function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, json: raw ? JSON.parse(raw) : null }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

beforeEach(async () => {
  tenant = {
    id: 'tenant-cur123', name: 'Euro Shop', slug: 'euro-shop', ownerId: 'user-1',
    plan: 'free', subscriptionStatus: 'trialing', currency: null,
    settings: {}, createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z',
  };
  updates = [];
  const tenantRepo = {
    findById: (id: string) => (id === tenant.id ? tenant : null),
    findByOwner: () => [tenant],
    roleForUser: () => 'owner',
    update: (id: string, data: any) => {
      updates.push(data);
      if (data.name !== undefined) tenant.name = data.name;
      if (data.settings !== undefined) tenant.settings = data.settings;
      if (data.currency !== undefined) tenant.currency = data.currency;
      return tenant;
    },
  } as any;
  const userRepo = { findById: () => ({ id: 'user-1', email: 'o@test.com', emailVerified: true }) } as any;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.user = { sub: 'user-1', email: 'o@test.com' }; next(); });
  app.use('/api/tenants', createTenantRoutes(tenantRepo, userRepo, 'test-secret'));
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterEach(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

describe('tenant currency dec30 — tenants route', () => {
  it('PUT sets a supported currency and GET echoes it', async () => {
    const put = await call('PUT', '/api/tenants/tenant-cur123', { currency: 'eur' });
    expect(put.status).toBe(200);
    expect(put.json.tenant.currency).toBe('EUR');
    const get = await call('GET', '/api/tenants/tenant-cur123');
    expect(get.json.tenant.currency).toBe('EUR');
  });

  it('PUT null clears back to KB detection', async () => {
    await call('PUT', '/api/tenants/tenant-cur123', { currency: 'GBP' });
    const put = await call('PUT', '/api/tenants/tenant-cur123', { currency: null });
    expect(put.status).toBe(200);
    expect(put.json.tenant.currency).toBeNull();
  });

  it('PUT invalid currency is 400 and never stored', async () => {
    const put = await call('PUT', '/api/tenants/tenant-cur123', { currency: 'XXX' });
    expect(put.status).toBe(400);
    expect(tenant.currency).toBeNull();
    expect(updates).toHaveLength(0);
  });

  it('PUT without currency leaves it untouched', async () => {
    await call('PUT', '/api/tenants/tenant-cur123', { currency: 'USD' });
    const put = await call('PUT', '/api/tenants/tenant-cur123', { name: 'Renamed' });
    expect(put.status).toBe(200);
    expect(put.json.tenant.currency).toBe('USD');
  });
});
