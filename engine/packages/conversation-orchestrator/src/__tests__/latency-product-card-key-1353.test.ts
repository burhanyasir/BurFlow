import { describe, expect, it } from 'vitest';
import { extractProductCards } from '../advanced-sales';

/**
 * Lat1353: extractProductCards memoised the parse, but every call —
 * hit or miss — still built its Map key as `${limit}\n${knowledge}`,
 * copying and hashing the whole ~46k tenant corpus (~25us/call
 * measured at 46k, dozens of call sites per turn) just to look the
 * parse up. memoisedKbDerived already avoids exactly this with an
 * entry-array `===` lookup. These tests pin: a warm hit on the same
 * corpus string is near-free, and the exact-content isolation /
 * limit / copy-on-return semantics are unchanged.
 */
const filler = '\n[Info] Pet comfort guides about hydration shade rest and safe outdoor play for dogs and cats of every breed and age in hot summers.';
const kbA = [
  'Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / M / L\nURL: https://store-a.example/products/vest',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nURL: https://store-a.example/products/fountain',
].join('\n') + filler.repeat(360); // ~46k, live corpus size
const kbB = [
  'Product: Dog Cooling Vest\nPrice: AUD 71.50\nVariant: S / M / L\nURL: https://store-b.example/products/vest',
].join('\n') + filler.repeat(360);

describe('lat1353 product-card cache key', () => {
  it('warm hit does not copy/hash the whole corpus per call', () => {
    expect(kbA.length).toBeGreaterThan(40_000);
    extractProductCards(kbA, 96); // warm
    // Best of 5 batches: min is robust to shared-CPU noise. The old
    // concatenated-key lookup measured ~11-25us/call at this size;
    // an entry-array === hit plus copying two cards is <1us.
    let bestUs = Infinity;
    for (let batch = 0; batch < 5; batch++) {
      const t = performance.now();
      for (let i = 0; i < 1000; i++) extractProductCards(kbA, 96);
      bestUs = Math.min(bestUs, ((performance.now() - t) / 1000) * 1000);
    }
    expect(bestUs).toBeLessThan(4);
  });

  it('semantics unchanged: equal repeat, limit in key, no cross-tenant bleed, copy-on-return', () => {
    const first = extractProductCards(kbA, 96);
    expect(first.map((c) => c.title)).toEqual(['Dog Cooling Vest', 'Cat Water Fountain']);
    first[0].price = 'AUD 1.00';
    first[0].variants?.push('HACKED');
    const second = extractProductCards(kbA, 96);
    expect(second[0].price).toContain('59.95');
    expect(second[0].variants).not.toContain('HACKED');
    expect(extractProductCards(kbA, 1)).toHaveLength(1);
    expect(extractProductCards(kbA, 96)).toHaveLength(2);
    const b = extractProductCards(kbB, 96);
    expect(b).toHaveLength(1);
    expect(b[0].price).toContain('71.50');
    expect(extractProductCards(kbA, 96)[0].price).toContain('59.95');
    // Byte-identical but freshly built string still hits correctly.
    const kbACopy = [kbA.slice(0, 5000), kbA.slice(5000)].join('');
    expect(extractProductCards(kbACopy, 96)).toEqual(second);
  });
});
