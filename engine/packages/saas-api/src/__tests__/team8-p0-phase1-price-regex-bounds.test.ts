/**
 * Team 8 — P0 Phase 1 price/decline regex bounds + correctness
 * (2026-12-23 18:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items (docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap) untouched.
 *
 * classifyTurn runs on every recorded turn, and its regexes were the
 * remaining unbounded-work class inside the capped scans
 * (RESPONSE_SCAN_MAX 20,000):
 *  1. CORRECTNESS: currency-prefixed prices >= 1000 without commas
 *     were truncated to their first 3 digits — "$2500" extracted 250,
 *     "Rs 2500" 250, "$1250.50" 125 — because the comma-group
 *     alternative \d{1,3}(,\d{3})* matched a 3-digit prefix and the
 *     prefix form has no suffix/boundary forcing backtrack to the
 *     \d+ alternative (the suffix form "2500 PKR" was correct). A
 *     correct reply quoting a verified 2500 price was flagged
 *     wrongPrice and scored -50.
 *  2. QUADRATIC WORK: a 20,000-char digit run (inside the scan cap)
 *     made extractPrices backtrack at every position (~0.6-2.2s for
 *     one turn on this machine), and the three decline patterns'
 *     unbounded [^.]* did the same on repeated "listed nahi hai"
 *     (~190ms). Bounded digit runs / lookarounds / a bounded
 *     sentence gap make both linear; an absurd >15-digit amount
 *     still surfaces (as Infinity) so wrongPrice keeps flagging it
 *     instead of silently dropping it.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn, extractPrices } from '../services/knowledge-quality/turn-signals';

describe('extractPrices correctness', () => {
  it('extracts currency-prefixed prices >= 1000 in full, not 3 digits', () => {
    expect(extractPrices('Price is $2500')).toEqual([2500]);
    expect(extractPrices('Rs 2500 only')).toEqual([2500]);
    expect(extractPrices('PKR 2500')).toEqual([2500]);
    expect(extractPrices('$1250.50 total')).toEqual([1250.5]);
    expect(extractPrices('$10000')).toEqual([10000]);
  });

  it('keeps comma, decimal and suffix forms unchanged', () => {
    expect(extractPrices('Vest A$59.95, 2-pack $99.95')).toEqual([59.95, 99.95]);
    expect(extractPrices('$1,250 and Rs 2,500')).toEqual([1250, 2500]);
    expect(extractPrices('2500 PKR, 59.95 AUD, 119.90 dollars')).toEqual([2500, 59.95, 119.9]);
    expect(extractPrices('no prices here, order 1234 shipped')).toEqual([]);
  });

  it('a verified 2500 quoted as $2500 is not flagged wrongPrice', () => {
    const s = classifyTurn({
      question: 'price kya hai?',
      responseText: 'Is ki price $2500 hai.',
      businessType: 'ecommerce',
      verifiedPrices: [2500],
    });
    expect(s.flags.wrongPrice).toBe(false);
    expect(s.unverifiedPrices).toEqual([]);
  });

  it('an absurd >15-digit amount still flags wrongPrice', () => {
    const s = classifyTurn({
      question: 'price?',
      responseText: 'Only $99999999999999999999 today',
      businessType: 'ecommerce',
      verifiedPrices: [59.95],
    });
    expect(s.flags.wrongPrice).toBe(true);
  });
});

describe('regex work bounds (20k scan cap must mean bounded work)', () => {
  it('extractPrices on a 20,000-digit run is fast and finds no price', () => {
    const start = performance.now();
    expect(extractPrices('1'.repeat(20_000))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(300);
  });

  it('extractPrices on $ + 19,999 digits is fast', () => {
    const start = performance.now();
    extractPrices('$' + '1'.repeat(19_999));
    expect(performance.now() - start).toBeLessThan(300);
  });

  it('classifyTurn on repeated decline fragments is fast, still a decline when real', () => {
    const start = performance.now();
    const noise = classifyTurn({
      question: 'size?',
      responseText: 'listed nahi hai '.repeat(1_250),
      businessType: 'ecommerce',
    });
    expect(performance.now() - start).toBeLessThan(100);
    expect(noise.flags.decline).toBe(false);

    const real = classifyTurn({
      question: 'size?',
      responseText: 'Ye size listed nahi hai, is liye main andaza nahi lagaunga.',
      businessType: 'ecommerce',
    });
    expect(real.flags.decline).toBe(true);
    const english = classifyTurn({
      question: 'size?',
      responseText: 'That size is not listed here, so I will not guess.',
      businessType: 'ecommerce',
    });
    expect(english.flags.decline).toBe(true);
  });
});
