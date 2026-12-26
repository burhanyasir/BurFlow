import { describe, expect, it } from 'vitest';
import * as A from '../advanced-sales';

/**
 * Lat1232 (2026-12-26 12:32 PKT): live HOME/WAG 7.8-16.4s vs
 * demos 1.3-4.6s (ship-2026-12-26-1203, PR #231 live); local
 * base 3879f8c8. Prior slices already memoised title
 * derivations, extractive units/everyday/free-shipping/answer,
 * capability profile, bindNamedCards + fingerprint + copies,
 * moneyValue, relevantProductCards hot loop (lat0832),
 * compound/conditional units+quote+size chart (lat1032), plan
 * pricing, kb lines/sentences/blocks and everyday lines.
 * Next slice profiled locally (40,584-char WAG corpus, all 72
 * exported *Completion functions = the per-turn chain in
 * conversation-brain): 38.2ms/turn for a plain vest-price ask
 * where every completion returns null, 36.0ms compound,
 * 12.6ms on an 11,898-char HOME corpus. Root: 61 completions
 * each re-derive the identical cleaned sentence list
 * (kbSentences -> strip [header] -> collapse -> trim ->
 * length/product-line filter, 904 raw -> 682 derived)
 * BEFORE their relevance/context gate, at 0.45ms/call
 * measured = ~27ms/turn of pure repetition. Only
 * objectionTrust/verticalDetail memoised their copy.
 * Fix is exact-semantics only: one shared memoised
 * kbCompletionSentences (the >8 variant, 57 sites) via
 * memoisedKbDerived (byte-identical KB hit, copy-on-return)
 * and the existing kbCleanedSentences for the identical >12
 * variant (4 sites). Answers unchanged.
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
const MSG = 'vest price kitna hai';
const ANS = 'The vest is AUD 59.95.';

type Completion = (m: string, kb: string, lang: 'en', ans: string) => unknown;
const completions = Object.entries(A)
  .filter(([k, v]) => /Completion$/.test(k) && typeof v === 'function')
  .map(([, v]) => v as Completion);
const chain = (msg: string, kb: string, ans: string): number => {
  let sink = 0;
  for (const f of completions) {
    try { sink += JSON.stringify(f(msg, kb, 'en', ans))?.length ?? 0; } catch { /* gated */ }
  }
  return sink;
};

describe('lat1232 completion sentence derivation stays cheap', () => {
  it('repeat full completion chain over 40k corpus', () => {
    expect(completions.length).toBeGreaterThanOrEqual(70);
    const once = chain(MSG, WAG, ANS);
    const t0 = Date.now();
    let sink = 0;
    for (let i = 0; i < 50; i++) sink += chain(MSG, WAG, ANS);
    expect(sink).toBe(50 * once);
    // Pre-fix measured ~38ms/turn node (50 turns ~1900ms);
    // post-fix the shared derivation is a cache slice.
    expect(Date.now() - t0).toBeLessThan(1100);
  });
});

describe('lat1232 guards: completion answers unchanged', () => {
  const LOCK_KB = `[Locksmith] Locksmith services are available for homes and cars across the area. ` +
    `Key cutting A$15 per key. Lock change A$85 per lock.\n\n${FILLER}`;
  it('locksmith completion still quotes the listed sentence', () => {
    const out = A.locksmithCompletion('locksmith available hai kya', LOCK_KB, 'en', 'Yes, we can help.');
    expect(JSON.stringify(out)).toContain('Locksmith services are available');
  });

  it('changed corpus never serves a stale sentence', () => {
    const changed = LOCK_KB.replace('Locksmith services are available for homes and cars',
      'Locksmith services are available for offices and shops');
    expect(JSON.stringify(A.locksmithCompletion(
      'locksmith available hai kya', changed, 'en', 'Yes, we can help.')))
      .toContain('offices and shops');
    expect(JSON.stringify(A.locksmithCompletion(
      'locksmith available hai kya', LOCK_KB, 'en', 'Yes, we can help.')))
      .toContain('homes and cars');
  });

  it('small corpus still completes without the cache path', () => {
    const small = '[Locksmith] Locksmith services are available for homes and cars.';
    expect(JSON.stringify(A.locksmithCompletion(
      'locksmith available hai kya', small, 'en', 'Yes, we can help.')))
      .toContain('Locksmith services are available');
  });

  it('plain vest ask still returns null from vertical completions', () => {
    expect(A.locksmithCompletion(MSG, WAG, 'en', ANS)).toBeNull();
    expect(A.tennisCompletion(MSG, WAG, 'en', ANS)).toBeNull();
    expect(A.vrArcadeCompletion(MSG, WAG, 'en', ANS)).toBeNull();
  });
});
