import { describe, expect, it } from 'vitest';
import { variantStockCompletion } from '../advanced-sales';

/**
 * Lat2053: variantStockCompletion runs on every turn (brain
 * late-completion chain) over grounding+capability+business
 * knowledge, and its facet record scans (variant stock, percent/
 * fixed discount, bogo, instalment, tier, deposit, priced-item
 * binding) constructed `new RegExp(...)` for the SAME constant
 * patterns inside the per-unit loop — recompiling identical
 * patterns once per corpus unit per turn. Measured on a
 * synthetic 107.7k doubled corpus (1,282 units, 160 records):
 * ~25-27ms/call warm for a plain shipping ask returning null;
 * the variant-record scan alone 4.0ms -> 0.43ms with the four
 * patterns hoisted. Patterns in this function are all flag-'i'
 * (no g/y, no lastIndex use), so a bounded source-keyed cache
 * is semantics-identical: a hit returns an equivalent pattern,
 * never another tenant's facts. Answers must not change:
 * variant-stock, discount-basket and deposit conclusions are
 * pinned below, plus interleaved-tenant isolation.
 */
function corpus(tag: string, records = 160): string {
  const filler =
    `\n[${tag} guide] Keeping ${tag} customers comfortable means shade, `
    + 'fresh water, rest breaks and watching for signs of overheating '
    + 'on warm days, with a calm waiting area and clear signage.';
  let kb = `[${tag} products] Free shipping Australia-wide.`;
  for (let i = 0; i < records; i++) {
    kb += `\n\nProduct: ${tag} Cooling Vest ${i}\nPrice: AUD ${50 + i}.95`
      + `\nDetails: ${tag} vest number ${i} with breathable mesh, sizes XS to XL, machine washable.`
      + filler;
  }
  return kb;
}

function countRegExpConstructions<T>(fn: () => T): { result: T; calls: number } {
  const Orig = globalThis.RegExp;
  let calls = 0;
  class Counting extends Orig {
    constructor(...args: never[]) {
      super(...args);
      calls += 1;
    }
  }
  globalThis.RegExp = Counting as typeof RegExp;
  try {
    return { result: fn(), calls };
  } finally {
    globalThis.RegExp = Orig;
  }
}

const SHIP_MSG = 'do you offer free shipping?';
const SHIP_ANS = 'Free shipping Australia-wide.';

describe('latency-variantstock-regexp-recompile-2053', () => {
  it('warm repeat calls do not recompile constant patterns per unit', () => {
    const kb = corpus('Alpha2053');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    // Warm any caches, then count constructions over repeat calls.
    variantStockCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
    const { result, calls } = countRegExpConstructions(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = variantStockCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
      }
      return out;
    });
    expect(result).toBeNull();
    // Base recompiled thousands (per-unit loops x 1,282 units);
    // a warm call needs ~zero new patterns.
    expect(calls).toBeLessThan(50);
  });

  it('variant-stock conclusion unchanged', () => {
    const kb = [
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'Variant: XL | Availability: Out of stock',
      'Variant: M | Availability: In stock',
    ].join('\n');
    const out = variantStockCompletion(
      'Is the XL in stock?', kb, 'en',
      'Live stock status is not listed here.');
    expect(out?.replace || out?.append || '').toMatch(/XL/);
    expect(out?.replace || out?.append || '').toMatch(/out of stock/i);
  });

  it('discount basket conclusion unchanged', () => {
    const kb = [
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'Sale: 10% off everything.',
    ].join('\n');
    const out = variantStockCompletion(
      'How much is the Trail Jacket after the discount?', kb, 'en',
      'The Trail Jacket is AUD 80.00.');
    expect(out?.replace || out?.append || '').toMatch(/72/);
  });

  it('deposit conclusion unchanged', () => {
    const kb = [
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'A 25% deposit is required to reserve the Trail Jacket.',
    ].join('\n');
    const out = variantStockCompletion(
      'How much deposit for the Trail Jacket and how much balance is left?',
      kb, 'en', 'The Trail Jacket is AUD 80.00.');
    expect(out?.replace || out?.append || '').toMatch(/20/);
    expect(out?.replace || out?.append || '').toMatch(/60/);
  });

  it('interleaved tenants keep their own conclusions', () => {
    const kbA = [
      'Product: Alpha Jacket', 'Price: AUD 80.00',
      'Variant: XL | Availability: Out of stock',
    ].join('\n');
    const kbB = [
      'Product: Bravo Jacket', 'Price: AUD 90.00',
      'Variant: XL | Availability: In stock',
    ].join('\n');
    const a1 = variantStockCompletion('Is the XL in stock?', kbA, 'en', 'Not listed.');
    const b1 = variantStockCompletion('Is the XL in stock?', kbB, 'en', 'Not listed.');
    const a2 = variantStockCompletion('Is the XL in stock?', kbA, 'en', 'Not listed.');
    expect(a1?.replace || a1?.append || '').toMatch(/out of stock/i);
    expect(b1?.replace || b1?.append || '').not.toMatch(/out of stock/i);
    expect(a2).toEqual(a1);
  });
});
