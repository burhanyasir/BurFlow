import { describe, it, expect } from 'vitest';
import {
  composeQuantityTurn,
  bindMoneyClaims,
  moneyClaimsIn,
  quoteFromCatalogueAdapter,
  type CatalogueRow,
} from '../quote-engine';
// Catalogue parser lives in saas-core; relative import is test-only
// (no runtime wiring added by this slice).
import { parseCatalogueRecords } from '../../../saas-core/src/catalogue/catalogue';

// Hunt 1953 BRAIN slice (H3+H4+H5 from hunt-1853), reproduce-first:
// every case below failed on base f916d016 (PR #250) — parser minted
// currencies from 3-letter words, bare $ hardcoded USD, claim binding
// was cents-only and blind to ISO-code/range amounts and equation
// arithmetic, and composeQuantityTurn quoted mixed tenant/currency
// rows order-dependently.

const vestRows: CatalogueRow[] = [
  {
    productId: 'cooling-vest', tenantId: 'tenant-a', title: 'Dog Cooling Vest',
    form: 'single', size: 1, priceCents: 5995, currency: 'A$', status: 'active',
  },
  {
    productId: 'cooling-vest', tenantId: 'tenant-a', title: 'Dog Cooling Vest',
    form: 'pack', size: 2, priceCents: 9995, currency: 'A$', status: 'active',
  },
];
const base = { rows: vestRows, productId: 'cooling-vest', productTitle: 'Dog Cooling Vest' };
const quote3 = (() => {
  const out = composeQuantityTurn({ ...base, qty: 3 });
  return out.kind === 'quote' ? out.quote : null;
})();

describe('H4 catalogue parser: no invented currencies', () => {
  it('"was 84.95" is a was-price, not a WAS-currency row (hint does not rescue it)', () => {
    const r = parseCatalogueRecords(
      'Product: Vest\nVariant: XS | Price: was 84.95',
      { tenantId: 't1', currencyHint: 'AUD' },
    );
    expect(r.rows).toEqual([]);
    expect(r.skipped).toBe(1);
  });

  it('"per 59.95" does not mint PER; unknown XYZ code is rejected too', () => {
    for (const text of [
      'Product: Vest\nVariant: XS | Price: per 59.95',
      'Product: Vest\nPrice: XYZ 59.95',
      'Product: Vest\nPrice: WAS 84.95',
    ]) {
      const r = parseCatalogueRecords(text, { tenantId: 't1', currencyHint: 'AUD' });
      expect(r.rows).toEqual([]);
      expect(r.skipped).toBe(1);
    }
  });

  it('bare $ resolves via tenant hint, never hardcoded USD', () => {
    const r = parseCatalogueRecords('Product: Vest\nPrice: $59.95',
      { tenantId: 't1', currencyHint: 'AUD' });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].currency).toBe('AUD');
    expect(r.rows[0].priceCents).toBe(5995);
  });

  it('bare $ with no hint is skipped+counted like a bare number', () => {
    const r = parseCatalogueRecords('Product: Vest\nPrice: $59.95', { tenantId: 't1' });
    expect(r.rows).toEqual([]);
    expect(r.skipped).toBe(1);
  });

  it('validated ISO codes and known symbols still parse, token wins over hint', () => {
    const cases: Array<[string, string]> = [
      ['Product: Vest\nPrice: AUD 59.95', 'AUD'],
      ['Product: Vest\nPrice: aud 59.95', 'AUD'],
      ['Product: Vest\nPrice: EUR 59.95', 'EUR'],
      ['Product: Vest\nPrice: A$59.95', 'AUD'],
      ['Product: Vest\nPrice: US$59.95', 'USD'],
      ['Product: Vest\nPrice: €59.95', 'EUR'],
    ];
    for (const [text, currency] of cases) {
      const r = parseCatalogueRecords(text, { tenantId: 't1', currencyHint: 'GBP' });
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].currency).toBe(currency);
    }
  });

  it('suffix ISO code denominates the row; invalid suffix code rejects it', () => {
    const ok = parseCatalogueRecords('Product: Vest\nPrice: 59.95 AUD', { tenantId: 't1' });
    expect(ok.rows).toHaveLength(1);
    expect(ok.rows[0].currency).toBe('AUD');
    const bad = parseCatalogueRecords('Product: Vest\nPrice: 59.95 WAS',
      { tenantId: 't1', currencyHint: 'AUD' });
    expect(bad.rows).toEqual([]);
    expect(bad.skipped).toBe(1);
  });

  it('an unvalidated currency hint is ignored, not minted', () => {
    const r = parseCatalogueRecords('Product: Vest\nPrice: 59.95',
      { tenantId: 't1', currencyHint: 'WAS' });
    expect(r.rows).toEqual([]);
    expect(r.skipped).toBe(1);
  });

  it('compare-at with an invented token is dropped, price row survives', () => {
    const r = parseCatalogueRecords(
      'Product: Vest\nVariant: XS | Price: AUD 59.95 | Compare-at price: was 84.95',
      { tenantId: 't1' },
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].currency).toBe('AUD');
    expect(r.rows[0].compareAtCents).toBeNull();
  });
});

