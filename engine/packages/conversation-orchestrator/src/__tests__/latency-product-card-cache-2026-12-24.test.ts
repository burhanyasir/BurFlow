import { describe, expect, it } from 'vitest';
import { extractProductCards, mergeProductCard } from '../advanced-sales';

/**
 * Latency hunt 2026-12-24: extractProductCards re-parsed the same
 * ~46k tenant corpus ~4.8x per chat turn (22% of brain CPU in the
 * local profile). It is now memoised on exact knowledge content +
 * limit, bounded, copy-on-return. These tests pin the semantics:
 * identical results, no shared mutation, no cross-corpus bleed.
 */
const filler = '\n[Info] Pet comfort guides about hydration shade rest and safe outdoor play for dogs and cats of every breed and age in hot summers.';
const kbA = [
  'Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / M / L\nURL: https://store-a.example/products/vest',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nURL: https://store-a.example/products/fountain',
].join('\n') + filler.repeat(12);
const kbB = [
  'Product: Dog Cooling Vest\nPrice: AUD 71.50\nVariant: S / M / L\nURL: https://store-b.example/products/vest',
].join('\n') + filler.repeat(12);

describe('extractProductCards memoisation', () => {
  it('cache is actually engaged for large corpora (repeat parse is far cheaper)', () => {
    expect(kbA.length).toBeGreaterThan(1000);
    extractProductCards(kbA, 96); // warm
    const t = performance.now();
    for (let i = 0; i < 200; i++) extractProductCards(kbA, 96);
    const perCall = (performance.now() - t) / 200;
    // Uncached parse of this corpus measures >1ms; a hit is a copy of
    // two small cards. Generous bound for shared-CPU CI noise.
    expect(perCall).toBeLessThan(0.5);
  });

  it('repeated calls return equal cards', () => {
    const first = extractProductCards(kbA, 96);
    const second = extractProductCards(kbA, 96);
    expect(second).toEqual(first);
    expect(second.map((c) => c.title)).toEqual(['Dog Cooling Vest', 'Cat Water Fountain']);
    expect(second[0].price).toContain('59.95');
  });

  it('caller mutation never poisons the cache', () => {
    const first = extractProductCards(kbA, 96);
    first[0].price = 'AUD 1.00';
    first[0].variants?.push('HACKED');
    mergeProductCard(first[0], { title: 'Dog Cooling Vest', price: 'AUD 2.00', variantPrices: [{ variant: 'XXL', price: 'AUD 2.00' }] });
    const second = extractProductCards(kbA, 96);
    expect(second[0].price).toContain('59.95');
    expect(second[0].variants).not.toContain('HACKED');
    expect(second[0].variantPrices?.some((v) => v.variant === 'XXL')).toBeFalsy();
  });

  it('different tenant corpora never share cards', () => {
    const a = extractProductCards(kbA, 96);
    const b = extractProductCards(kbB, 96);
    expect(a[0].price).toContain('59.95');
    expect(b[0].price).toContain('71.50');
    expect(b).toHaveLength(1);
    // And A is still A after B was cached.
    expect(extractProductCards(kbA, 96)[0].price).toContain('59.95');
  });

  it('limit is part of the key', () => {
    expect(extractProductCards(kbA, 1)).toHaveLength(1);
    expect(extractProductCards(kbA, 96)).toHaveLength(2);
    expect(extractProductCards(kbA, 1)).toHaveLength(1);
  });

  it('small corpora still parse correctly (uncached path)', () => {
    const small = 'Product: Mini Mat\nPrice: AUD 19.95';
    expect(extractProductCards(small, 4)[0].price).toContain('19.95');
    expect(extractProductCards('', 4)).toEqual([]);
  });
});
