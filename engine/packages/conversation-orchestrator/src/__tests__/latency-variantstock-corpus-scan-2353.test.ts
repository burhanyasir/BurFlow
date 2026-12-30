import { describe, expect, it } from 'vitest';
import { variantStockCompletion } from '../advanced-sales';

/**
 * Lat2353: lat2253 residual — variantStockCompletion still
 * ~26-36ms/call warm on the synthetic 107.7k doubled corpus
 * (160 records x2) with 0 RegExp constructions. The cost is
 * corpus scan, not pattern construction: the function splits
 * the whole KB into units and then runs nine unconditional
 * typed-record parses over every unit (variant stock, percent
 * discount, fixed discount, BOGO, instalment, multi-buy,
 * flat basis, tier, deposit) before any message gate, on
 * every turn, even for a plain shipping ask returning null.
 * Every parse is a pure function of the exact KB text (the
 * message/answer only gate and bind afterwards), so the
 * parsed record sets are memoised on exact KB content in
 * memoisedKbDerived's bounded LRU — a hit requires
 * byte-identical knowledge, so one tenant's records can
 * never answer for another's and a rescanned/edited KB
 * rebuilds. Conclusions pinned below on cache-sized KBs,
 * including interleaved tenants and an edited-KB rebuild.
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

// Pad a small typed-record KB past the memo minimum with
// record-neutral filler so the cache path is exercised.
function padded(lines: string[]): string {
  const filler = 'Our team replies during opening hours and the '
    + 'waiting area has seating, water and clear signage for visitors. ';
  return [...lines, filler.repeat(30)].join('\n');
}

function countScanOps<T>(fn: () => T): { result: T; ops: number } {
  const origMatch = String.prototype.match;
  const origTest = RegExp.prototype.test;
  let ops = 0;
  String.prototype.match = function (this: string, ...args: never[]) {
    ops += 1;
    return origMatch.apply(this, args);
  } as typeof String.prototype.match;
  RegExp.prototype.test = function (this: RegExp, ...args: never[]) {
    ops += 1;
    return origTest.apply(this, args);
  } as typeof RegExp.prototype.test;
  try {
    return { result: fn(), ops };
  } finally {
    String.prototype.match = origMatch;
    RegExp.prototype.test = origTest;
  }
}

const SHIP_MSG = 'do you offer free shipping?';
const SHIP_ANS = 'Free shipping Australia-wide.';

describe('latency-variantstock-corpus-scan-2353', () => {
  it('warm repeat calls do not rescan the corpus per record type', () => {
    const kb = corpus('Alpha2353');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    variantStockCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = variantStockCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
      }
      return out;
    });
    expect(result).toBeNull();
    // Base re-ran ~9 unit scans x 1,282 units per call
    // (tens of thousands of match/test ops over 3 calls);
    // warm calls only gate/bind against memoised records.
    expect(ops).toBeLessThan(3000);
  });

  it('variant-stock conclusion unchanged on a cache-sized KB', () => {
    const kb = padded([
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'Variant: XL | Availability: Out of stock',
      'Variant: M | Availability: In stock',
    ]);
    for (let i = 0; i < 2; i++) {
      const out = variantStockCompletion(
        'Is the XL in stock?', kb, 'en',
        'Live stock status is not listed here.');
      expect(out?.replace || out?.append || '').toMatch(/XL/);
      expect(out?.replace || out?.append || '').toMatch(/out of stock/i);
    }
  });

  it('discount and deposit conclusions unchanged on a cache-sized KB', () => {
    const kb = padded([
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'Sale: 10% off everything.',
    ]);
    const kbDep = padded([
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'A 25% deposit is required to reserve the Trail Jacket.',
    ]);
    for (let i = 0; i < 2; i++) {
      const disc = variantStockCompletion(
        'How much is the Trail Jacket after the discount?', kb, 'en',
        'The Trail Jacket is AUD 80.00.');
      expect(disc?.replace || disc?.append || '').toMatch(/72/);
      const dep = variantStockCompletion(
        'How much deposit for the Trail Jacket and how much balance is left?',
        kbDep, 'en', 'The Trail Jacket is AUD 80.00.');
      expect(dep?.replace || dep?.append || '').toMatch(/20/);
      expect(dep?.replace || dep?.append || '').toMatch(/60/);
    }
  });

  it('instalment conclusion unchanged on a cache-sized KB', () => {
    const kb = padded([
      'Product: Trail Jacket',
      'Price: AUD 80.00',
      'Pay in 4 interest-free instalments with Afterpay.',
    ]);
    for (let i = 0; i < 2; i++) {
      const out = variantStockCompletion(
        'How much is each instalment for the Trail Jacket?', kb, 'en',
        'The Trail Jacket is AUD 80.00.');
      expect(out?.replace || out?.append || '').toMatch(/20/);
    }
  });

  it('interleaved tenants and edited KB never serve stale records', () => {
    const kbA = padded([
      'Product: Alpha Jacket', 'Price: AUD 80.00',
      'Variant: XL | Availability: Out of stock',
    ]);
    const kbB = padded([
      'Product: Bravo Jacket', 'Price: AUD 90.00',
      'Variant: XL | Availability: In stock',
    ]);
    const kbAEdited = kbA.replace('Out of stock', 'In stock');
    const ask = 'Is the XL in stock?';
    const a1 = variantStockCompletion(ask, kbA, 'en', 'Not listed.');
    const b1 = variantStockCompletion(ask, kbB, 'en', 'Not listed.');
    const a2 = variantStockCompletion(ask, kbA, 'en', 'Not listed.');
    const aEdited = variantStockCompletion(ask, kbAEdited, 'en', 'Not listed.');
    expect(a1?.replace || a1?.append || '').toMatch(/out of stock/i);
    expect(b1?.replace || b1?.append || '').not.toMatch(/out of stock/i);
    expect(a2).toEqual(a1);
    expect(aEdited?.replace || aEdited?.append || '')
      .not.toMatch(/out of stock/i);
  });
});
