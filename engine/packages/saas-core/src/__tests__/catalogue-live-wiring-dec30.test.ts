import { describe, expect, it, beforeEach } from 'vitest';
import { createRequire } from 'module';
// node:sqlite via createRequire: the donor Vite predates the
// node:sqlite builtin and tries to resolve it as a package.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import {
  syncCatalogueFromTexts, listCatalogueConflicts,
  approveCataloguePrice, dismissCatalogueRow,
  getCatalogueRows, quoteTenantProduct,
} from '../catalogue/catalogue-store';
import type { SqlDatabase } from '../db/types';

/**
 * Fasttrack basket/catalogue dec30 — live wiring store entry
 * points. The Phase 1 store tests ride createDatabase
 * (better-sqlite3 native binding, absent in some donors);
 * this adapter runs the same SQL on node:sqlite so the wiring
 * semantics are proven wherever Node 24 runs.
 */
function memoryDb(): SqlDatabase {
  const raw = new DatabaseSync(':memory:');
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]));
          return { changes: Number(r.changes) };
        },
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
  } as SqlDatabase;
}

const VEST_PAGES = [
  {
    url: 'https://shop.example/products/vest',
    text: 'Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\n'
      + 'Variant: XS / Single | Price: AUD 59.95\n'
      + 'Variant: XS / 2-Pack | Price: AUD 99.95',
  },
  {
    url: 'https://shop.example/collections/sale',
    text: 'Product: Sale Dog Cooling Vest\nPrice: AUD 84.95\n'
      + 'Variant: Default | Price: AUD 84.95',
  },
];

describe('catalogue live wiring: sync from scan texts', () => {
  let db: SqlDatabase;
  beforeEach(() => { db = memoryDb(); });

  it('scan texts become rows; duplicate price conflicts, quote fail-closed', () => {
    const result = syncCatalogueFromTexts(db, 'tenant-a', VEST_PAGES);
    expect(result.parsed).toBeGreaterThanOrEqual(3);
    const conflicts = listCatalogueConflicts(db, 'tenant-a');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].rows.map((r) => r.priceCents).sort((a, b) => a - b))
      .toEqual([5995, 8495]);
    expect(quoteTenantProduct(db, 'tenant-a', 'dog cooling vest', 3)).toBeNull();
  });

  it('owner approves 59.95 -> conflict queue clears, 3-vest quotes 15990', () => {
    syncCatalogueFromTexts(db, 'tenant-a', VEST_PAGES);
    const group = listCatalogueConflicts(db, 'tenant-a')[0];
    const trueRow = group.rows.find((r) => r.priceCents === 5995)!;
    const approved = approveCataloguePrice(db, 'tenant-a', trueRow.id);
    expect(approved?.approvedByOwner).toBe(true);
    expect(approved?.status).toBe('active');
    expect(listCatalogueConflicts(db, 'tenant-a')).toHaveLength(0);
    const quote = quoteTenantProduct(db, 'tenant-a', 'dog cooling vest', 3);
    expect(quote?.totalCents).toBe(15990);
    expect(quote?.equation).toContain('A$159.90');
  });

  it('owner dismisses the wrong duplicate -> single price quotes again', () => {
    syncCatalogueFromTexts(db, 'tenant-a', VEST_PAGES);
    const group = listCatalogueConflicts(db, 'tenant-a')[0];
    const wrong = group.rows.find((r) => r.priceCents === 8495)!;
    expect(dismissCatalogueRow(db, 'tenant-a', wrong.id)?.status).toBe('stale');
    expect(listCatalogueConflicts(db, 'tenant-a')).toHaveLength(0);
    expect(quoteTenantProduct(db, 'tenant-a', 'dog cooling vest', 1)
      ?.totalCents).toBe(5995);
  });

  it('foreign tenant cannot approve/dismiss another tenant row', () => {
    syncCatalogueFromTexts(db, 'tenant-a', VEST_PAGES);
    const row = getCatalogueRows(db, 'tenant-a')[0];
    expect(approveCataloguePrice(db, 'tenant-b', row.id)).toBeNull();
    expect(dismissCatalogueRow(db, 'tenant-b', row.id)).toBeNull();
    expect(listCatalogueConflicts(db, 'tenant-b')).toHaveLength(0);
  });

  it('empty/partial parse writes nothing and never stales the catalogue', () => {
    syncCatalogueFromTexts(db, 'tenant-a', VEST_PAGES);
    const before = getCatalogueRows(db, 'tenant-a').length;
    const result = syncCatalogueFromTexts(db, 'tenant-a', [
      { text: 'About us. We love dogs. No prices here.' },
    ]);
    expect(result.written).toBe(0);
    expect(getCatalogueRows(db, 'tenant-a')).toHaveLength(before);
  });

  it('per-vertical rows: consultant service + restaurant menu sync and quote', () => {
    syncCatalogueFromTexts(db, 'consultant-tenant', [{
      text: 'Service: Strategy Consultation\nPrice: USD 150.00\n'
        + 'Variant: Default | Price: USD 150.00',
    }]);
    expect(quoteTenantProduct(
      db, 'consultant-tenant', 'strategy consultation', 1)?.totalCents)
      .toBe(15000);
    expect(quoteTenantProduct(
      db, 'consultant-tenant', 'strategy consultation', 2)?.totalCents)
      .toBe(30000);

    syncCatalogueFromTexts(db, 'restaurant-tenant', [{
      text: 'Dish: Margherita Pizza\nPrice: GBP 12.50\n'
        + 'Variant: Default | Price: GBP 12.50',
    }]);
    expect(quoteTenantProduct(
      db, 'restaurant-tenant', 'margherita pizza', 3)?.totalCents)
      .toBe(3750);
  });
});
