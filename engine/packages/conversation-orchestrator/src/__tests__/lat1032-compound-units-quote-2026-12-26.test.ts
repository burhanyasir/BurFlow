import { describe, expect, it } from 'vitest';
import {
  compoundTwoQuestionCompletion,
  conditionalConsequenceCompletion,
} from '../advanced-sales';

/**
 * Lat1032 (2026-12-26 10:32 PKT): live HOME median 17.49s / WAG
 * 10.64s (probe-0953) vs demos 1.86s; local base 355fc49b.
 * Prior slices already memoised title derivations, extractive
 * units/everyday/free-shipping/answer, capability profile,
 * bindNamedCards + fingerprint + fresh copies, moneyValue,
 * relevantProductCards hot loop (lat0832), plan pricing, kb
 * lines/sentences/blocks and everyday line results.
 * Basket profile (40,584-char WAG / 19,844-char HOME corpus):
 * compoundTwoQuestionCompletion 3.6-4.2ms/call WAG, 1.1-2.6ms
 * HOME — the largest unmemoised per-turn slice left (called up
 * to 3x/turn in conversation-brain); conditionalConsequence-
 * Completion shares the same shape. Inside both, the quotable-
 * units list (kbLines -> sentence split -> strip -> filter over
 * the whole corpus, 764 units WAG) was rebuilt every call
 * (0.37-0.67ms/call alone) and every topic's quote() re-scanned
 * those units with its regex (40 representative scans =
 * 1.35ms), including topics the visitor never asked about,
 * because segment arguments evaluate before add() checks asked.
 * Fix is exact-semantics only: both units variants memoised via
 * memoisedKbDerived (byte-identical KB hit, copy-on-return) and
 * quote results memoised per exact corpus + variant + pattern
 * source/flags (bounded 8 corpora x 1024 patterns, global/
 * sticky/small-KB scan directly as before). Answers unchanged.
 * Honest scope: seconds-scale HOME/WAG latency is mostly
 * LLM/cold-wake; this CPU slice alone will not cure it.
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
const MSG = 'vest price aur delivery kitne din';
const ANS = 'The vest is AUD 59.95.';
const EXPECTED_APPEND =
  'Shipping is free in Australia — no shipping charge at checkout. ' +
  'On delivery time listed here: Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days.';

describe('lat1032 compound units/quote stays cheap', () => {
  it('repeat compound completion over 40k corpus', () => {
    expect(compoundTwoQuestionCompletion(MSG, WAG, 'en', ANS)?.append)
      .toBe(EXPECTED_APPEND);
    const t0 = Date.now();
    let hits = 0;
    for (let i = 0; i < 1000; i++) {
      hits += compoundTwoQuestionCompletion(MSG, WAG, 'en', ANS)?.append?.length ?? 0;
    }
    expect(hits).toBe(1000 * EXPECTED_APPEND.length);
    // Pre-fix measured ~3.6-4.2ms/call (1000 calls >> 2400ms);
    // post-fix ~0.9ms/call node, ~1.7 under loaded-VM vitest.
    expect(Date.now() - t0).toBeLessThan(2400);
  });
});

describe('lat1032 guards: completion answers unchanged', () => {
  it('exchange facet still quotes the listed exchange unit', () => {
    expect(compoundTwoQuestionCompletion(
      'vest price aur wrong size exchange policy', WAG, 'en', ANS)?.append)
      .toBe('On exchange/returns listed here: Wrong-size exchange is available within 30 days.');
  });

  it('changed corpus never serves a stale quoted unit', () => {
    const changed = WAG.replaceAll(
      'dispatched within 1-3 business days and estimated delivery is 3-7 days',
      'dispatched within 5-9 business days and estimated delivery is 10-14 days');
    const out = compoundTwoQuestionCompletion(MSG, changed, 'en', ANS)?.append ?? '';
    expect(out).toContain('dispatched within 5-9 business days');
    expect(out).not.toContain('1-3 business days');
    // And the original corpus still answers its own numbers after.
    expect(compoundTwoQuestionCompletion(MSG, WAG, 'en', ANS)?.append)
      .toBe(EXPECTED_APPEND);
  });

  it('conditional completion unchanged on faulty conditional', () => {
    const out = conditionalConsequenceCompletion(
      'agar vest ke baad bhi dog garam rahe to refund milega', WAG, 'en', ANS);
    expect(out?.replace).toContain(
      'Faulty or damaged items get a refund or replacement with photo proof.');
  });

  it('small corpus still completes without the cache path', () => {
    const small = '[Vest] Dog Cooling Vest AUD 59.95. Free shipping Australia-wide. ' +
      'Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days.';
    const out = compoundTwoQuestionCompletion(MSG, small, 'en', ANS)?.append ?? '';
    expect(out).toContain('dispatched within 1-3 business days');
  });
});
