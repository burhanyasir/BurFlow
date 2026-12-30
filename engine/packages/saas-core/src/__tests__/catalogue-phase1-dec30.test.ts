/**
 * Typed catalogue Phase 1 (2026-12-30).
 *
 * Live fail this replaces: "3 vest ka total" answered A$59.95
 * (single price) instead of A$159.90, because price/pack facts
 * were KB text re-parsed per turn and duplicate records (Sale
 * A$84.95, 2-Pack per-unit A$49.98) arbitrated differently per
 * path. Catalogue rows are written at scan time; quotes are
 * integer cents over active rows only; a form with two prices is
 * conflict and quotes nothing until the owner resolves it.
 *
 * WagBreeze fixture below is LABELLED fixture data in the live KB
 * record shape — not live tenant data.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  catalogueProductId,
  markCatalogueConflicts,
  parseCatalogueJsonLd,
  parseCatalogueRecords,
  quoteFromCatalogue,
} from '../catalogue/catalogue';
import {
  getCatalogueRows,
  quoteTenantProduct,
  writeCatalogueScan,
} from '../catalogue/catalogue-store';

const TENANT = 'fixture-wagbreeze-tenant';

// Main Shopify-shaped record (variant forms + compare-at).
const MAIN_RECORD = [
  'Product: Dog Cooling Vest',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
].join('\n');

// Duplicate records as observed live 2026-12-30: sale-title single
// at the compare-at figure, per-unit 2-pack card, shop-title single.
const DUPLICATE_RECORDS = [
  'Product: Sale Dog Cooling Vest\nPrice: AUD 84.95',
  'Product: Dog Cooling Vest — 2-Pack\nVariant: Default | Price: AUD 49.98',
  'Product: Shop the Cooling Vest\nPrice: AUD 59.95',
].join('\n\n');

function parse(text: string, tenantId = TENANT) {
  return parseCatalogueRecords(text, { tenantId, currencyHint: 'AUD' });
}

describe('catalogue parser (scan-time typed records)', () => {
  it('parses variant forms to integer cents with compare-at', () => {
    const { rows, skipped } = parse(MAIN_RECORD);
    expect(skipped).toBe(0);
    const single = rows.find((r) => r.form === 'single' && r.variant === 'XS');
    const pack = rows.find((r) => r.form === 'pack2');
    expect(single?.priceCents).toBe(5995);
    expect(single?.compareAtCents).toBe(8495);
    expect(single?.currency).toBe('AUD');
    expect(pack?.priceCents).toBe(9995);
    expect(pack?.units).toBe(2);
    expect(pack?.variant).toBe('XS');
    expect(rows.every((r) => r.productId === 'dog cooling vest')).toBe(true);
  });

  it('duplicate titles share one product identity', () => {
    expect(catalogueProductId('Sale Dog Cooling Vest')).toBe('dog cooling vest');
    expect(catalogueProductId('Dog Cooling Vest — 2-Pack')).toBe('dog cooling vest');
    expect(catalogueProductId('Dog Cooling Vest')).toBe('dog cooling vest');
  });

  it('service and menu heads get generic forms', () => {
    const { rows } = parse([
      'Service: Deep Tissue Massage\nPrice: AUD 120.00',
      'Dish: Butter Chicken\nPrice: AUD 24.50',
      'Treatment: Teeth Whitening\nPrice: AUD 299.00',
    ].join('\n\n'));
    expect(rows.map((r) => [r.form, r.priceCents])).toEqual([
      ['service', 12000], ['menu', 2450], ['service', 29900],
    ]);
  });

  it('range headline and currency-less bare price are skipped, not guessed', () => {
    const range = parse('Product: Kurta\nPrice: AUD 59.95 - AUD 99.95');
    expect(range.rows).toHaveLength(0);
    expect(range.skipped).toBe(1);
    const bare = parseCatalogueRecords('Product: Kurta\nPrice: 59.95',
      { tenantId: TENANT });
    expect(bare.rows).toHaveLength(0);
    expect(bare.skipped).toBe(1);
  });

  it('JSON-LD structured price becomes rows via the existing extractor', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Product', name: 'Dog Cooling Vest',
      offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
    })}</script>`;
    const { rows } = parseCatalogueJsonLd(html, { tenantId: TENANT });
    expect(rows).toHaveLength(1);
    expect(rows[0].priceCents).toBe(5995);
    expect(rows[0].form).toBe('single');
  });
});

describe('quoteFromCatalogue', () => {
  it('3 vest = 15990 cents with equation (clean rows)', () => {
    const { rows } = markCatalogueConflicts(parse(MAIN_RECORD).rows);
    const quote = quoteFromCatalogue(rows, 3);
    expect(quote?.totalCents).toBe(15990);
    expect(quote?.equation).toBe('A$99.95 + A$59.95 = A$159.90');
    expect(quote?.parts.map((p) => [p.form, p.count])).toEqual([
      ['pack2', 1], ['single', 1],
    ]);
    expect(quoteFromCatalogue(rows, 2)?.totalCents).toBe(9995);
    expect(quoteFromCatalogue(rows, 4)?.totalCents).toBe(19990);
    expect(quoteFromCatalogue(rows, 1)?.totalCents).toBe(5995);
  });

  it('conflict rows never quote: duplicate fixture fails closed', () => {
    const { rows, conflicts } = markCatalogueConflicts(
      parse(`${MAIN_RECORD}\n\n${DUPLICATE_RECORDS}`).rows);
    const vestConflicts = conflicts.filter((c) => c.productId === 'dog cooling vest');
    expect(vestConflicts.map((c) => [c.form, c.pricesCents])).toEqual([
      ['single', [5995, 8495]],
      ['pack2', [4998, 9995]],
    ]);
    // Both forms conflicted -> no quote, never 59.95 / 49.98 guess.
    expect(quoteFromCatalogue(rows, 3, { productId: 'dog cooling vest' })).toBeNull();
    expect(quoteFromCatalogue(rows, 2, { productId: 'dog cooling vest' })).toBeNull();
  });

  it('owner-approved price resolves its form; disagreeing row stays conflict', () => {
    const parsed = parse(`${MAIN_RECORD}\n\n${DUPLICATE_RECORDS}`).rows
      .map((r) => (r.priceCents === 5995 || r.priceCents === 9995
        ? { ...r, approvedByOwner: true } : r));
    const { rows } = markCatalogueConflicts(parsed);
    const quote = quoteFromCatalogue(rows, 3, { productId: 'dog cooling vest' });
    expect(quote?.totalCents).toBe(15990);
    expect(rows.filter((r) => r.status === 'conflict')
      .map((r) => r.priceCents).sort()).toEqual([4998, 8495]);
  });

  it('mixed tenants / products are ambiguous -> null, never mixed', () => {
    const a = markCatalogueConflicts(parse(MAIN_RECORD, 'tenant-a').rows).rows;
    const b = markCatalogueConflicts(parse(MAIN_RECORD, 'tenant-b').rows).rows;
    expect(quoteFromCatalogue([...a, ...b], 3)).toBeNull();
  });
});

describe('catalogue store (writer + indexed tenant reader)', () => {
  let db: ReturnType<typeof createDatabase>;
  beforeEach(() => { db = createDatabase(':memory:'); });

  it('writer stores conflict status; reader is tenant-bound', () => {
    const result = writeCatalogueScan(db, TENANT,
      parse(`${MAIN_RECORD}\n\n${DUPLICATE_RECORDS}`).rows);
    expect(result.conflicts).toHaveLength(2);
    const rows = getCatalogueRows(db, TENANT, { productId: 'dog cooling vest' });
    expect(rows.filter((r) => r.status === 'conflict').length).toBeGreaterThan(0);
    expect(quoteTenantProduct(db, TENANT, 'dog cooling vest', 3)).toBeNull();
    // Another tenant sees nothing of this catalogue.
    expect(getCatalogueRows(db, 'other-tenant')).toHaveLength(0);
    expect(quoteTenantProduct(db, 'other-tenant', 'dog cooling vest', 3)).toBeNull();
  });

  it('tenant isolation: same product, different tenants, separate quotes', () => {
    writeCatalogueScan(db, 'tenant-a', parse(MAIN_RECORD, 'tenant-a').rows);
    writeCatalogueScan(db, 'tenant-b', parse(
      'Product: Dog Cooling Vest\nVariant: Single | Price: AUD 10.00\nVariant: 2-Pack | Price: AUD 18.00',
      'tenant-b').rows);
    expect(quoteTenantProduct(db, 'tenant-a', 'dog cooling vest', 3)?.totalCents)
      .toBe(15990);
    expect(quoteTenantProduct(db, 'tenant-b', 'dog cooling vest', 3)?.totalCents)
      .toBe(2800);
    expect(() => writeCatalogueScan(db, 'tenant-a',
      parse(MAIN_RECORD, 'tenant-b').rows)).toThrow(/tenant mismatch/);
  });

  it('rescan stales unobserved rows and clears resolved conflicts', () => {
    writeCatalogueScan(db, TENANT,
      parse(`${MAIN_RECORD}\n\n${DUPLICATE_RECORDS}`).rows);
    const second = writeCatalogueScan(db, TENANT, parse(MAIN_RECORD).rows);
    expect(second.conflicts).toHaveLength(0);
    expect(second.staleMarked).toBe(2);
    expect(quoteTenantProduct(db, TENANT, 'dog cooling vest', 3)?.totalCents)
      .toBe(15990);
  });
});
