import { describe, expect, it } from 'vitest';
import {
  extractProductCards,
  kbEverydayLine,
  kbUnitQuote,
} from '../advanced-sales';

/**
 * Lat1853: sibling per-corpus cache caps vs multi-tenant
 * interleave (audit carried from hunt-1753-lat, after the
 * kbDerivedCache 80 -> 320 fix). Homepage + WagBreeze + 6 demo
 * tenants share one process, but:
 *  - productCardCache held 16 (corpus, limit) entries while
 *    production calls extractProductCards with limits 96/24/12/8
 *    (51/8/3/1 call sites) over several derived knowledge
 *    strings per tenant (grounding/price/card/dump/pack/extra),
 *    so 8 tenants x 4 limits = 32 live entries thrash a 16 cap
 *    and every interleaved turn re-parses the ~46k corpus;
 *  - kbLineResultCache / kbUnitQuoteCache held exactly 8 corpora
 *    — the current tenant count with zero headroom, so a rescan
 *    (old + new corpus coexisting), a filtered-KB variant or one
 *    more customer evicts another tenant's pattern results and
 *    re-scans every line/unit per turn.
 * dominantCurrencyCache/hostBindingCache (16, one entry per
 * corpus, no limit/variant multiplier) already hold 2x the
 * tenant count and are left alone.
 * Caps must hold the interleaved working set while staying hard
 * bounds; exact-content hit + copy-on-return unchanged, so no
 * cross-tenant bleed.
 */
const LIMITS = [96, 24, 12, 8];

function corpus(tag: string, price: string): string {
  const filler =
    `\n[Guide ${tag}] Keeping ${tag} customers comfortable means shade, fresh water, rest breaks and watching for signs of overheating on warm days.`;
  return (
    `Product: ${tag} Cooling Vest\n`
    + `Price: AUD ${price}\n`
    + `URL: https://store-${tag.toLowerCase()}.example/products/vest`
    + filler.repeat(320) // ~46k corpus
    // Matching line last: an evicted kbLine entry re-tests every
    // cleaned line in the corpus before it finds the match.
    + `\nDelivery note ${tag}: ships in 3 business days.`
  );
}

function countMatchAll<T>(fn: () => T): { result: T; calls: number } {
  const orig = String.prototype.matchAll;
  let calls = 0;
  String.prototype.matchAll = function (
    this: string,
    ...args: Parameters<typeof orig>
  ) {
    calls += 1;
    return orig.apply(this, args as never);
  } as typeof orig;
  try {
    return { result: fn(), calls };
  } finally {
    String.prototype.matchAll = orig;
  }
}

function countRegExpTest<T>(fn: () => T): { result: T; calls: number } {
  const orig = RegExp.prototype.test;
  let calls = 0;
  RegExp.prototype.test = function (
    this: RegExp,
    ...args: Parameters<typeof orig>
  ) {
    calls += 1;
    return orig.apply(this, args as never);
  } as typeof orig;
  try {
    return { result: fn(), calls };
  } finally {
    RegExp.prototype.test = orig;
  }
}

describe('lat1853 sibling cache caps under interleaved tenants', () => {
  it('product cards: 8 corpora x 4 production limits stay resident', () => {
    const corpora = Array.from({ length: 8 }, (_, i) =>
      corpus(`CardTenant${i}`, `${50 + i}.95`));
    expect(corpora[0].length).toBeGreaterThan(40_000);
    const warm = (kb: string) => LIMITS.map((limit) => extractProductCards(kb, limit));
    const first = warm(corpora[0]);
    for (let i = 1; i < corpora.length; i++) warm(corpora[i]);
    // Tenant 0's next turn: a cache hit copies cards and never
    // re-runs the parse's matchAll scans; an eviction re-parses.
    const { result, calls } = countMatchAll(() => warm(corpora[0]));
    expect(calls).toBe(0);
    expect(result).toEqual(first);
    expect(result[0][0].title).toContain('CardTenant0');
    expect(result[0][0].price).toContain('50.95');
  });

  it('kbLine results: 12 corpora stay resident (8 tenants + rescan headroom)', () => {
    const corpora = Array.from({ length: 12 }, (_, i) =>
      corpus(`LineTenant${i}`, `${60 + i}.95`));
    const re = /ships in 3 business days/;
    const first = kbEverydayLine(corpora[0], re);
    expect(first).toContain('LineTenant0');
    for (let i = 1; i < corpora.length; i++) {
      expect(kbEverydayLine(corpora[i], re)).toContain(`LineTenant${i}`);
    }
    const { result, calls } = countRegExpTest(() => kbEverydayLine(corpora[0], re));
    expect(calls).toBe(0);
    expect(result).toBe(first);
  });

  it('kbUnitQuote results: 12 corpora stay resident', () => {
    const corpora = Array.from({ length: 12 }, (_, i) =>
      corpus(`UnitTenant${i}`, `${70 + i}.95`));
    const unitsFor = (tag: string) => [
      ...Array.from({ length: 40 }, (_, i) => `General ${tag} guidance unit ${i} about shade and water.`),
      `Delivery note ${tag}: ships in 3 business days.`,
    ];
    const re = /ships in 3 business days/;
    const first = kbUnitQuote('compound', corpora[0], unitsFor('UnitTenant0'), re);
    expect(first).toContain('UnitTenant0');
    for (let i = 1; i < corpora.length; i++) {
      expect(kbUnitQuote('compound', corpora[i], unitsFor(`UnitTenant${i}`), re))
        .toContain(`UnitTenant${i}`);
    }
    const { result, calls } = countRegExpTest(() =>
      kbUnitQuote('compound', corpora[0], unitsFor('UnitTenant0'), re));
    expect(calls).toBe(0);
    expect(result).toBe(first);
  });

  it('no cross-tenant bleed, mutation and small-KB guards hold', () => {
    const a = corpus('Alpha1853', '51.95');
    const b = corpus('Beta1853', '71.50');
    const aCards = extractProductCards(a, 96);
    expect(aCards[0].price).toContain('51.95');
    expect(extractProductCards(b, 96)[0].price).toContain('71.50');
    aCards[0].price = 'AUD 1.00';
    expect(extractProductCards(a, 96)[0].price).toContain('51.95');
    expect(kbEverydayLine(a, /ships in 3 business days/)).toContain('Alpha1853');
    expect(kbEverydayLine(b, /ships in 3 business days/)).toContain('Beta1853');
    const small = 'Product: Solo Vest\nPrice: AUD 59.95. Shipping is free.';
    expect(extractProductCards(small, 96)).toEqual(extractProductCards(small, 96));
    expect(kbEverydayLine(small, /Shipping is free/)).toContain('Shipping is free');
    // Global regexes keep bypassing the memo (lastIndex state).
    expect(kbEverydayLine(a, /ships in 3 business days/g)).toContain('Alpha1853');
  });
});
