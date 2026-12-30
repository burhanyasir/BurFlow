import { describe, it, expect } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createBillingRoutes } from '../routes/billing';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as core from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * dash0653-dec29 — payment history silently capped at newest 20+20.
 *
 * InvoiceRepository/PaymentRepository.findByTenant default to limit 20
 * (created_at DESC) and return the full total beside the page, but
 * GET /billing/payment-history discarded both totals and the Billing
 * "Payment history" table rendered the capped rows as the complete
 * record: past ~20 monthly payments older invoices/payments vanished
 * with no sign they exist (the usage-history twin right above it got
 * its coverage note in dash1353; payment history did not).
 *
 * Fix: the route ships invoicesTotal/paymentsTotal and a shared core
 * note names each cut separately; complete histories stay silent and
 * legacy/corrupt totals invent nothing.
 */
const FRONTEND = join(__dirname, '../../../../../frontend/src');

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

function billingApp(invoiceTotal: number, paymentTotal: number) {
  const rows = (n: number, kind: string) =>
    Array.from({ length: n }, (_, i) => ({ id: `${kind}-${i}` }));
  const invoiceRepo = {
    findByTenant: (_t: string, _p = 1, limit = 20) => ({
      invoices: rows(Math.min(invoiceTotal, limit), 'inv'),
      total: invoiceTotal,
    }),
  };
  const paymentRepo = {
    findByTenant: (_t: string, _p = 1, limit = 20) => ({
      payments: rows(Math.min(paymentTotal, limit), 'pay'),
      total: paymentTotal,
    }),
  };
  const app = express();
  app.use((req: any, _res, next) => {
    req.tenantId = 't1';
    req.user = { sub: 'u1', role: 'owner' };
    next();
  });
  app.use('/api/billing', createBillingRoutes(
    { findByTenant: () => null } as any,
    { roleForUser: () => 'owner' } as any,
    invoiceRepo as any,
    paymentRepo as any,
    {} as any, {} as any, {} as any, {} as any,
  ));
  return app;
}

describe('dash0653-dec29 payment history coverage', () => {
  it('route ships both totals past the 20-row caps', async () => {
    const res = await get(billingApp(35, 28), '/api/billing/payment-history');
    expect(res.status).toBe(200);
    expect(res.body.invoices).toHaveLength(20);
    expect(res.body.payments).toHaveLength(20);
    expect(res.body.invoicesTotal).toBe(35);
    expect(res.body.paymentsTotal).toBe(28);
  });

  it('route totals equal shown when complete, honest 0 when empty', async () => {
    const complete = await get(billingApp(3, 2), '/api/billing/payment-history');
    expect(complete.body.invoicesTotal).toBe(3);
    expect(complete.body.paymentsTotal).toBe(2);
    const empty = await get(billingApp(0, 0), '/api/billing/payment-history');
    expect(empty.body.invoicesTotal).toBe(0);
    expect(empty.body.paymentsTotal).toBe(0);
  });

  it('note names each cut separately', () => {
    const note = (core as any).paymentHistoryCoverageNote(20, 35, 20, 28);
    expect(note).toContain('20 of 35 invoices');
    expect(note).toContain('20 of 28 payments');
    expect(note).toMatch(/older/i);
  });

  it('note names a one-sided cut only', () => {
    const note = (core as any).paymentHistoryCoverageNote(20, 35, 4, 4);
    expect(note).toContain('20 of 35 invoices');
    expect(note).not.toContain('payments');
  });

  it('note stays silent when complete and invents nothing on legacy/corrupt totals', () => {
    const fn = (core as any).paymentHistoryCoverageNote;
    expect(fn(3, 3, 2, 2)).toBeNull();
    expect(fn(0, 0, 0, 0)).toBeNull();
    expect(fn(20, undefined, 20, null)).toBeNull();
    expect(fn(20, 12, 20, Number.NaN)).toBeNull();
    expect(fn(20, 35.5, 20, '28')).toBeNull();
  });

  it('billing page renders the shared note and carries the totals type', () => {
    const src = readFileSync(
      join(FRONTEND, 'pages/admin/billing/BillingDashboard.tsx'), 'utf8');
    expect(src).toContain('paymentHistoryCoverageNote');
    expect(src).toContain('invoicesTotal');
    expect(src).toContain('paymentsTotal');
  });
});
