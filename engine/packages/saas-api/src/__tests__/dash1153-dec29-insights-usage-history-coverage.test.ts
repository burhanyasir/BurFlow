import { describe, it, expect } from 'vitest';
import express from 'express';
import { createActivationRoutes } from '../routes/admin-activation';

// dash1153-dec29 — Insights "Usage history" silently capped at 12.
// UsageRepository.listByTenant pages the newest 12 months and returns
// the full month total beside the page. dash1353 shipped that total
// on GET /billing/usage and the owner tenant detail, but
// GET /admin/usage/history (the Insights page's source) still
// returned a bare array of the capped page and dropped the total —
// a tenant past 12 months saw a history reading as complete with
// older months silently gone and nothing shipped to disclose it.
// The payload must carry the total beside the rows (complete
// histories total === shown, empty honest 0).

function months(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11 - i, 1));
    return { period: d.toISOString().slice(0, 7), messagesUsed: 100 - i };
  });
}

function app(totalMonths: number) {
  const all = months(totalMonths);
  const usageRepo = {
    listByTenant: (_t: string, _p = 1, limit = 12) => ({
      records: all.slice(0, limit),
      total: all.length,
    }),
    countByMonth: (_t: string, period: string) =>
      all.findIndex((m) => m.period === period) + 1,
  };
  const tenantRepo = {
    roleForUser: () => 'owner',
    findById: () => ({ id: 't1' }),
  };
  const expressApp = express();
  expressApp.use((req: any, _res, next) => {
    req.tenantId = 't1';
    req.user = { sub: 'u1', role: 'owner', tenantId: 't1' };
    next();
  });
  expressApp.use('/api/admin', createActivationRoutes(
    {} as any, {} as any, {} as any, {} as any, {} as any,
    tenantRepo as any,
    usageRepo as any,
    { findByTenant: () => null } as any,
    {} as any, {} as any,
  ));
  return expressApp;
}

async function get(expressApp: express.Express, path: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = expressApp.listen(0, () => {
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

describe('dash1153-dec29 insights usage history coverage', () => {
  it('ships total months past the 12-month cap beside the rows', async () => {
    const res = await get(app(30), '/api/admin/usage/history');
    expect(res.status).toBe(200);
    expect(res.body.history).toHaveLength(12);
    expect(res.body.totalMonths).toBe(30);
    // Row contract unchanged for the Insights table.
    expect(res.body.history[0]).toMatchObject({
      month: '2026-12', conversations: 1,
    });
    expect(typeof res.body.history[0].quota).toBe('number');
    expect(typeof res.body.history[0].percent).toBe('number');
  });

  it('total equals shown when complete, honest 0 when empty', async () => {
    const complete = await get(app(5), '/api/admin/usage/history');
    expect(complete.body.history).toHaveLength(5);
    expect(complete.body.totalMonths).toBe(5);
    const empty = await get(app(0), '/api/admin/usage/history');
    expect(empty.body.history).toEqual([]);
    expect(empty.body.totalMonths).toBe(0);
  });
});
