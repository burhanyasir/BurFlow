import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'module';
// node:sqlite via createRequire: the donor Vite predates the
// node:sqlite builtin and tries to resolve it as a package.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import {
  decideCatalogueLiveAnswer, type CatalogueLiveRow,
} from '../services/catalogue-live';
import { createCatalogueRoutes } from '../routes/catalogue';
import {
  syncCatalogueFromTexts,
} from '@conversation-engine/saas-core';

/**
 * Fasttrack basket/catalogue dec30 — shadow->live gate +
 * owner conflict queue API. Unseen shapes per vertical; the
 * gate must replace only missing/wrong/single legacy totals
 * and money stated for a conflicted product, never a working
 * legacy answer, a mixed basket, or another tenant's rows.
 */
const row = (over: Partial<CatalogueLiveRow>): CatalogueLiveRow => ({
  productId: 'dog cooling vest', tenantId: 't1',
  title: 'Dog Cooling Vest', form: 'single', units: 1,
  priceCents: 5995, currency: 'AUD', variant: null,
  status: 'active', approvedByOwner: false, ...over,
});
const VEST = [
  row({}),
  row({ form: 'pack2', units: 2, priceCents: 9995 }),
  row({
    productId: 'dog car hammock', title: 'Dog Car Hammock',
    priceCents: 7995,
  }),
];

describe('catalogue live gate', () => {
  it('quote replaces a single-price legacy answer (3 vest)', () => {
    const d = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'The Dog Cooling Vest is A$59.95.',
      tenantId: 't1', rows: VEST, mode: 'live',
    });
    expect(d.applied).toBe(true);
    expect(d.answer).toContain('A$159.90');
  });

  it('quote replaces a decline (consultant single session)', () => {
    const d = decideCatalogueLiveAnswer({
      message: 'strategy session ki price kitni hai?',
      legacyAnswer: "I don't have that price listed.",
      tenantId: 't1', mode: 'live',
      rows: [row({
        productId: 'strategy consultation',
        title: 'Strategy Consultation', form: 'service',
        priceCents: 15000, currency: 'USD',
      })],
    });
    expect(d.applied).toBe(true);
    expect(d.answer).toContain('US$150.00');
  });

  it('legacy total already correct stays (richer answer wins)', () => {
    const legacy = 'The total for 3 vests is A$159.90 with free shipping.';
    const d = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: legacy, tenantId: 't1', rows: VEST, mode: 'live',
    });
    expect(d.applied).toBe(false);
    expect(d.answer).toBe(legacy);
  });

  it('mixed basket never hijacked by single-product quote', () => {
    const legacy = '2 vests A$99.95 + 1 hammock A$79.95 = A$179.90.';
    const d = decideCatalogueLiveAnswer({
      message: '2 vest aur 1 hammock ka total kitna hoga?',
      legacyAnswer: legacy, tenantId: 't1', rows: VEST, mode: 'live',
    });
    expect(d.applied).toBe(false);
    expect(d.reason).toBe('mixed-basket-legacy');
    expect(d.answer).toBe(legacy);
  });

  it('conflict clarifies over legacy money, keeps money-free legacy', () => {
    const conflictRows = [
      row({ status: 'conflict' }),
      row({ priceCents: 8495, status: 'conflict', title: 'Sale Dog Cooling Vest' }),
    ];
    const overMoney = decideCatalogueLiveAnswer({
      message: '1 vest ki price kitni hai?',
      legacyAnswer: 'The vest is A$84.95.',
      tenantId: 't1', rows: conflictRows, mode: 'live',
    });
    expect(overMoney.applied).toBe(true);
    expect(overMoney.answer).not.toContain('84.95');

    const moneyFree = 'Want me to check size availability for the vest?';
    const kept = decideCatalogueLiveAnswer({
      message: '1 vest ki price kitni hai?',
      legacyAnswer: moneyFree,
      tenantId: 't1', rows: conflictRows, mode: 'live',
    });
    expect(kept.applied).toBe(false);
    expect(kept.answer).toBe(moneyFree);
  });

  it('owner-approved price resolves conflict and quotes (not cheapest)', () => {
    const rows = [
      row({ approvedByOwner: true }),
      row({ priceCents: 4995, status: 'conflict', title: 'Sale Dog Cooling Vest' }),
      row({ form: 'pack2', units: 2, priceCents: 9995 }),
    ];
    const d = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'The vest is A$49.95.',
      tenantId: 't1', rows, mode: 'live',
    });
    expect(d.applied).toBe(true);
    expect(d.answer).toContain('A$159.90');
    expect(d.answer).not.toContain('49.95');
  });

  it('shadow mode measures, never applies; off mode inert', () => {
    const shadow = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'The vest is A$59.95.',
      tenantId: 't1', rows: VEST, mode: 'shadow',
    });
    expect(shadow.applied).toBe(false);
    expect(shadow.logRecord?.event).toBe('quote-engine-shadow');
    const off = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'The vest is A$59.95.',
      tenantId: 't1', rows: VEST, mode: 'off',
    });
    expect(off.applied).toBe(false);
    expect(off.logRecord).toBeNull();
  });

  it('cross-tenant rows never quote; non-price turn untouched', () => {
    const foreign = decideCatalogueLiveAnswer({
      message: '3 vest ka total kitna hoga?',
      legacyAnswer: 'The vest is A$59.95.',
      tenantId: 't1',
      rows: VEST.map((r) => ({ ...r, tenantId: 'other' })),
      mode: 'live',
    });
    expect(foreign.applied).toBe(false);
    const shipping = decideCatalogueLiveAnswer({
      message: 'shipping kitne din mein hoti hai?',
      legacyAnswer: 'Dispatch in 1-3 business days.',
      tenantId: 't1', rows: VEST, mode: 'live',
    });
    expect(shipping.applied).toBe(false);
  });

  it('per-vertical unseen quotes: dentist, fashion, electronics, furniture', () => {
    const cases: Array<[string, CatalogueLiveRow, string]> = [
      ['2 implant consultation ka total?',
        row({
          productId: 'implant consultation', title: 'Implant Consultation',
          form: 'service', priceCents: 8000, currency: 'GBP',
        }), '£160.00'],
      ['3 denim jacket ka total kitna hoga?',
        row({
          productId: 'denim jacket', title: 'Denim Jacket',
          priceCents: 7995, currency: 'EUR',
        }), '€239.85'],
      ['2 wireless speaker total price?',
        row({
          productId: 'wireless speaker', title: 'Wireless Speaker',
          priceCents: 14997, currency: 'USD',
        }), 'US$299.94'],
      ['2 oak dining table ka total?',
        row({
          productId: 'oak dining table', title: 'Oak Dining Table',
          priceCents: 34900, currency: 'GBP',
        }), '£698.00'],
    ];
    for (const [message, catalogueRow, total] of cases) {
      const d = decideCatalogueLiveAnswer({
        message, legacyAnswer: "I can't confirm that total.",
        tenantId: 't1', rows: [catalogueRow], mode: 'live',
      });
      expect(d.applied, message).toBe(true);
      expect(d.answer, message).toContain(total);
    }
  });
});

