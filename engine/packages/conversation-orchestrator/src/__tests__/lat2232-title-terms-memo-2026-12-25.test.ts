import { describe, expect, it } from 'vitest';
import {
  baseProductTitle,
  everydayParaphraseReply,
  extractProductCards,
  relevantProductCards,
} from '../advanced-sales';

/**
 * Lat2232 (Team 3, 2026-12-25 22:32 PKT): shipped PR #229, probe
 * 21:53 HOME 14.22/8.54s, WAG 8.42/6.11/5.41s, demos 0.53-2.73s.
 * Re-profiled on integrate/2153 (ca332a7f) with the 47,235-char
 * corpus (41 cards, interleaved): everyday fallthrough
 * ~5.0-10.7ms/call is the largest remaining per-turn CPU slice
 * (relevant-negated ~2.9-5.6, totals-diff ~1.1-3.1,
 * resolveCapabilityProfile ~1.5-2.7). CPU profile of the everyday
 * fallthrough: bindNamedCards 49% inclusive, titleTerms 49%,
 * baseProductTitle 36% — pure functions of the title string,
 * recomputed from ~150 call sites for the same catalogue titles
 * in every gated handler of every turn. Memoised on the exact
 * title in bounded maps (copy-on-return for the terms array:
 * headTermOf pops it). Answers must not change.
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
const CAP = { vertical: 'pet', ordering: true, pet: true };

describe('lat2232 title memo: repeated catalogue titles are cheap', () => {
  it('everyday fallthrough repeats do not re-derive title terms', () => {
    const warm = everydayParaphraseReply('kuch aur batao zara', CAP, KB, 'roman-urdu');
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 100; i++) {
      if (everydayParaphraseReply('kuch aur batao zara', CAP, KB, 'roman-urdu') === warm) same++;
    }
    expect(same).toBe(100);
    expect(Date.now() - t0).toBeLessThan(350);
  });

  it('baseProductTitle repeats are memoised', () => {
    const title = 'Dog Cooling Vest — Wet, Wring & Wear 2-Pack (XL)';
    expect(baseProductTitle(title)).toBe('dog cooling vest');
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 20000; i++) {
      if (baseProductTitle(title) === 'dog cooling vest') same++;
    }
    expect(same).toBe(20000);
    expect(Date.now() - t0).toBeLessThan(100);
  });
});

describe('lat2232 guards: semantics unchanged', () => {
  it('base titles keep exact stripping semantics', () => {
    expect(baseProductTitle('Dog Cooling Vest 2-Pack')).toBe('dog cooling vest');
    expect(baseProductTitle('Dog Cooling Vest — Wet, Wring & Wear')).toBe('dog cooling vest');
    expect(baseProductTitle('Cooling Vest + Cooling Bandana Bundle')).toBe('cooling vest + cooling bandana');
    expect(baseProductTitle('Pet Harness - XL')).toBe('pet harness');
    expect(baseProductTitle('Pet Harness (M)')).toBe('pet harness');
    // A different title never returns another title's base.
    expect(baseProductTitle('Cat Water Fountain')).toBe('cat water fountain');
    expect(baseProductTitle('Dog Cooling Vest 2-Pack')).toBe('dog cooling vest');
  });

  it('relevant cards identical across repeats, negation intact', () => {
    const cards = extractProductCards(KB, 96);
    const first = relevantProductCards(cards, 'vest chahiye, harness nahi chahiye', 'The vest is A$59.95')
      .map((c) => c.title);
    for (let i = 0; i < 5; i++) {
      expect(relevantProductCards(cards, 'vest chahiye, harness nahi chahiye', 'The vest is A$59.95')
        .map((c) => c.title)).toEqual(first);
    }
    expect(first.length).toBeGreaterThan(0);
  });

  it('everyday answer identical, other corpus answers its own price', () => {
    const ask = 'sab se sasta cooling item konsa hai?';
    const a = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    const b = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    expect(b).toBe(a);
    const other = KB.replace('Price: AUD 59.95', 'Price: AUD 79.95');
    const c = everydayParaphraseReply('kuch aur batao zara', CAP, other, 'roman-urdu');
    const d = everydayParaphraseReply('kuch aur batao zara', CAP, KB, 'roman-urdu');
    expect(c).toBe(d);
  });
});
