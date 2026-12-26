import { describe, expect, it } from 'vitest';
import { compoundGeneralHalvesReply } from '../brain164-intercept';
import { brain151ResidualCompletion, languageSupportReply } from '../advanced-sales';

/**
 * Lat1432 (2026-12-26 14:32 PKT): live probe 13:53 median
 * 15.86s / max 25.24s, cold restart (probe-1353-2026-12-26);
 * local base 657025f0. Prior slices memoised KB derivations,
 * title/bind/money/plan-pricing etc. (lat1232 completion
 * sentences is a parallel branch, not in this base, and is
 * not repeated here). Next slice profiled locally: the
 * per-turn completion chain's most expensive null-path member
 * is brain151ResidualCompletion, and ~all of its cost is
 * compoundGeneralHalvesReply, which runs on EVERY turn yet
 * unconditionally sorts ~140 CAPITALS keys and constructs
 * ~3 RegExp per country plus ~2 per author, then runs the
 * maths parser — even for "vest price kitna hai", which
 * contains no 'capital', no 'who wrote'/'kis ne likha' and
 * no digit, so none of those branches can ever match.
 * Fix is exact-semantics gating only: each table scan runs
 * only when its necessary literal is present, maths only
 * when a digit is present (every maths return needs a
 * number), and the sorted key lists / compiled patterns are
 * built once at module load instead of per call. Answers
 * unchanged. Honest scope: seconds-scale live latency is
 * mostly LLM/cold-wake; this ms CPU slice alone will not
 * cure 15.86s median. Sell-ready NAHI.
 */
const PLAIN = [
  'vest price kitna hai',
  'wrong size ho gaya to exchange ka process kya hai, postage kon dega?',
  'do you deliver to Sydney and how long does it take?',
  'Pro plan mein kitni conversations milti hain?',
];

describe('lat1432 general-halves scan stays cheap on plain asks', () => {
  it('repeat plain asks with no capital/author/digit', () => {
    for (const msg of PLAIN) expect(compoundGeneralHalvesReply(msg)).toEqual([]);
    const t0 = Date.now();
    let sink = 0;
    for (let i = 0; i < 250; i++) {
      for (const msg of PLAIN) sink += compoundGeneralHalvesReply(msg).length;
    }
    expect(sink).toBe(0);
    // Pre-fix measured ~7ms/call under shared-CPU contention
    // (1000 calls ~seconds); post-fix the gated scan is a
    // substring check. Threshold stays well under pre-fix.
    expect(Date.now() - t0).toBeLessThan(400);
  });
});

describe('lat1432 guards: general halves unchanged', () => {
  it('capital compound half still answered', () => {
    expect(compoundGeneralHalvesReply(
      'capital of France kya hai aur vest ki price kya hai?'))
      .toContain('France ka capital Paris hai.');
    expect(compoundGeneralHalvesReply(
      'What is the capital of Australia and do you ship there?'))
      .toContain('The capital of Australia is Canberra.');
    expect(compoundGeneralHalvesReply(
      'Pakistan ka capital konsa hai aur delivery kitne din mein hoti hai?'))
      .toContain('Pakistan ka capital Islamabad hai.');
  });

  it('author compound half still answered', () => {
    expect(compoundGeneralHalvesReply(
      'who wrote Hamlet and what is the vest price?'))
      .toContain('Hamlet was written by William Shakespeare.');
    expect(compoundGeneralHalvesReply(
      'Hamlet kis ne likha aur vest price kitna hai?'))
      .toContain('Hamlet William Shakespeare ne likha tha.');
  });

  it('maths compound half still answered', () => {
    const out = compoundGeneralHalvesReply('6 times 7, and Pro price kitna hai?');
    expect(out.some((h) => h.includes('42'))).toBe(true);
  });

  it('unknown capital still declines honestly, product ask not hijacked', () => {
    const out = compoundGeneralHalvesReply(
      'capital of Atlantis kya hai aur vest price kitna hai?');
    expect(out.some((h) => /Atlantis/.test(h) && /andaza nahi/.test(h))).toBe(true);
    expect(compoundGeneralHalvesReply('capital of France poster price kitna hai?'))
      .toEqual([]);
  });

  it('brain151 plain vest ask still null, language reply unchanged', () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide.';
    expect(brain151ResidualCompletion(
      'vest price kitna hai', kb, 'en', 'The vest is AUD 59.95.')).toBeNull();
    expect(languageSupportReply('kya aap Urdu mein baat kar sakte hain?', {}, 'roman-urdu'))
      .toContain('26 languages');
    expect(languageSupportReply('vest price kitna hai', {}, 'en')).toBeNull();
  });
});
