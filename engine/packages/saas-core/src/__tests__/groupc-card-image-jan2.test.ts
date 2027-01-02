/**
 * GroupC jan2 (hunt 23:53): bandana cards rendered letter
 * placeholders beside a catalogue that has photos. Root: scan
 * emitters write a labelled Image: line, but parseCatalogueRecords
 * dropped it, writeCatalogueScan wrote no payload, regroup read
 * imageUrl:null from the head row only — typed/recommendation
 * cards could never carry a photo. Fixture data only.
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import type { SqlDatabase } from '../db/types';
import { parseCatalogueRecords } from '../catalogue/catalogue';
import {
  getCatalogueRows,
  syncCatalogueFromTexts,
} from '../catalogue/catalogue-store';
import { regroupTypedRows } from '../catalogue/typed-records';
import { getTypedRecords } from '../catalogue/typed-store';

const TENANT = 'fixture-groupc-tenant';
const IMG = 'https://cdn.shopify.com/s/files/bandana.jpg?v=1';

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
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: () => void) => () => {
      raw.exec('BEGIN');
      try { fn(); raw.exec('COMMIT'); }
      catch (err) { raw.exec('ROLLBACK'); throw err; }
    },
  } as unknown as SqlDatabase;
}

const WITH_IMAGE = [
  'Product: Cooling Bandana 2-Pack',
  'URL: https://store.example/products/cooling-bandana-2-pack',
  'Variant: Default | Price: AUD 24.95',
  `Image: ${IMG}`,
].join('\n');

describe('groupC card image pipeline', () => {
  it('parser carries Image: into the typed row', () => {
    const { rows } = parseCatalogueRecords(WITH_IMAGE, {
      tenantId: TENANT, currencyHint: 'AUD',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].imageUrl).toBe(IMG);
  });

  it('protocol-relative and site-relative images resolve; junk rejected', () => {
    const rel = parseCatalogueRecords([
      'Product: Vest', 'URL: https://store.example/products/vest',
      'Price: AUD 59.95', 'Image: /cdn/shop/files/vest.jpg',
    ].join('\n'), { tenantId: TENANT, currencyHint: 'AUD' });
    expect(rel.rows[0].imageUrl).toBe('https://store.example/cdn/shop/files/vest.jpg');
    const proto = parseCatalogueRecords([
      'Product: Vest', 'Price: AUD 59.95', 'Image: //cdn.example/vest.jpg',
    ].join('\n'), { tenantId: TENANT, currencyHint: 'AUD' });
    expect(proto.rows[0].imageUrl).toBe('https://cdn.example/vest.jpg');
    const junk = parseCatalogueRecords([
      'Product: Vest', 'Price: AUD 59.95',
      'Image: https://cdn.example/placeholder-1x1.png',
    ].join('\n'), { tenantId: TENANT, currencyHint: 'AUD' });
    expect(junk.rows[0].imageUrl).toBeNull();
    const none = parseCatalogueRecords(
      'Product: Vest\nPrice: AUD 59.95',
      { tenantId: TENANT, currencyHint: 'AUD' });
    expect(none.rows[0].imageUrl).toBeNull();
  });

  it('store roundtrip: catalogue row + typed record keep the photo', () => {
    const db = memoryDb();
    syncCatalogueFromTexts(db, TENANT, [{ text: WITH_IMAGE }], {
      currencyHint: 'AUD',
    });
    const rows = getCatalogueRows(db, TENANT);
    expect(rows[0].imageUrl).toBe(IMG);
    const records = getTypedRecords(db, TENANT);
    const product = records.find((r) => r.kind === 'product');
    expect(product?.kind === 'product' && product.imageUrl).toBe(IMG);
  });

  it('photo-less twin source does not overwrite the photo copy', () => {
    const db = memoryDb();
    const noImage = WITH_IMAGE.split('\n')
      .filter((l) => !l.startsWith('Image:')).join('\n');
    syncCatalogueFromTexts(db, TENANT, [
      { text: WITH_IMAGE }, { text: noImage },
    ], { currencyHint: 'AUD' });
    expect(getCatalogueRows(db, TENANT)[0].imageUrl).toBe(IMG);
  });

  it('regroup fills image from a sibling row when head has none', () => {
    const base = {
      tenantId: TENANT, kind: 'product' as const,
      identityId: 'cooling bandana', title: 'Cooling Bandana',
      form: 'single', variant: null, priceCents: 2495,
      currency: 'AUD', compareAtCents: null,
      sourceUrl: 'https://store.example/products/bandana',
      sourceHash: 'h', sourceKind: 'page-text' as const,
      observedAt: '2027-01-02T00:00:00.000Z', validUntil: null,
      confidence: 0.9, ownerApproved: false, status: 'active' as const,
    };
    const records = regroupTypedRows([
      { ...base, id: 'a', payload: null },
      { ...base, id: 'b', form: 'pack2', payload: { imageUrl: IMG } },
    ]);
    const product = records[0];
    expect(product.kind === 'product' && product.imageUrl).toBe(IMG);
  });
});
