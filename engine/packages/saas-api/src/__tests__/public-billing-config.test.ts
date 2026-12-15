import { describe, it, expect } from 'vitest';
import express from 'express';
import { createPublicRoutes } from '../routes/public';

// The marketing pricing page reads this unauthenticated endpoint so its
// "checkout not configured" notice reflects server-side Whop config,
// not only VITE_WHOP_CHECKOUT_* values baked into the frontend bundle.
describe('Public billing config', () => {
  it('reports canonical monthly/yearly prices without checkout URLs', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/public', createPublicRoutes({} as any, {} as any));

    const { status, body } = await new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/api/public/billing-config' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          });
        });
      });
    });

    expect(status).toBe(200);
    expect(body.provider).toBe('whop');
    expect(typeof body.checkoutConfigured).toBe('boolean');
    const byId = Object.fromEntries(body.plans.map((p: any) => [p.id, p]));
    expect([byId.free.priceMonthly, byId.free.priceYearly]).toEqual([0, 0]);
    expect([byId.starter.priceMonthly, byId.starter.priceYearly]).toEqual([29, 278]);
    expect([byId.pro.priceMonthly, byId.pro.priceYearly]).toEqual([49, 470]);
    expect([byId.advanced.priceMonthly, byId.advanced.priceYearly]).toEqual([99, 950]);
    // No purchase URLs or Whop plan ids leak to unauthenticated callers.
    expect(JSON.stringify(body)).not.toMatch(/whop\.com|plan_/);
  });
});
