import { describe, expect, it } from 'vitest';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';

/**
 * Lat2032 (Team 3, 2026-12-25 20:32 PKT): live 6e901b7 (PR #228),
 * probe 19:53 HOME/WAG typed 8.16-18.32s, chip 8.86s, demos
 * 1.0-4.45s. Re-measured at low VM load (load avg ~0.25-1.4) on
 * the 47,235-char corpus (41 cards, interleaved median) on top of
 * lat1632+lat1832: everyday fallthrough ~6.5-8.5ms/call,
 * extractive single ~5.7-9.9ms, extractive compound ~7.8-10.1ms,
 * resolveCapabilityProfile ~1.8-4.1ms, relevant-negated
 * ~4.6-9.4ms — extractive ranking is the largest remaining
 * per-call slice, and the brain calls it from ~20 sites, several
 * with identical (query, knowledge, language) in one turn
 * (fast-factual, dump retry, groundedFallback, verifier retry),
 * each repeat re-running the full gated-handler + ranking scan
 * over every usable unit. The answer is a pure function of
 * (message, knowledge, language, internal) — no Date/random/env
 * in the path — so it is memoised on exact content in a bounded
 * entry-array cache: a hit requires byte-identical knowledge, so
 * an answer can never cross tenants or survive a KB rescan.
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

describe('lat2032 extractive answer memo: identical repeats are cheap', () => {
  it('compound repeats do not re-run ranking', () => {
    const warm = buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en');
    expect(warm).toContain('A$59.95');
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toBe(warm);
    }
    expect(Date.now() - t0).toBeLessThan(300);
  });

  it('single-topic repeats do not re-run ranking', () => {
    const warm = buildGroundedExtractiveAnswer('cooling vest price?', KB, 'en');
    expect(warm).toContain('59.95');
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(buildGroundedExtractiveAnswer('cooling vest price?', KB, 'en')).toBe(warm);
    }
    expect(Date.now() - t0).toBeLessThan(300);
  });
});

describe('lat2032 guards: semantics and isolation unchanged', () => {
  it('a different corpus never hits another corpus answer', () => {
    const other = KB.replace('Price: AUD 59.95', 'Price: AUD 79.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toContain('A$59.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', other, 'en')).toContain('A$79.95');
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', KB, 'en')).toContain('A$59.95');
  });

  it('language is part of the answer, not shared across languages', () => {
    const en = buildGroundedExtractiveAnswer('cooling vest price?', KB, 'en');
    const ru = buildGroundedExtractiveAnswer('cooling vest price?', KB, 'roman-urdu');
    expect(en).toContain('59.95');
    expect(ru).toContain('59.95');
    expect(ru).not.toBe(en);
    expect(buildGroundedExtractiveAnswer('cooling vest price?', KB, 'en')).toBe(en);
  });

  it('unanswerable repeats stay null, small KBs still answer', () => {
    expect(buildGroundedExtractiveAnswer('do you sell laptops and phones?', KB, 'en')).toBeNull();
    expect(buildGroundedExtractiveAnswer('do you sell laptops and phones?', KB, 'en')).toBeNull();
    const small = 'Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.';
    expect(buildGroundedExtractiveAnswer('vest price and shipping charge?', small, 'en')).toContain('59.95');
  });
});
