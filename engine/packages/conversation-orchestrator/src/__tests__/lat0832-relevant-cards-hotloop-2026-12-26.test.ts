import { describe, expect, it } from 'vitest';
import {
  extractProductCards,
  relevantProductCards,
} from '../advanced-sales';

/**
 * Lat0832 (2026-12-26 08:32 PKT): live HOME/WAG median ~12.5s vs
 * demos ~1.6s; local base 7494839c. Prior slices already memoised
 * title derivations, capability profile, bindNamedCards + segment
 * ids (fresh copies), moneyValue and extractive answers.
 * CPU profile of relevantProductCards alone (41-card / 47,235-char
 * corpus, 30k calls): ordered-dedupe callback 34.6% self (O(n^2)
 * title.toLowerCase() compares over bound+scored, slice(0,3) only
 * at the end), cards.map callback 22.0% (a fresh negation RegExp
 * compiled per card per call even when the message carries no
 * not/no/never/instead-of/rather-than cue, pack regex re-tested
 * per card, titleTerms sliced 2-3x per card), amountInText 10.6%
 * (fresh RegExp compiled per hit card). relevantProductCards is
 * called up to 4x per turn in conversation-brain, so this is a
 * per-turn slice on every HOME/WAG reply that renders cards.
 * Fix is exact-semantics only: Set dedupe, cue-gated + bounded
 * compiled-regex caches, hoisted pack test, titleTermsRef reuse,
 * per-call distinct term/amount memo. Answers must not change.
 * Honest scope: seconds-scale HOME/WAG latency is mostly
 * LLM/cold-wake; this CPU slice alone will not cure it.
 */
const PRODUCTS = Array.from({ length: 40 }, (_, i) =>
  `[Product page ${i}] Product: Pet Cooling Item ${i} Vest Harness Mat\nPrice: AUD ${(39 + i).toFixed(2)}\nVariant: XS / S / M / L / XL\nURL: https://store.example/products/item-${i}\n` +
  `This cooling item ${i} helps dogs stay comfortable on hot summer days in Australia. Wet it, wring it out and put it on your dog. ` +
  `Sizes listed are XS, S, M, L and XL with chest measurements on the size guide. Material is gentle on fur and easy to clean. ` +
  `Christmas Sale: 20% off all cooling vests and mats this week only. Free shipping Australia-wide on every order.`,
).join('\n\n');
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days. ` +
  `Wrong-size exchange is available within 30 days. Faulty or damaged items get a refund or replacement with photo proof. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`,
).join('\n\n');
const KB = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes listed are XS, S, M, L, XL.\nFree shipping Australia-wide.\n\n${PRODUCTS}\n\n${FILLER}`;
const REPLY = 'The Dog Cooling Vest is AUD 59.95 with free shipping.';

const cards = () =>
  extractProductCards(KB, 96).filter((c) => c.title && c.price);

describe('lat0832 relevantProductCards hot loop stays cheap', () => {
  it('repeat plain relevance over 41 cards', () => {
    const base = cards();
    expect(base.length).toBe(41);
    expect(relevantProductCards(base, 'cooling vest price', REPLY)
      .map((c) => c.title)).toEqual([
        'Dog Cooling Vest',
        'Pet Cooling Item 0 Vest Harness Mat',
        'Pet Cooling Item 1 Vest Harness Mat',
      ]);
    const t0 = Date.now();
    let hits = 0;
    for (let i = 0; i < 3000; i++) {
      hits += relevantProductCards(base, 'cooling vest price', REPLY).length;
    }
    expect(hits).toBe(9000);
    // Pre-fix measured ~0.37-0.92ms/call depending on VM load
    // (3000 calls >> 600ms); threshold keeps separation post-fix.
    expect(Date.now() - t0).toBeLessThan(600);
  });
});

describe('lat0832 guards: relevance answers unchanged', () => {
  it('negated product still excluded, requested still leads', () => {
    const out = relevantProductCards(
      cards(), 'not the cooling vest, cooling mat price',
      'The cooling mat is AUD 39.00.');
    expect(out.map((c) => c.title)).not.toContain('Dog Cooling Vest');
    expect(out[0].title).toBe('Pet Cooling Item 0 Vest Harness Mat');
  });

  it('no-cue message containing "no" inside a word does not negate', () => {
    const out = relevantProductCards(
      cards(), 'note the cooling vest price', REPLY);
    expect(out[0].title).toBe('Dog Cooling Vest');
  });

  it('pack ask and amount-in-reply ordering unchanged', () => {
    expect(relevantProductCards(cards(), 'cooling vest 2-pack price', '')
      .map((c) => `${c.title}|${c.price}`)).toEqual([
        'Dog Cooling Vest|A$59.95',
        'Pet Cooling Item 0 Vest Harness Mat|A$39.00',
        'Pet Cooling Item 1 Vest Harness Mat|A$40.00',
      ]);
    // Amount 159.95 in reply must not count as a 59.95 hit for a
    // card with no title hit, and duplicate titles dedupe first-wins.
    const dup = [
      { title: 'Alpha Vest', price: 'USD 59.95' },
      { title: 'alpha vest', price: 'USD 59.95' },
      { title: 'Beta Mat', price: 'USD 20.00' },
    ];
    expect(relevantProductCards(dup as never, 'alpha vest price',
      'Total is 159.95 today.').map((c) => c.title))
      .toEqual(['Alpha Vest']);
  });

  it('changed catalogue never stale-hits compiled caches', () => {
    const a = [
      { title: 'Alpha Vest', price: 'USD 10.00' },
      { title: 'Beta Mat', price: 'USD 20.00' },
    ];
    expect(relevantProductCards(a as never, 'not the alpha vest, beta mat price',
      'Beta Mat is USD 20.00.').map((c) => c.title)).toEqual(['Beta Mat']);
    expect(relevantProductCards(a as never, 'alpha vest price',
      'Alpha Vest is USD 10.00.').map((c) => c.title)).toEqual(['Alpha Vest']);
  });
});
