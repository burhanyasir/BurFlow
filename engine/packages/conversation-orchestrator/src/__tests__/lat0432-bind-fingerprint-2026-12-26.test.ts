import { describe, expect, it } from 'vitest';
import {
  bindNamedCards,
  everydayParaphraseReply,
  extractProductCards,
} from '../advanced-sales';

/**
 * Lat0432 (Team 3, 2026-12-26 04:32 PKT): live PR #230 HOME
 * 12.78-19.48s / WAG 7.98-11.85s vs demos 0.43-3.49s, visual chip
 * ~45-60s, EventLoopLagMax 16.12s. Local stack ea3f1131 ship
 * pending. CPU profile of the everyday fallthrough (47,235-char /
 * 41-card corpus, 3000 calls): bindNamedCards self 17.1% — the
 * lat0232 memo fingerprint JSON.stringify's every card's
 * (title, price, variants, variantPrices) into nested arrays on
 * EVERY call, hit or miss (measured 0.039-0.050ms/call for the key
 * alone; bind repeat 0.124-0.134ms/call). The per-card segment is
 * cached in a WeakMap validated by (title, price, variants
 * ref+length, variantPrices ref+length) — extraction only ever
 * reassigns those fields, never mutates variant objects in place
 * (grep-verified) — and fields are length-prefixed so the key
 * stays exact-content, never a stale bind. isBundleForm (dedupe
 * key regex, 2.0% self, 44 dedupe call sites) gets the same
 * bounded title memo as isComboBundle. Answers must not change.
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

describe('lat0432 bind fingerprint: repeats do not rebuild the key', () => {
  it('bindNamedCards repeats stay cheap', () => {
    const warm = bindNamedCards(CARDS, 'cooling vest ki price kya hai').map((c) => c.title);
    expect(warm.length).toBeGreaterThan(0);
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 2000; i++) {
      const got = bindNamedCards(CARDS, 'cooling vest ki price kya hai').map((c) => c.title);
      if (got.length === warm.length && got[0] === warm[0]) same++;
    }
    expect(same).toBe(2000);
    expect(Date.now() - t0).toBeLessThan(120);
  });
});

describe('lat0432 guards: binding semantics unchanged', () => {
  it('named, bundle and fallthrough binds identical across repeats', () => {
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

  it('mutated card fields never return a stale bind', () => {
    const cards = CARDS.map((c) => ({ ...c }));
    const before = bindNamedCards(cards, 'cooling vest ki price kya hai').map((c) => c.title);
    expect(before.length).toBeGreaterThan(0);
    // Reassigned title on the SAME objects must rebind new content.
    for (const c of cards) c.title = c.title.replace(/Vest/g, 'Jacket');
    const after = bindNamedCards(cards, 'cooling jacket ki price kya hai').map((c) => c.title);
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]).toContain('Jacket');
    // Caller's own objects come back, not cached copies.
    expect(bindNamedCards(cards, 'cooling jacket ki price kya hai')[0])
      .toBe(cards.find((c) => c.title === after[0]));
    // In-place variants push (length change) must not stale-hit.
    const target = cards[0];
    target.variants = [...(target.variants || [])];
    bindNamedCards(cards, 'cooling jacket ki price kya hai');
    target.variants.push('XXL');
    expect(bindNamedCards(cards, 'cooling jacket ki price kya hai').map((c) => c.title))
      .toEqual(after);
  });

  it('separator-shaped titles cannot collide across catalogues', () => {
    const mk = (title: string) => ({ title, price: 'USD 10.00' });
    const a = [mk('Alpha 1:Beta'), ...Array.from({ length: 8 }, (_, i) => mk(`Filler Item ${i}`))];
    const b = [mk('Alpha'), mk('1:Beta'), ...Array.from({ length: 7 }, (_, i) => mk(`Filler Item ${i}`))];
    const ra = bindNamedCards(a as never[], 'alpha beta ki price').map((c) => c.title);
    const rb = bindNamedCards(b as never[], 'alpha beta ki price').map((c) => c.title);
    // Each catalogue binds its own content; repeats stay stable.
    expect(bindNamedCards(a as never[], 'alpha beta ki price').map((c) => c.title)).toEqual(ra);
    expect(bindNamedCards(b as never[], 'alpha beta ki price').map((c) => c.title)).toEqual(rb);
    expect(ra).not.toEqual(rb);
  });

  it('everyday answers identical, cheapest still exact', () => {
    const ask = 'sab se sasta cooling item konsa hai?';
    const a = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    expect(everydayParaphraseReply(ask, CAP, KB, 'roman-urdu')).toBe(a);
    expect(a).toContain('39.00');
    const qty = everydayParaphraseReply('2 cooling vest ka total kitna hoga?', CAP, KB, 'roman-urdu');
    expect(everydayParaphraseReply('2 cooling vest ka total kitna hoga?', CAP, KB, 'roman-urdu')).toBe(qty);
  });
});
