import { describe, expect, it } from 'vitest';
import {
  bindNamedCards,
  everydayParaphraseReply,
  extractProductCards,
} from '../advanced-sales';

/**
 * Lat0753 (2026-12-26 07:53 PKT): live PR #230, HOME/WAG median
 * ~13s vs demos ~1.6s. Local tip ff8edf91 (35 over live).
 * Profile of the everyday fallthrough (47,235-char / 41-card
 * corpus, 3000 calls): everydayParaphraseReply self 19.6%,
 * bindKeySegmentId 8.7%, dedupeRichestCards 6.9%, GC 5.7%,
 * bindNamedCards 3.3%, faulty|damaged + refund|replacement KB
 * scans 4.3%. Root cause of the bind slice: lat0432 interned
 * each card's content segment behind a WeakMap keyed by card
 * OBJECT, but extractProductCards copy-on-return hands every
 * completer/turn fresh card objects, so the WeakMap misses and
 * the segment string is rebuilt + rehashed per card per turn.
 * Measured: bindNamedCards repeat on the same card objects
 * 0.0073ms/call vs fresh copies of the same cards 0.0719ms/call
 * (~10x), fresh extract+bind 0.0966ms/call. Fix: a title-keyed
 * segment cache validated by exact content (price, variants and
 * variantPrices elementwise against a snapshot), so a fresh copy
 * of an unchanged card reuses its interned id while any content
 * change re-interns. Answers must not change.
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

const freshCards = () =>
  extractProductCards(KB, 96).filter((c) => c.title && c.price);

describe('lat0753 bind segment: fresh copies do not re-intern', () => {
  it('bindNamedCards repeat over fresh card copies stays cheap', () => {
    const base = freshCards();
    expect(base.length).toBe(41);
    // Warm: first bind interns every segment.
    expect(bindNamedCards(base.map((c) => ({ ...c })), 'cooling vest price')
      .map((c) => c.title)).toEqual(['Dog Cooling Vest']);
    const t0 = Date.now();
    let hits = 0;
    for (let i = 0; i < 3000; i++) {
      hits += bindNamedCards(base.map((c) => ({ ...c })), 'cooling vest price').length;
    }
    expect(hits).toBe(3000);
    // Pre-fix measured 386ms/3000 in this suite (VM load shared);
    // threshold keeps >2x separation without flaking on load.
    expect(Date.now() - t0).toBeLessThan(180);
  });
});

describe('lat0753 guards: changed content never stale-hits', () => {
  const catalogue = (alphaPrice: string | undefined) => [
    { title: 'Alpha Widget', price: alphaPrice, variants: ['S', 'XL'] },
    { title: 'Beta Gadget', price: 'USD 20.00', variants: ['S'] },
    { title: 'Gamma Gizmo', price: 'USD 30.00' },
    { title: 'Delta Device', price: 'USD 40.00' },
    { title: 'Epsilon Engine', price: 'USD 50.00' },
    { title: 'Zeta Zapper', price: 'USD 60.00' },
    { title: 'Eta Emitter', price: 'USD 70.00' },
    { title: 'Theta Thing', price: 'USD 80.00' },
    { title: 'Iota Item', price: 'USD 90.00' },
  ];

  it('same titles, price removed: unpriced card no longer binds', () => {
    expect(bindNamedCards(catalogue('USD 10.00'), 'alpha widget price')
      .map((c) => c.title)).toEqual(['Alpha Widget']);
    // Fresh objects, identical titles, Alpha now unpriced: a stale
    // segment id would memo-hit and return Alpha anyway.
    expect(bindNamedCards(catalogue(undefined), 'alpha widget price')
      .map((c) => c.title)).not.toContain('Alpha Widget');
    // And back again (fresh copies each time).
    expect(bindNamedCards(catalogue('USD 10.00'), 'alpha widget price')
      .map((c) => c.title)).toEqual(['Alpha Widget']);
  });

  it('same title at a different price binds the caller card', () => {
    const bound = bindNamedCards(catalogue('USD 12.50'), 'alpha widget price');
    expect(bound.map((c) => c.title)).toEqual(['Alpha Widget']);
    expect(bound[0].price).toBe('USD 12.50');
  });

  it('everyday answers identical, cheapest still exact', () => {
    const ask = 'sab se sasta cooling item konsa hai?';
    const a = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    expect(everydayParaphraseReply(ask, CAP, KB, 'roman-urdu')).toBe(a);
    expect(a).toContain('39.00');
    expect(everydayParaphraseReply('do you sell spare parts?', CAP, KB, 'en'))
      .toContain('not listed');
  });
});
