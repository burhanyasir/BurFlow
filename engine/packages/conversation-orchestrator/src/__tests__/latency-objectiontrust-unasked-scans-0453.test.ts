import { describe, expect, it } from 'vitest';
import { objectionTrustCompletion } from '../advanced-sales';

/**
 * Lat0453: objectionTrustCompletion built policyBits (three
 * full-corpus sentence scans: dispatch / exchange-refund /
 * cancellation), the free-shipping sentence and both price
 * contexts unconditionally before its branch table. Only the
 * trust and effectiveness branches read policyBits; only
 * discount / price-match / price-why read the shipping
 * sentence; priceContext is read only by effectiveness and
 * the price-why fallback. A plain shipping ask (no branch
 * matches, returns null) and the early training/Urdu
 * branches paid all of it per message. Those derivations
 * are now lazy (computed on first read inside the branch
 * that needs them), so conclusions are unchanged; pins
 * below cover every consuming branch.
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

describe('latency-objectiontrust-unasked-scans-0453', () => {
  it('warm no-match shipping ask does not scan corpus for policy bits', () => {
    const kb = corpus('Alpha0453');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    objectionTrustCompletion(
      'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = objectionTrustCompletion(
          'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
      }
      return out;
    });
    expect(result).toBeNull();
    expect(ops).toBeLessThan(1000);
  });

  it('warm training ask (early branch) does not scan corpus for policy bits', () => {
    const kb = corpus('Beta0453');
    const doubled = `${kb}\n${kb}`;
    const ask = 'do you use our data to train for other customers?';
    const warm = objectionTrustCompletion(ask, doubled, 'en', 'We value privacy.');
    expect(warm?.replace).toContain('not listed here');
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = objectionTrustCompletion(ask, doubled, 'en', 'We value privacy.');
      }
      return out;
    });
    expect(result?.replace).toContain('not listed here');
    // Base: 12,225 ops over 3 calls. Remaining ~3.9k is the
    // branch's own asked-topic scans (train + retention
    // sentence finds, no match in this corpus) — asked work,
    // kept. The unasked policyBits/mentioned/shipping work
    // is gone.
    expect(ops).toBeLessThan(4500);
  });

  it('trust ask still quotes the listed policy bits', () => {
    const kb = [
      '[Store] Free shipping Australia-wide.',
      '[Policy] Orders dispatch within 1-3 business days.',
      '[Policy] Wrong-size exchange is available within 30 days.',
      '[Policy] Cancellation is possible before dispatch.',
      'Product: Cooling Vest\nPrice: AUD 59.95\nDetails: breathable mesh.',
    ].join('\n\n');
    const out = objectionTrustCompletion(
      'is this a scam? can I trust kar sakta hun?', kb, 'en', 'We are a real store.');
    expect(out?.replace).toContain('dispatch within 1-3 business days');
    expect(out?.replace).toContain('exchange is available within 30 days');
  });

  it('effectiveness ask still quotes policy and listed price', () => {
    const kb = [
      '[Store] Free shipping Australia-wide.',
      '[Policy] Cancellation is possible before dispatch.',
      'Product: Cooling Vest\nPrice: AUD 59.95\nDetails: wet the vest and wring it out.',
    ].join('\n\n');
    const out = objectionTrustCompletion(
      "this doesn't work at all, bekar hai", kb, 'en', 'It cools your dog.');
    expect(out?.replace).toContain('Cancellation is possible before dispatch');
    expect(out?.replace).toContain('A$59.95');
  });

  it('price-match ask still quotes mentioned price and free shipping', () => {
    const kb = [
      '[Store] Free shipping Australia-wide.',
      'Product: Cooling Vest\nPrice: AUD 59.95\nDetails: breathable mesh.',
      'Product: Water Fountain\nPrice: AUD 79.95\nDetails: quiet pump.',
    ].join('\n\n');
    const out = objectionTrustCompletion(
      'can you price match the cooling vest?', kb, 'en', 'Our price is listed.');
    expect(out?.replace).toContain('Cooling Vest');
    expect(out?.replace).toContain('A$59.95');
    expect(out?.replace?.toLowerCase()).toContain('shipping is free');
    expect(out?.replace).not.toContain('79.95');
  });

  it('price-why ask still quotes listed price and free shipping', () => {
    const kb = [
      '[Store] Free shipping Australia-wide.',
      'Product: Cooling Vest\nPrice: AUD 59.95\nDetails: breathable mesh.',
    ].join('\n\n');
    const out = objectionTrustCompletion(
      'why is the cooling vest so expensive?', kb, 'en', 'It is premium quality.');
    expect(out?.replace).toContain('A$59.95');
    expect(out?.replace?.toLowerCase()).toContain('shipping is free');
  });
});
