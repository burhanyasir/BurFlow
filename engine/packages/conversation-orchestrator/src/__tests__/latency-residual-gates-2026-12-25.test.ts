import { describe, expect, it } from 'vitest';
import { brain156ResidualCompletion, brain159ResidualCompletion } from '../advanced-sales';

/**
 * Latency Team 3, 2026-12-25 00:32 PKT. Live probe 23:53: chip
 * "What are your pricing plans?" 17.03s, typed exact-stock 19.73s,
 * health eventLoopLagRecentMaxMs 8498 — deterministic answers past
 * the 10s brain ceiling / 12s chat deadline, i.e. timers starved by
 * synchronous work. Local profile (22-26k KB, warm): the residual
 * completers receive a grounding+capability+dump concat of
 * 93-120k chars; Brain159 re-split that concat with a direct
 * kb.split(...) + strip/collapse/filter map BEFORE its compound
 * gate on every turn (the identical pipeline kbCleanedSentences
 * already memoises for Brain151/152/156), and Brain156 ran its
 * full-corpus Product-block askedPrice() scan unconditionally
 * before the priceAsk/privacy gate. Fixes are lazy gating +
 * memoised sentences only; outputs pinned identical below.
 */
const filler = '\n[Guide] Keeping pets comfortable in hot summers means shade, fresh water, rest breaks and watching for signs of overheating such as heavy panting. Always check the pavement first!';
const kb = 'Product: Dog Cooling Vest\nPrice: AUD 59.95. Variant: M / Single | Price: AUD 59.95.\n[Shipping] Free shipping Australia-wide. Order dispatched within 1-3 business days, estimated delivery 7-17 days after dispatch.\n[Returns] Faulty or damaged items get a refund or replacement with photo proof. Return postage is paid by the customer.\n[Pricing] Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.\n'
  + filler.repeat(160);

function bigScanCount(fn: () => void): { split: number; productBlock: number } {
  const orig = RegExp.prototype.exec;
  let split = 0; let productBlock = 0;
  // @ts-ignore test instrumentation
  RegExp.prototype.exec = function (this: RegExp, str: string) {
    if (str && str.length > 1000) {
      if (this.source === '\\n|(?<=[.!?])\\s+') split++;
      if (/^Product:\\s/.test(this.source)) productBlock++;
    }
    return orig.call(this, str);
  };
  try { fn(); } finally { RegExp.prototype.exec = orig; }
  return { split, productBlock };
}

describe('Brain159 residual — no corpus split before compound gate', () => {
  it('non-compound pricing chip performs zero big corpus splits, returns null', () => {
    // Warm the memoised cleaned-sentences cache as Brain152/156 do
    // earlier in the same turn with the identical concat.
    brain159ResidualCompletion('dispatch kitne din mein hoga aur delivery kitne din lagegi?', kb, 'roman-urdu', 'Free shipping listed hai.');
    let out: unknown;
    const scans = bigScanCount(() => {
      out = brain159ResidualCompletion('What are your pricing plans?', kb, 'en',
        'Here are the plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.');
    });
    expect(out).toBeNull();
    expect(scans.split).toBe(0);
  });

  it('compound dispatch+delivery half still appended from listed lines', () => {
    const out = brain159ResidualCompletion(
      'dispatch kitne din mein hoga aur delivery kitne din lagegi?', kb, 'roman-urdu',
      'Free shipping listed hai.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toMatch(/1-3/);
    expect(text).toMatch(/7-17|7–17/);
  });
});

describe('Brain156 residual — askedPrice scan gated', () => {
  it('irrelevant message performs zero Product-block corpus scans', () => {
    let out: unknown;
    const scans = bigScanCount(() => {
      out = brain156ResidualCompletion('What are your pricing plans?', kb, 'en',
        'Here are the plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.');
    });
    expect(out).toBeNull();
    expect(scans.productBlock).toBe(0);
  });

  it('price half beside privacy facet still quoted from own KB', () => {
    const out = brain156ResidualCompletion(
      'kya aap mera data collect karte hain, aur cooling vest kitne ki hai?', kb, 'roman-urdu',
      'Data collect karna yahan listed nahi hai.');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('59.95');
  });
});
