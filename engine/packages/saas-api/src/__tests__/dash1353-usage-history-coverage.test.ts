import { describe, it, expect } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createBillingRoutes } from '../routes/billing';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

// dash1353 — monthly usage history silently capped at newest 12.
// UsageRepository.listByTenant defaults to limit 12 (period DESC) and
// returns the full month total beside the page, but GET /billing/usage
// and the owner tenant detail both discarded that total: a tenant past
// 12 months saw a "Usage history" / "Messages used per month" surface
// reading as complete with older months silently gone and no coverage
// shipped to disclose the cut. Both payloads must carry the total
// (complete histories total === shown, empty honest 0).

function months(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11 - i, 1));
    return {
      period: d.toISOString().slice(0, 7),
      messagesUsed: 100 - i,
      tokensUsed: 0,
      costUsd: 0,
    };
  });
}

async function get(app: express.Express, path: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      http.get({ hostname: '127.0.0.1', port, path }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
    });
  });
}

function billingApp(totalMonths: number) {
  const all = months(totalMonths);
  const usageRepo = {
    listByTenant: (_t: string, _p = 1, limit = 12) => ({
      records: all.slice(0, limit),
      total: all.length,
    }),
  };
  const app = express();
  app.use((req: any, _res, next) => { req.tenantId = 't1'; next(); });
  app.use('/api/billing', createBillingRoutes(
    { findByTenant: () => null } as any,
    {} as any, {} as any, {} as any, {} as any,
    { countByMonth: () => [] } as any,
    usageRepo as any,
    { listByTenant: () => [] } as any,
  ));
  return app;
}

describe('dash1353 usage history coverage total', () => {
  it('billing usage ships total months past the 12-month cap', async () => {
    const res = await get(billingApp(30), '/api/billing/usage');
    expect(res.status).toBe(200);
    expect(res.body.usage).toHaveLength(12);
    expect(res.body.usageTotalMonths).toBe(30);
  });

  it('billing usage total equals shown when complete, honest 0 when empty', async () => {
    const complete = await get(billingApp(5), '/api/billing/usage');
    expect(complete.body.usage).toHaveLength(5);
    expect(complete.body.usageTotalMonths).toBe(5);
    const empty = await get(billingApp(0), '/api/billing/usage');
    expect(empty.body.usageTotalMonths).toBe(0);
  });

  it('owner tenant detail ships history total past the cap', async () => {
    process.env.OWNER_EMAIL = 'owner@example.com';
    const all = months(30);
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const tenant = { id: tenantId, ownerId: 'u1', name: 'T', slug: 't', plan: 'free', subscriptionStatus: 'active', subscriptionPeriodEnd: null, customDomain: null, notificationEmail: null, createdAt: null };
    const app = express();
    app.use('/api/owner', createOwnerAdminRoutes(
      { findById: () => ({ id: 'u1', email: 'owner@example.com', name: 'O', emailVerified: true, tokenVersion: 0 }) } as any,
      { findById: () => tenant } as any,
      { listByTenant: () => ({ conversations: [], total: 0 }), listActiveByTenant: () => [] } as any,
      {
        listByTenant: (_t: string, _p = 1, limit = 12) => ({ records: all.slice(0, limit), total: all.length }),
        getCurrentMonthConversations: () => 0,
      } as any,
      { listByTenant: () => [] } as any,
      { listByTenant: () => [], countByStatus: () => ({}) } as any,
      { findByTenant: () => [] } as any,
      {} as any,
      { findByTenant: () => null } as any,
      {} as any,
      { findByTenant: () => ({ leads: [], total: 0 }) } as any,
      {} as any,
      { findByTenant: () => [] } as any,
      'test-secret',
      {} as any,
      {} as any,
    ));
    const token = jwt.sign({ sub: 'u1', role: 'owner', panel: 'owner', email: 'owner@example.com', tv: 0 }, 'test-secret');
    const res = await new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: `/api/owner/tenants/${tenantId}`, headers: { Authorization: `Bearer ${token}` } }, (r: any) => {
          let data = '';
          r.on('data', (c: string) => (data += c));
          r.on('end', () => { server.close(); resolve({ status: r.statusCode, body: data ? JSON.parse(data) : null }); });
        });
      });
    });
    expect(res.status).toBe(200);
    expect(res.body.usage.history).toHaveLength(12);
    expect(res.body.usage.historyTotal).toBe(30);
  });
});
