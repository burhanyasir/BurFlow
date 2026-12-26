import { describe, expect, it } from 'vitest';
import {
  baseProductTitle,
  everydayParaphraseReply,
  isComboBundle,
  moneyMonthlyValue,
  moneyValue,
  packSizeOf,
  pricePeriod,
} from '../advanced-sales';

/**
 * Lat0632 (Team 3, 2026-12-26 06:32 PKT): live PR #230, probe-0553
 * HOME median 14.19s / WAG 12.58s (cold restart, 18s uptime) vs
 * demos 1.62s. Local tip c493466a (28 over live) ship pending.
 * CPU profile of the everyday fallthrough (47,235-char / 41-card
 * corpus, 1500 calls, VM load shared): everydayParaphraseReply
 * self 14.8%, GC 12.1%, titleMemoGet 9.5% (a one-line Map.get
 * wrapper V8 does not inline at this call volume, 7 call sites),
 * moneyValue+moneyAmountValue 6.5% (131 call sites; pure function
 * of the price string, measured 2.83us/call, same catalogue prices
 * re-parsed dozens of times per turn), distributed everyday-gate
 * regexes 1.3-2.5% each. Fix: bounded exact-price memo for
 * moneyValue/pricePeriod (same FIFO bound as the title memos,
 * long strings skip) and titleMemoGet call sites inlined to
 * cache.get. Answers must not change; range/from/multi-amount
 * strings still have no single value.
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

describe('lat0632 money memo: repeats do not re-parse', () => {
  it('moneyValue repeats over a catalogue price set stay cheap', () => {
    const prices = Array.from({ length: 41 }, (_, i) => `AUD ${(39 + i).toFixed(2)}`);
    let warm = 0;
    for (const p of prices) warm += moneyValue(p) || 0;
    expect(warm).toBeGreaterThan(0);
    const t0 = Date.now();
    let sum = 0;
    for (let i = 0; i < 100_000; i++) sum += moneyValue(prices[i % 41]) || 0;
    expect(sum).toBeGreaterThan(0);
    expect(Date.now() - t0).toBeLessThan(100);
  });
});

describe('lat0632 guards: money/title semantics unchanged', () => {
  it('moneyValue exact, ranges and from-prices still null', () => {
    expect(moneyValue('AUD 59.95')).toBe(59.95);
    expect(moneyValue('$49/month')).toBe(49);
    expect(moneyValue('A$1,299.00')).toBe(1299);
    expect(moneyValue('$40-$60')).toBeNull();
    expect(moneyValue('A$59.95–A$99.95')).toBeNull();
    expect(moneyValue('from $29')).toBeNull();
    expect(moneyValue('')).toBeNull();
    expect(moneyValue(undefined)).toBeNull();
    // Repeats (memo hits) identical, nulls included.
    for (let i = 0; i < 3; i++) {
      expect(moneyValue('AUD 59.95')).toBe(59.95);
      expect(moneyValue('$40-$60')).toBeNull();
    }
  });

  it('pricePeriod / monthly ranking unchanged', () => {
    expect(pricePeriod('$49/month')).toBe('month');
    expect(pricePeriod('$10/week')).toBe('week');
    expect(pricePeriod('$588/year')).toBe('year');
    expect(pricePeriod('AUD 59.95')).toBeNull();
    expect(moneyMonthlyValue('$588/year')).toBe(49);
    expect(moneyMonthlyValue('$49/month')).toBe(49);
    expect(moneyMonthlyValue('AUD 59.95')).toBe(59.95);
  });

  it('title memos still exact per title', () => {
    expect(baseProductTitle('Dog Cooling Vest 2-Pack')).toBe('dog cooling vest');
    expect(baseProductTitle('Dog Cooling Vest')).toBe('dog cooling vest');
    expect(packSizeOf('Cooling Bandana 2-Pack')).toBe(2);
    expect(packSizeOf('Dog Cooling Vest')).toBeNull();
    expect(isComboBundle('Cooling Vest + Bandana Bundle')).toBe(true);
    expect(isComboBundle('Dog Cooling Vest')).toBe(false);
    for (let i = 0; i < 3; i++) {
      expect(packSizeOf('Cooling Bandana 2-Pack')).toBe(2);
      expect(isComboBundle('Dog Cooling Vest')).toBe(false);
    }
  });

  it('everyday answers identical, cheapest still exact', () => {
    const ask = 'sab se sasta cooling item konsa hai?';
    const a = everydayParaphraseReply(ask, CAP, KB, 'roman-urdu');
    expect(everydayParaphraseReply(ask, CAP, KB, 'roman-urdu')).toBe(a);
    expect(a).toContain('39.00');
  });
});
