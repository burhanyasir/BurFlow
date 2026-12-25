import { describe, expect, it } from 'vitest';
import {
  extractProductCards, negatedCardTitles, relevantProductCards,
} from '../advanced-sales';

/**
 * Lat1832 (Team 3, 2026-12-25 18:32 PKT): live 6e901b7 (PR #228),
 * probe 17:53 HOME/WAG typed 3.96-17.61s, demos 0.48-4.83s.
 * Measured on the 47,235-char corpus (41 cards, interleaved
 * median, loaded VM) on top of the lat1632 memoisation:
 * relevantProductCards was the largest remaining per-turn slice
 * (~111-146ms/call median plain, ~889ms/call when the ask itself
 * negated a product) — it called negatedCardTitles(cards,
 * message) once PER CARD inside its scoring map (41 identical
 * recomputations, each binding over the whole catalogue), and
 * negatedCardTitles itself ran its context bindForQuantity over
 * every card even when the message had no negated clause at all
 * (the context terms are only read inside the negated-clause
 * loop). Both are pure functions of the same arguments, so the
 * set is computed once per relevantProductCards call and
 * negatedCardTitles returns early when no clause is negated.
 * Answers must not change: same cards, same exclusions.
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
const CARDS = extractProductCards(KB, 96);
const REPLY = 'Dog Cooling Vest is A$59.95 with free shipping Australia-wide. Sizes XS to XL are listed.';

describe('lat1832 relevant cards: negation set computed once, not per card', () => {
  it('relevantProductCards repeats do not recompute negated titles per card', () => {
    const warm = relevantProductCards(CARDS, 'cooling vest size?', REPLY);
    expect(warm.length).toBeGreaterThan(0);
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(relevantProductCards(CARDS, `cooling vest size ${i}?`, REPLY)
        .map((c) => c.title)).toEqual(warm.map((c) => c.title));
    }
    // Pre-fix: 4596ms for these 30 calls; post-fix ~3.1ms/call median.
    expect(Date.now() - t0).toBeLessThan(900);
  });

  it('negatedCardTitles with no negated clause does not bind the catalogue', () => {
    expect(negatedCardTitles(CARDS, 'cooling vest size?').size).toBe(0);
    const t0 = Date.now();
    for (let i = 0; i < 200; i++) {
      expect(negatedCardTitles(CARDS, `cooling vest size ${i}?`).size).toBe(0);
    }
    expect(Date.now() - t0).toBeLessThan(600);
  });
});

describe('lat1832 guards: card selection and exclusions unchanged', () => {
  it('plain ask still surfaces the named vest card first', () => {
    const cards = relevantProductCards(CARDS, 'cooling vest size?', REPLY);
    expect(cards[0].title).toContain('Dog Cooling Vest');
    expect(cards.length).toBeLessThanOrEqual(3);
  });

  it('negated product stays excluded from relevant cards', () => {
    const cards = relevantProductCards(
      CARDS, 'cooling vest nahi chahiye, sirf mat batao', REPLY);
    expect(cards.map((c) => c.title)).not.toContain('Dog Cooling Vest');
  });

  it('negatedCardTitles still excludes the negated product', () => {
    const excluded = negatedCardTitles(
      CARDS, 'cooling vest nahi chahiye, sirf mat batao');
    expect([...excluded].some((t) => t.includes('cooling vest'))).toBe(true);
  });

  it('small catalogue still works', () => {
    const small = extractProductCards(
      'Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.', 96);
    expect(relevantProductCards(small, 'vest price?', REPLY).length).toBe(1);
    expect(negatedCardTitles(small, 'vest price?').size).toBe(0);
  });
});
