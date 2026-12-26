import { describe, expect, it } from 'vitest';
import * as A from '../advanced-sales';

/**
 * Lat1632 (2026-12-26 16:32 PKT): next slice after lat1232
 * (shared completion sentences) + lat1432 (general-halves
 * gate), both in base d3bae717. Local profile, 40,584-char
 * WAG corpus, all 73 exported *Completion functions:
 * compoundTwoQuestionCompletion is the top per-turn cost on
 * every ask shape (vest null-path ~1.30ms of a ~3.40ms
 * chain, compound ~1.13ms, exchange ~0.73ms; shared-CPU
 * contention inflates absolutes, ranking stable). CPU
 * profile of the vest path: the named-price binder's
 * per-call memoStr caches dominate — titleTokens /
 * amountOf / unitTitle / cardTitle / isCardUnit /
 * blockLabel / blockProduct are pure functions of their
 * string argument, yet their caches are rebuilt inside
 * every call, so every turn re-derives tokens, amounts and
 * titles for the same catalogue records, and stemWord
 * re-stems the same title terms. Fix is exact-semantics
 * only: those pure derivations move to bounded
 * module-level caches (copy-on-return for token arrays);
 * words-dependent scores (headScore / qualifierScore /
 * titleCoversAsk / blockTitle) stay per-call. Answers
 * unchanged. Honest scope: live seconds-scale latency is
 * mostly LLM/cold-wake; this ms slice will not cure it.
 */
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days. ` +
  `Wrong-size exchange is available within 30 days. Faulty or damaged items get a refund or replacement with photo proof. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`).join('\n\n');
const PRODUCTS = Array.from({ length: 40 }, (_, i) =>
  `[Product page ${i}] Product: Pet Cooling Item ${i} Vest Harness Mat\nPrice: AUD ${(39 + i).toFixed(2)}\nVariant: XS / S / M / L / XL\nURL: https://store.example/products/item-${i}\n` +
  `This cooling item ${i} helps dogs stay comfortable on hot summer days in Australia. Wet it, wring it out and put it on your dog. ` +
  `Christmas Sale: 20% off. Free shipping Australia-wide on every order.`).join('\n\n');
const WAG = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes XS, S, M, L, XL.\nFree shipping Australia-wide.\n\n${PRODUCTS}\n\n${FILLER}`;
const MSG = 'vest price kitna hai';
const ANS = 'The vest is AUD 59.95.';

describe('lat1632 named-price binder stays cheap on repeat turns', () => {
  it('repeat compound completion over 40k corpus', () => {
    const once = A.compoundTwoQuestionCompletion(MSG, WAG, 'en', ANS);
    const t0 = Date.now();
    let sink = 0;
    for (let i = 0; i < 600; i++) {
      sink += JSON.stringify(
        A.compoundTwoQuestionCompletion(MSG, WAG, 'en', ANS))?.length ?? 0;
    }
    expect(sink).toBe(600 * (JSON.stringify(once)?.length ?? 0));
    // Measured in vitest, isolated: pre-fix ~408ms/300
    // calls, post-fix ~267ms/300 (pure derivations cached);
    // isolated node bench vest 1.46-3.64 -> 0.55-0.58ms/call.
    // Bound is contention-tolerant (parallel test files +
    // shared CPU inflated this loop to ~1135ms/600).
    expect(Date.now() - t0).toBeLessThan(1400);
  });
});

describe('lat1632 guards: named-price answers unchanged', () => {
  const KB = [
    '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes XS, S, M, L, XL.',
    '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness\nPrice: AUD 79.95\nSizes XS, S, M.',
    '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nSizes XS, S, M.',
    'Free shipping Australia-wide on every order. Wrong-size exchange within 30 days.',
  ].join('\n\n');

  it('vest price + shipping binds the single vest, never harness/pack', () => {
    const out = A.compoundTwoQuestionCompletion(
      'vest price and shipping charge?', KB, 'en', 'Shipping is free.');
    expect(JSON.stringify(out)).toContain('59.95');
    expect(JSON.stringify(out)).not.toContain('79.95');
    expect(JSON.stringify(out)).not.toContain('99.95');
  });

  it('changed corpus never serves a stale amount', () => {
    const changed = KB.replace('Price: AUD 59.95', 'Price: AUD 64.95');
    const out = A.compoundTwoQuestionCompletion(
      'vest price and shipping charge?', changed, 'en', 'Shipping is free.');
    expect(JSON.stringify(out)).toContain('64.95');
    const back = A.compoundTwoQuestionCompletion(
      'vest price and shipping charge?', KB, 'en', 'Shipping is free.');
    expect(JSON.stringify(back)).toContain('59.95');
  });

  it('absent named thing stays an honest not-listed', () => {
    const out = A.compoundTwoQuestionCompletion(
      'monitor price and shipping charge?', KB, 'en', 'Shipping is free.');
    expect(JSON.stringify(out).toLowerCase()).toContain('not in the listed');
    expect(JSON.stringify(out)).not.toContain('59.95');
  });

  it('stemWord results unchanged', () => {
    expect(A.stemWord('shipping')).toBe('ship');
    expect(A.stemWord('pricing')).toBe('price');
    expect(A.stemWord('sizes')).toBe('size');
    expect(A.stemWord('vest')).toBe('vest');
    expect(A.stemWord('cooling')).toBe('cool');
  });
});
