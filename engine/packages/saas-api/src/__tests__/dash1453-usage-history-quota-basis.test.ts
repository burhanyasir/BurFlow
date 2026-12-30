import { describe, it, expect } from 'vitest';
import express from 'express';
import { createActivationRoutes } from '../routes/admin-activation';

// dash1453 — Insights "Usage history" judged every past month
// against the tenant's CURRENT plan. GET /admin/usage/history
// applied getPlanConfig(effectivePlanId(sub)).conversationLimit to
// all 12 months, but no per-period plan/limit is stored anywhere
// (usage_records has no plan column, subscriptions keep only the
// current row). A tenant who upgraded Free -> Pro saw a month that
// had blown the 100-conversation Free limit re-labelled "Within
// limit" at 1.5% of 10,000; a downgrade invented "Over limit"
// months that never happened. Only the current period may carry
// the current plan's quota/percent; other periods ship nulls, and
// the payload names the current period so the page never has to
// guess which row the quota belongs to.

function periodOffset(monthsAgo: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
  return d.toISOString().slice(0, 7);
}

function app() {
  const current = periodOffset(0);
  const past = periodOffset(2);
  const future = periodOffset(-1);
  const counts: Record<string, number> = { [current]: 500, [past]: 150, [future]: 10 };
  const records = [future, current, past].map((period) => ({ period, messagesUsed: 1 }));
  const usageRepo = {
    listByTenant: () => ({ records, total: records.length }),
    countByMonth: (_t: string, period: string) => counts[period] ?? 0,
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
    // Upgraded to Pro (10,000/month) after the past month ran on Free.
    { findByTenant: () => ({ plan: 'pro', status: 'active' }) } as any,
    {} as any, {} as any,
  ));
  return { expressApp, current, past, future };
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

describe('dash1453 usage history quota basis', () => {
  it('only the current period carries the current plan quota/percent', async () => {
    const { expressApp, current, past } = app();
    const res = await get(expressApp, '/api/admin/usage/history');
    expect(res.status).toBe(200);
    expect(res.body.currentPeriod).toBe(current);
    const cur = res.body.history.find((h: any) => h.month === current);
    expect(cur.conversations).toBe(500);
    expect(cur.quota).toBe(10000);
    expect(cur.percent).toBe(5);
    const old = res.body.history.find((h: any) => h.month === past);
    expect(old.conversations).toBe(150);
    // 150 was over the Free limit then; it must not be re-judged
    // against today's Pro limit (nor any invented limit).
    expect(old.quota).toBeNull();
    expect(old.percent).toBeNull();
  });

  it('a future-dated period gets no quota either', async () => {
    const { expressApp, future } = app();
    const res = await get(expressApp, '/api/admin/usage/history');
    const row = res.body.history.find((h: any) => h.month === future);
    expect(row.quota).toBeNull();
    expect(row.percent).toBeNull();
  });
});
