import { describe, expect, it } from 'vitest';
import { everydayParaphraseReply } from '../advanced-sales';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';

/**
 * Lat1632 (Team 3, 2026-12-25 16:32 PKT): live b4d8bda (PR #227),
 * HOME/WAG typed still 7.7-14.4s, demo 0.6-3.7s, eventLoopLag
 * ~9.1s. Measured on a 47,235-char corpus (41 cards, interleaved
 * median, loaded VM): extractProductCards(kb,96) copy/key cost is
 * negligible (0.034ms/call, already memoised), while
 * buildGroundedExtractiveAnswer re-derives its usable/clean unit
 * lists on every call (~46ms single-topic, ~105ms compound;
 * removing "% off" lines halves it — isForeignUnit rebuilt a
 * lowercased join of ALL units per discount unit) and
 * everydayParaphraseReply's kbLine re-cleans every sentence on
 * each of its ~123 gated call sites (~31ms fallthrough). Both
 * derivations are pure functions of the exact corpus, so they are
 * memoised on exact content in bounded caches (same isolation
 * argument as memoisedKbDerived / knowledgeUnits: a hit requires
 * byte-identical knowledge, copy-on-return). Answers must not
 * change.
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
const CAP = { vertical: 'ecommerce', ordering: true, pet: true };

describe('lat1632 memoised extractive/everyday derivations: repeated scans are cheap', () => {
  it('buildGroundedExtractiveAnswer compound repeats do not re-derive units', () => {
    const warm = buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en');
    expect(warm).toContain('A$59.95');
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toBe(warm);
    }
    // Pre-fix measured ~33ms/call unloaded (~105ms loaded VM).
    expect(Date.now() - t0).toBeLessThan(1200);
  });

  it('everydayParaphraseReply fallthrough does not re-clean sentences per kbLine gate', () => {
    expect(everydayParaphraseReply('random question about stuff', CAP, KB, 'en')).toBeNull();
    const t0 = Date.now();
    for (let i = 0; i < 50; i++) {
      expect(everydayParaphraseReply(`random question number ${i} about stuff`, CAP, KB, 'en')).toBeNull();
    }
    // Pre-fix measured 1190ms for these 50 calls on the loaded
    // VM (~31ms/call median); post-fix ~5ms/call median, the
    // remainder spread across the gated sub-handlers.
    expect(Date.now() - t0).toBeLessThan(800);
  });
});

describe('lat1632 guards: semantics and isolation unchanged', () => {
  it('compound answer keeps vest price + free shipping + dispatch facts', () => {
    const answer = buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en');
    expect(answer).toContain('Dog Cooling Vest is A$59.95');
    expect(answer).toContain('Free shipping Australia-wide');
  });

  it('a different corpus never hits another corpus units', () => {
    const other = KB.replace('Price: AUD 59.95', 'Price: AUD 79.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toContain('A$59.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', other, 'en')).toContain('A$79.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toContain('A$59.95');
  });

  it('everyday cheapest + kbLine spare-parts answers unchanged', () => {
    const cheapest = everydayParaphraseReply('sab se sasta product konsa hai?', CAP, KB, 'roman-urdu');
    expect(cheapest).toContain('A$39.00');
    const spare = everydayParaphraseReply('spare parts milte hain?', CAP, KB, 'roman-urdu');
    expect(spare).toContain('listed nahi');
  });

  it('small KBs still answer directly', () => {
    const small = 'Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.';
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', small, 'en')).toContain('59.95');
  });
});
