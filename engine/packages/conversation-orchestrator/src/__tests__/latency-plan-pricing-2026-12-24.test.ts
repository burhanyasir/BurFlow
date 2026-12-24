import { describe, expect, it } from 'vitest';
import { giftBulkCorporateCompletion, parsePlanPricing } from '../advanced-sales';

/**
 * Latency Team 3, 2026-12-24 22:32 PKT: measured on a 32,696-char
 * corpus (plans + 10 products + guide filler), warm deterministic
 * turns (6 typed messages, mock KB, LLM keys unset):
 * parsePlanPricing was called ~13x/turn and re-ran its two
 * full-corpus matchAll plan regexes every call (0.27-0.60ms/call
 * micro-bench under parallel-team load, 6 big-receiver execs and
 * ~196k receiver chars per call on this corpus), and
 * giftBulkCorporateCompletion computed its plan list up front —
 * 4 per-plan-name regex scans (Free/Starter/Pro/Advanced
 * `\b<name>\s+\$...\s*\/\s*month`) plus variant/price and
 * free-line scans over the whole concatenated corpus on EVERY
 * turn before any message gate (the 20:32 bench's 0.50/turn x 8
 * regex, 70,942-char receiver lever). Fixes are pure
 * memoisation on exact KB content + lazy gating only; these
 * tests pin identical outputs, no stale/cross-tenant prices,
 * copy-on-return, and zero warm/ungated corpus plan scans.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const products = Array.from({ length: 10 }, (_, i) =>
  `[Product ${i}] Product: Cooling Item ${i}\nPrice: AUD ${39 + i}.95. Variant: M / Single | Price: AUD ${39 + i}.95. Variant: M / 2-Pack | Price: AUD ${69 + i}.95. Washable cooling item number ${i} for dogs in Australia.`,
).join('\n\n');
const kb =
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (1,000 conversations/month), Pro $49/month (10,000 conversations/month), Advanced $99/month (50,000 conversations/month).\n'
  + products + filler.repeat(170);
const kbEdited = kb.replace('Pro $49/month', 'Pro $59/month');

function bigPlanScanCount(fn: () => void): number {
  const orig = RegExp.prototype.exec;
  let n = 0;
  // @ts-ignore test instrumentation
  RegExp.prototype.exec = function (this: RegExp, str: string) {
    if (str && str.length > 1000
      && (/Professional\|Advanced/.test(this.source)
        || /^\\b(Free|Starter|Pro|Advanced)\\s\+\\\$/.test(this.source)
        || /^Variant:/.test(this.source)
        || /^Free\\s\+\\\$0/.test(this.source))) n++;
    return orig.call(this, str);
  };
  try { fn(); } finally { RegExp.prototype.exec = orig; }
  return n;
}

describe('parsePlanPricing memoisation (~13 calls/turn re-scanning corpus)', () => {
  it('identical results cold and warm; edited KB never stale', () => {
    const expected = [
      { name: 'Free', amount: 0 }, { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 }, { name: 'Advanced', amount: 99 },
    ];
    expect(parsePlanPricing(kb)).toEqual(expected);
    expect(parsePlanPricing(kb)).toEqual(expected);
    expect(parsePlanPricing(kbEdited).find((p) => p.name === 'Pro')?.amount).toBe(59);
    expect(parsePlanPricing(kb).find((p) => p.name === 'Pro')?.amount).toBe(49);
  });

  it('caller sort/mutation never poisons the cache', () => {
    const out = parsePlanPricing(kb);
    out.sort((a, b) => b.amount - a.amount);
    out[0].amount = 9999;
    out.push({ name: 'Poison', amount: 1 });
    const again = parsePlanPricing(kb);
    expect(again.map((p) => p.amount)).toEqual([0, 29, 49, 99]);
    expect(again.some((p) => p.name === 'Poison')).toBe(false);
  });

  it('warm calls perform zero corpus plan-regex scans', () => {
    parsePlanPricing(kb);
    const scans = bigPlanScanCount(() => {
      for (let i = 0; i < 20; i++) parsePlanPricing(kb);
    });
    expect(scans).toBe(0);
  });
});

describe('giftBulkCorporateCompletion plan header lazy gate (8 ungated scans/turn)', () => {
  it('irrelevant message performs zero corpus plan/price scans', () => {
    const scans = bigPlanScanCount(() => {
      for (let i = 0; i < 5; i++) {
        giftBulkCorporateCompletion('cooling vest price?', kb, 'en', 'The vest is listed here.');
      }
    });
    expect(scans).toBe(0);
  });

  it('yearly branch still lists the same monthly prices', () => {
    const out = giftBulkCorporateCompletion(
      'yearly rate kitna padega?', kb, 'en', 'Here is some answer text.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain(
      'Listed monthly prices: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.');
  });

  it('edited KB prices are not stale in the yearly branch', () => {
    const out = giftBulkCorporateCompletion(
      'yearly rate kitna padega?', kbEdited, 'en', 'Here is some answer text.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('Pro $59/month');
    expect(text).not.toContain('Pro $49/month');
  });
});
