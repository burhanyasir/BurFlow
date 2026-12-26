import { describe, expect, it } from 'vitest';
import {
  bindNamedCards,
  everydayParaphraseReply,
  extractProductCards,
} from '../advanced-sales';

/**
 * Lat0232 (Team 3, 2026-12-26 02:32 PKT): live PR #230 HOME/WAG
 * still 7.5-13s vs demos 0.4-3.5s; lat0053 capability memo is in
 * the integrate stack, so next slice is the everyday fallthrough
 * (~0.8-1.4ms/call on the 47,235-char / 41-card corpus). CPU
 * profile: bindNamedCards ~34% inclusive of the fallthrough —
 * dozens of gates re-bind the same cards+message in one turn,
 * each time rebuilding term counts and re-scoring every card
 * (titleTerms 2-3x per card, size-token regex per card).
 * bindNamedCards is a pure function of (title, price, variants,
 * variantPrices) per card in order + the exact message, so it is
 * memoised on that exact content (indices, mapped back onto the
 * caller's own card objects); uncached path computes terms once.
 * Answers must not change.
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
const CARDS = extractProductCards(KB, 96).filter((c) => c.title && c.price);

describe('lat0232 bind memo: repeated binds are cheap', () => {
  it('bindNamedCards repeats do not re-score the catalogue', () => {
    const warm = bindNamedCards(CARDS, 'cooling vest ki price kya hai').map((c) => c.title);
    expect(warm.length).toBeGreaterThan(0);
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 1000; i++) {
      const got = bindNamedCards(CARDS, 'cooling vest ki price kya hai').map((c) => c.title);
      if (got.length === warm.length && got[0] === warm[0]) same++;
    }
    expect(same).toBe(1000);
    expect(Date.now() - t0).toBeLessThan(90);
  });

  it('everyday fallthrough repeats stay fast', () => {
    const warm = everydayParaphraseReply('kuch aur batao zara', CAP, KB, 'roman-urdu');
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 200; i++) {
      if (everydayParaphraseReply('kuch aur batao zara', CAP, KB, 'roman-urdu') === warm) same++;
    }
    expect(same).toBe(200);
    expect(Date.now() - t0).toBeLessThan(320);
  });
});

describe('lat0232 guards: binding semantics unchanged', () => {
  it('named product, bundle and head-noun binds identical across repeats', () => {
    for (const msg of [
      'cooling vest ki price kya hai',
      'vest ka direct link de do',
      'XL mat mangwana hai',
      'kuch aur batao zara',
    ]) {
      const first = bindNamedCards(CARDS, msg).map((c) => c.title);
      for (let i = 0; i < 3; i++) {
        expect(bindNamedCards(CARDS, msg).map((c) => c.title)).toEqual(first);
      }
    }
    expect(bindNamedCards(CARDS, 'kuch aur batao zara')).toEqual([]);
  });

  it('modifier-only neighbour still does not bind (laptop stand)', () => {
    const cards = [
      { title: 'Laptop Stand', price: 'USD 49.00' },
      { title: 'Wireless Mouse', price: 'USD 29.00' },
      { title: 'USB Cable', price: 'USD 9.00' },
      { title: 'Desk Lamp', price: 'USD 39.00' },
      { title: 'Office Chair', price: 'USD 199.00' },
      { title: 'Monitor Arm', price: 'USD 79.00' },
      { title: 'Keyboard Tray', price: 'USD 59.00' },
      { title: 'Webcam Cover', price: 'USD 12.00' },
    ] as never[];
    expect(bindNamedCards(cards, 'laptop ki price').map((c) => c.title)).toEqual([]);
    expect(bindNamedCards(cards, 'laptop stand ki price')[0].title).toBe('Laptop Stand');
    // Repeat after the memo is warm: same verdicts.
    expect(bindNamedCards(cards, 'laptop ki price')).toEqual([]);
  });

  it('changed card content never returns a stale bind', () => {
    const changed = CARDS.map((c) => ({ ...c }));
    const before = bindNamedCards(changed, 'cooling vest ki price kya hai').map((c) => c.title);
    expect(before.length).toBeGreaterThan(0);
    // Same array shape, different titles: must bind the new content.
    const renamed = changed.map((c) => ({ ...c, title: c.title.replace(/Vest/g, 'Jacket') }));
    const after = bindNamedCards(renamed, 'cooling jacket ki price kya hai').map((c) => c.title);
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]).toContain('Jacket');
    // Caller's own objects come back, not cached copies.
    expect(bindNamedCards(renamed, 'cooling jacket ki price kya hai')[0])
      .toBe(renamed.find((c) => c.title === after[0]));
  });

  it('everyday answers identical, cheapest still exact', () => {
    const ask = 'sab se sasta cooling item konsa hai?';
    const a = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    expect(everydayParaphraseReply(ask, CAP, KB, 'roman-urdu')).toBe(a);
    expect(a).toContain('39.00');
  });
});