describe('H3 bindMoneyClaims: currency+cents identity', () => {
  it('wrong currency, same cents, fails (US$/€/PKR against A$ rows)', () => {
    for (const answer of ['Total is US$59.95.', 'Total is €59.95.', 'Total is PKR 59.95.']) {
      const res = bindMoneyClaims(answer, { rows: vestRows, quote: quote3 });
      expect(res.action).not.toBe('pass');
      expect(res.unbound).toHaveLength(1);
    }
  });

  it('ISO-code amounts are claims: AUD 999.95 unbound, AUD 59.95 binds A$ row', () => {
    const bad = bindMoneyClaims('Total is AUD 999.95.', { rows: vestRows, quote: quote3 });
    expect(bad.action).not.toBe('pass');
    expect(bad.claims).toHaveLength(1);
    expect(bad.unbound[0].cents).toBe(99995);
    const ok = bindMoneyClaims('Vest is AUD 59.95.', { rows: vestRows, quote: quote3 });
    expect(ok.action).toBe('pass');
    expect(ok.claims[0].boundTo).toBe('catalogue-row');
  });

  it('suffix ISO amounts are claims: 59.95 AUD binds, 59.95 USD / 999.95 AUD fail', () => {
    expect(bindMoneyClaims('Vest is 59.95 AUD.', { rows: vestRows }).action).toBe('pass');
    expect(bindMoneyClaims('Vest is 59.95 USD.', { rows: vestRows }).action).not.toBe('pass');
    expect(bindMoneyClaims('Vest is 999.95 AUD.', { rows: vestRows }).action).not.toBe('pass');
  });

  it('range upper end is a claim, with or without its own symbol', () => {
    const bad = bindMoneyClaims('Price A$59.95 to 184.95 today.', { rows: vestRows });
    expect(bad.action).not.toBe('pass');
    expect(bad.unbound.map((c) => c.cents)).toContain(18495);
    expect(bindMoneyClaims('Price A$59.95 - 184.95 today.', { rows: vestRows }).action)
      .not.toBe('pass');
    const ok = bindMoneyClaims('Price A$59.95 to 99.95 today.', { rows: vestRows });
    expect(ok.action).toBe('pass');
    expect(ok.claims.map((c) => c.cents)).toEqual([5995, 9995]);
  });

  it('equation arithmetic is verified, not just operand binding', () => {
    const wrong = bindMoneyClaims('A$99.95 + A$59.95 = A$99.95.',
      { rows: vestRows, quote: quote3 });
    expect(wrong.action).not.toBe('pass');
    const right = bindMoneyClaims('A$99.95 + A$59.95 = A$159.90.',
      { rows: vestRows, quote: quote3 });
    expect(right.action).toBe('pass');
    // Multiplier form: RHS binds the quote, arithmetic still wrong.
    const mult = bindMoneyClaims('2 × A$59.95 = A$99.95.',
      { rows: vestRows, quote: { ...quote3!, totalCents: 9995, totalText: 'A$99.95' } });
    expect(mult.action).not.toBe('pass');
    // Server-composed equation shape still passes.
    const composed = bindMoneyClaims(
      '1 × 2-pack A$99.95 + 1 × single A$59.95 = A$159.90.',
      { rows: vestRows, quote: quote3 },
    );
    expect(composed.action).toBe('pass');
  });

  it('quote total binds only in its own currency', () => {
    expect(bindMoneyClaims('Total US$159.90.', { rows: vestRows, quote: quote3 }).action)
      .not.toBe('pass');
    const ok = bindMoneyClaims('Total AUD 159.90.', { rows: vestRows, quote: quote3 });
    expect(ok.action).toBe('pass');
    expect(ok.claims[0].boundTo).toBe('quote-total');
  });

  it('bare $ proves no currency: fails against A$ rows, binds only a bare-$ row', () => {
    expect(bindMoneyClaims('Vest is $59.95.', { rows: vestRows }).action).not.toBe('pass');
    const bareRows = vestRows.map((r) => ({ ...r, currency: '$' }));
    expect(bindMoneyClaims('Vest is $59.95.', { rows: bareRows }).action).toBe('pass');
  });

  it('moneyClaimsIn reports canonical currency for symbol and ISO forms', () => {
    expect(moneyClaimsIn('A$59.95 and AUD 99.95 and 159.90 AUD')).toEqual([
      { text: 'A$59.95', cents: 5995, currency: 'AUD' },
      { text: 'AUD 99.95', cents: 9995, currency: 'AUD' },
      { text: '159.90 AUD', cents: 15990, currency: 'AUD' },
    ]);
  });
});

