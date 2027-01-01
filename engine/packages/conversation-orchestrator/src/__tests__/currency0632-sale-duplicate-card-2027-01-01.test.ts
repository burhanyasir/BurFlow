import { describe, expect, it } from 'vitest';
import { dedupeDisplayCards, relevantProductCards } from '../advanced-sales';

/**
 * Currency0632 (2027-01-01, hunt-0553 VM visual): WagBreeze basket
 * turn rendered cards vest A$59.95 / "Sale vest" A$84.95 / Harness
 * A$84.95 — one product, two card prices. The KB duplicate record
 * ("Sale Dog Cooling Vest" A$84.95, the compare-at amount, no URL)
 * is already collapsed as a marketing-qualifier duplicate on the
 * totals/bind paths (hunt1253/1353), but dedupeDisplayCards — the
 * card payload path — only merged exact base titles or same-URL
 * twins, so the stale duplicate rendered as its own card. Class
 * rule: marketing-qualifier duplicates are one display card, the
 * cheapest listed single stands, stale variant prices never union
 * in; distinguishing terms (Premium, Harness), species swaps and
 * pack forms stay separate cards.
 */
const vest = {
  title: 'Dog Cooling Vest',
  price: 'A$59.95–A$99.95',
  compareAtPrice: 'A$84.95',
  url: 'https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  variantPrices: [
    { variant: 'M / Single', price: 'A$59.95' },
    { variant: 'M / 2-Pack', price: 'A$99.95' },
  ],
};
const saleVest = { title: 'Sale Dog Cooling Vest', price: 'A$84.95' };
const harness = {
  title: 'Cooling Harness',
  price: 'A$84.95',
  url: 'https://wagbreeze.store/products/cooling-harness',
};

describe('currency0632 sale-duplicate card collapses to one card', () => {
  it('hunt-0553 shape: vest + Sale vest + harness = two cards, vest at plain price', () => {
    const out = dedupeDisplayCards([vest, saleVest, harness] as never);
    expect(out).toHaveLength(2);
    expect(out.some((c) => /sale/i.test(c.title))).toBe(false);
    const v = out.find((c) => /vest/i.test(c.title));
    expect(v?.price).toContain('59.95');
    expect(out.some((c) => c.title === 'Cooling Harness' && c.price === 'A$84.95')).toBe(true);
  });

  it('order swapped: Sale record first still yields the plain card', () => {
    const out = dedupeDisplayCards([saleVest, vest, harness] as never);
    expect(out).toHaveLength(2);
    expect(out.some((c) => /sale/i.test(c.title))).toBe(false);
    expect(out.find((c) => /vest/i.test(c.title))?.price).toContain('59.95');
  });

  it('relevantProductCards basket turn shows no Sale card', () => {
    const fountain = {
      title: 'Cat Water Fountain',
      price: 'A$79.95–A$94.95',
      url: 'https://wagbreeze.store/products/cat-water-fountain',
    };
    const out = relevantProductCards(
      [vest, saleVest, harness, fountain] as never,
      '1 vest aur 1 cat fountain ka total kitna hoga?',
      'Dog Cooling Vest A$59.95 aur Cat Water Fountain A$79.95–A$94.95 hai.',
    );
    expect(out.some((c) => /sale/i.test(c.title))).toBe(false);
    expect(out.filter((c) => /vest/i.test(c.title))).toHaveLength(1);
  });

  it('sale record cheaper than plain: cheapest single stands, one card', () => {
    const out = dedupeDisplayCards([
      { title: 'Dog Cooling Vest', price: 'A$59.95' },
      { title: 'Sale Dog Cooling Vest', price: 'A$49.95' },
    ] as never);
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe('A$49.95');
  });

  it('stale duplicate variant prices never union into the merged card', () => {
    const stale = {
      title: 'Sale Dog Cooling Vest',
      price: 'A$84.95–A$119.90',
      variantPrices: [
        { variant: 'M / Single', price: 'A$84.95' },
        { variant: 'M / 2-Pack', price: 'A$119.90' },
      ],
    };
    const out = dedupeDisplayCards([vest, stale] as never);
    expect(out).toHaveLength(1);
    const prices = (out[0].variantPrices || []).map((v) => v.price);
    expect(prices).not.toContain('A$84.95');
    expect(prices).not.toContain('A$119.90');
    expect(prices).toContain('A$59.95');
  });

  it('generic tenant: Sale kurta duplicate collapses beside plain kurta', () => {
    const out = dedupeDisplayCards([
      { title: 'Cotton Kurta', price: 'PKR 2,999' },
      { title: 'Sale Cotton Kurta', price: 'PKR 3,999' },
    ] as never);
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe('PKR 2,999');
  });
});

describe('currency0632 guards: distinct cards never merge', () => {
  it('premium variant stays its own card', () => {
    const out = dedupeDisplayCards([
      { title: 'Cotton Kurta', price: 'PKR 2,999' },
      { title: 'Premium Cotton Kurta', price: 'PKR 3,999' },
    ] as never);
    expect(out).toHaveLength(2);
  });

  it('species swap stays two cards', () => {
    const out = dedupeDisplayCards([
      { title: 'Cat Water Fountain', price: 'A$49.95' },
      { title: 'Dog Water Fountain', price: 'A$59.95' },
    ] as never);
    expect(out).toHaveLength(2);
  });

  it('sale pack form never merges into the plain single', () => {
    const out = dedupeDisplayCards([
      { title: 'Dog Cooling Vest', price: 'A$59.95' },
      { title: 'Sale Dog Cooling Vest 2-Pack', price: 'A$119.90' },
    ] as never);
    expect(out).toHaveLength(2);
  });

  it('numbered siblings stay separate cards (title terms drop digits)', () => {
    const out = dedupeDisplayCards([
      { title: 'Pet Cooling Item 0 Vest Harness Mat', price: 'A$39.00' },
      { title: 'Pet Cooling Item 1 Vest Harness Mat', price: 'A$40.00' },
      { title: 'Sale Pet Cooling Item 0 Vest Harness Mat', price: 'A$49.00' },
    ] as never);
    expect(out).toHaveLength(2);
    expect(out.map((c) => c.price)).toEqual(['A$39.00', 'A$40.00']);
  });

  it('lone sale record stands as its own card', () => {
    const out = dedupeDisplayCards([saleVest] as never);
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe('A$84.95');
  });
});
