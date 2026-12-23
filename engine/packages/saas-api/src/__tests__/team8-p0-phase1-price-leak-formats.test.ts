/**
 * Team 8 — P0 Phase 1 classifyTurn format correctness
 * (2026-12-23 20:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items (docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap) untouched.
 * Bounds class baqi sirf wohi design-decision hisse hain, is liye
 * agli asal dark-stack correctness class audit se chuni: classifyTurn
 * ke flag semantics un formats par jo pehle cover nahi hue thay.
 *
 *  1. LAKH GROUPING MISSED: Pakistani/Indian grouping "Rs 1,00,000" /
 *     "12,34,567 PKR" extracted NOTHING — the comma alternative only
 *     knew western groups of three, and the plain alternative was
 *     blocked by the (?!,\d) guard. A wrong lakh-format price was
 *     never flagged wrongPrice.
 *  2. DECIMAL TRUNCATION: "$59.999" extracted 59 — the 2-digit
 *     decimal cap backtracked to no decimal at all and the guard
 *     let the integer part through, so the recorded unverified
 *     price was a number the reply never quoted.
 *  3. LEAK SUBSTRING: foreign-name leak was a bare includes(), so a
 *     foreign business named "Ali" flagged every reply containing
 *     "quality" and "Pet" flagged "competitor" — leak is -100, the
 *     harshest flag, on a word that never appeared.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn, extractPrices } from '../services/knowledge-quality/turn-signals';

describe('extractPrices lakh/crore grouping', () => {
  it('extracts Pakistani/Indian grouped amounts in full', () => {
    expect(extractPrices('Rs 1,00,000 only')).toEqual([100000]);
    expect(extractPrices('12,34,567 PKR')).toEqual([1234567]);
    expect(extractPrices('PKR 1,00,00,000')).toEqual([10000000]);
    expect(extractPrices('Rs 12,500 aur Rs 1,25,000')).toEqual([12500, 125000]);
  });

  it('western grouping and plain forms unchanged', () => {
    expect(extractPrices('$1,234,567 and $2500 and 59.95 AUD')).toEqual([1234567, 2500, 59.95]);
    expect(extractPrices('Rs 1,000')).toEqual([1000]);
  });

  it('a wrong lakh-format price flags wrongPrice; the verified one does not', () => {
    const wrong = classifyTurn({
      question: 'price kya hai?',
      responseText: 'Is ki price Rs 1,00,000 hai.',
      businessType: 'ecommerce',
      // 60000, not 50000: 100000 is a legit 2x total of 50000.
      verifiedPrices: [60000],
    });
    expect(wrong.flags.wrongPrice).toBe(true);
    expect(wrong.unverifiedPrices).toEqual([100000]);

    const right = classifyTurn({
      question: 'price kya hai?',
      responseText: 'Is ki price Rs 1,00,000 hai.',
      businessType: 'ecommerce',
      verifiedPrices: [100000],
    });
    expect(right.flags.wrongPrice).toBe(false);
  });

  it('comma-pathological reply stays fast (bounded groups)', () => {
    const start = performance.now();
    extractPrices('Rs ' + '1,'.repeat(9_998));
    expect(performance.now() - start).toBeLessThan(300);
  });
});

describe('extractPrices decimal handling', () => {
  it('a 3-decimal amount extracts whole, never truncated to the integer', () => {
    expect(extractPrices('Only $59.999 today')).toEqual([59.999]);
    expect(extractPrices('59.999 PKR')).toEqual([59.999]);
  });

  it('sentence punctuation after a price still extracts; version-like does not', () => {
    expect(extractPrices('Price $59.95. Next item $10.')).toEqual([59.95, 10]);
    expect(extractPrices('Version $59.95.5 is out')).toEqual([]);
    expect(extractPrices('Only $59.99999 today')).toEqual([]);
  });
});

describe('foreign-name leak word boundaries', () => {
  const base = { question: 'vest hai?', businessType: 'ecommerce' };

  it('a foreign name inside another word is not a leak', () => {
    expect(
      classifyTurn({ ...base, responseText: 'Our quality is great.', foreignBusinessNames: ['Ali'] })
        .flags.leak,
    ).toBe(false);
    expect(
      classifyTurn({ ...base, responseText: 'Competitor se behtar hai.', foreignBusinessNames: ['Pet'] })
        .flags.leak,
    ).toBe(false);
  });

  it('the foreign name as its own word still flags, incl. possessive/punctuation', () => {
    expect(
      classifyTurn({ ...base, responseText: 'WagBreeze ka vest hai.', foreignBusinessNames: ['WagBreeze'] })
        .flags.leak,
    ).toBe(true);
    expect(
      classifyTurn({ ...base, responseText: "Try WagBreeze's vest.", foreignBusinessNames: ['WagBreeze'] })
        .flags.leak,
    ).toBe(true);
    expect(
      classifyTurn({ ...base, responseText: 'Al-Noor store par milega.', foreignBusinessNames: ['Al-Noor'] })
        .flags.leak,
    ).toBe(true);
    expect(
      classifyTurn({ ...base, responseText: 'wagbreeze', foreignBusinessNames: ['WagBreeze'] }).flags.leak,
    ).toBe(true);
  });

  it('a longer word merely starting with the name is not a leak', () => {
    expect(
      classifyTurn({ ...base, responseText: 'WagBreezee style hai.', foreignBusinessNames: ['WagBreeze'] })
        .flags.leak,
    ).toBe(false);
  });
});