describe('H5 composeQuantityTurn: mixed rows clarify, never order-dependent', () => {
  const mixedCurrency: CatalogueRow[] = [
    vestRows[0],
    { ...vestRows[1], priceCents: 4995, currency: 'US$' },
  ];

  it('mixed currency clarifies in both row orders (no silent drop)', () => {
    for (const rows of [mixedCurrency, [...mixedCurrency].reverse()]) {
      const out = composeQuantityTurn({ ...base, rows, qty: 2 });
      expect(out.kind).toBe('clarify');
      expect(moneyClaimsIn(out.answer)).toEqual([]);
    }
    expect(quoteFromCatalogueAdapter(mixedCurrency, 2)).toBeNull();
    expect(quoteFromCatalogueAdapter([...mixedCurrency].reverse(), 2)).toBeNull();
  });

  it('mixed tenant clarifies in both orders; other tenant row never quotes', () => {
    const mixedTenant: CatalogueRow[] = [
      vestRows[0],
      { ...vestRows[1], tenantId: 'tenant-b', priceCents: 4995 },
    ];
    for (const rows of [mixedTenant, [...mixedTenant].reverse()]) {
      const out = composeQuantityTurn({ ...base, rows, qty: 2 });
      expect(out.kind).toBe('clarify');
      expect(moneyClaimsIn(out.answer)).toEqual([]);
    }
    expect(quoteFromCatalogueAdapter(mixedTenant, 2)).toBeNull();
  });

  it('planned tenantId filters to that tenant only', () => {
    const rows: CatalogueRow[] = [
      ...vestRows,
      { ...vestRows[1], tenantId: 'tenant-b', priceCents: 4995 },
    ];
    const out = composeQuantityTurn({ ...base, rows, qty: 2, tenantId: 'tenant-a' });
    expect(out.kind).toBe('quote');
    if (out.kind === 'quote') expect(out.quote.totalCents).toBe(9995);
  });

  it('mixed product in the adapter is null, not a cross-product quote', () => {
    const rows: CatalogueRow[] = [
      vestRows[0],
      { ...vestRows[1], productId: 'cooling-mat', title: 'Cooling Mat' },
    ];
    expect(quoteFromCatalogueAdapter(rows, 2)).toBeNull();
  });

  it('same product/tenant/currency still quotes the golden total', () => {
    const out = composeQuantityTurn({ ...base, qty: 3 });
    expect(out.kind).toBe('quote');
    if (out.kind === 'quote') expect(out.quote.totalCents).toBe(15990);
  });
});