function memoryDb(): any {
  const raw = new DatabaseSync(':memory:');
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => ({
          changes: Number(stmt.run(...(p as any[])).changes),
        }),
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: any) => (...args: any[]) => {
      raw.exec('BEGIN');
      try {
        const out = fn(...args);
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    close: () => raw.close(),
  };
}

describe('catalogue conflict queue API', () => {
  function appFor(db: any, tenantId: string, role = 'owner') {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.tenantId = tenantId;
      req.user = { sub: 'user-1', role, tenantId };
      next();
    });
    app.use('/api/knowledge', createCatalogueRoutes({
      db,
      listProductRecordChunks: () => [
        'Product: Dog Cooling Vest\nVariant: XS / Single | Price: AUD 59.95\n'
        + 'Variant: XS / 2-Pack | Price: AUD 99.95',
        'Product: Sale Dog Cooling Vest\nVariant: Default | Price: AUD 84.95',
      ],
    }));
    return app;
  }

  it('backfill -> conflicts listed -> approve clears queue', async () => {
    const db = memoryDb();
    const app = appFor(db, 'tenant-a');
    const backfill = await request(app)
      .post('/api/knowledge/catalogue/backfill').send({});
    expect(backfill.status).toBe(200);
    expect(backfill.body.conflicts).toBe(1);

    const list = await request(app).get('/api/knowledge/catalogue/conflicts');
    expect(list.status).toBe(200);
    expect(list.body.conflicts).toHaveLength(1);
    expect(list.body.coverage.rowsTotal).toBeGreaterThanOrEqual(3);
    const trueRow = list.body.conflicts[0].rows
      .find((r: any) => r.priceCents === 5995);

    const approve = await request(app)
      .post('/api/knowledge/catalogue/approve').send({ rowId: trueRow.id });
    expect(approve.status).toBe(200);
    expect(approve.body.row.approvedByOwner).toBe(true);

    const after = await request(app).get('/api/knowledge/catalogue/conflicts');
    expect(after.body.conflicts).toHaveLength(0);
  });

  it('tenant isolation + viewer role rejected', async () => {
    const db = memoryDb();
    syncCatalogueFromTexts(db, 'tenant-a', [{
      text: 'Product: Dog Cooling Vest\nVariant: Default | Price: AUD 59.95',
    }]);
    const foreign = await request(appFor(db, 'tenant-b'))
      .get('/api/knowledge/catalogue/conflicts');
    expect(foreign.body.coverage.rowsTotal).toBe(0);

    const viewer = await request(appFor(db, 'tenant-a', 'viewer'))
      .post('/api/knowledge/catalogue/backfill').send({});
    expect(viewer.status).toBe(403);
  });
});
