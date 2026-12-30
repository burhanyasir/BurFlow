import { describe, expect, it } from 'vitest';
import * as adv from '../advanced-sales';
import {
  compoundTwoQuestionCompletion,
  objectionTrustCompletion,
  tennisCompletion,
  verticalOutcomeTermsCompletion,
} from '../advanced-sales';

/**
 * Lat2153: audit of the baqi completers after lat2053 cached
 * variantStockCompletion's patterns. The brain late-completion
 * chain runs every exported *Completion on every turn over
 * grounding+capability+business knowledge. Measured warm on a
 * synthetic 107.7k doubled corpus (160 records x2) for a plain
 * shipping ask: the 74-completer chain constructed 1,268 new
 * RegExp per call — verticalOutcomeTermsCompletion alone 828
 * (bound-card title-token tests per card, spec/named title-term
 * tests), objectionTrustCompletion 380 (mentioned-item token
 * tests per priced item), compoundTwoQuestionCompletion 27,
 * the rest small. Every construction in the completer range
 * (categoryMissCompletion..EOF) is flag-'i'/none except the
 * matchAll 'gi' sites, which cachedRegExp bypasses uncached,
 * and none relies on lastIndex — so routing them through the
 * bounded (1024, FIFO) source+flags cache from lat2053 is
 * semantics-identical. A hit requires identical source, so no
 * tenant fact leaks through a pattern. Answers pinned below.
 */
function corpus(tag: string, records = 160): string {
  const filler =
    `\n[${tag} guide] Keeping ${tag} customers comfortable means shade, `
    + 'fresh water, rest breaks and watching for signs of overheating '
    + 'on warm days, with a calm waiting area and clear signage.';
  let kb = `[${tag} products] Free shipping Australia-wide.`;
  for (let i = 0; i < records; i++) {
    kb += `\n\nProduct: ${tag} Cooling Vest ${i}\nPrice: AUD ${50 + i}.95`
      + `\nDetails: ${tag} vest number ${i} with breathable mesh, sizes XS to XL, machine washable.`
      + filler;
  }
  return kb;
}

function countRegExpConstructions<T>(fn: () => T): { result: T; calls: number } {
  const Orig = globalThis.RegExp;
  let calls = 0;
  class Counting extends Orig {
    constructor(...args: never[]) {
      super(...args);
      calls += 1;
    }
  }
  globalThis.RegExp = Counting as typeof RegExp;
  try {
    return { result: fn(), calls };
  } finally {
    globalThis.RegExp = Orig;
  }
}

const SHIP_MSG = 'do you offer free shipping?';
const SHIP_ANS = 'Free shipping Australia-wide.';

describe('latency-completers-regexp-recompile-2153', () => {
  it('warm completer chain does not recompile patterns per card/item', () => {
    const kb = corpus('Alpha2153');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    const names = Object.keys(adv)
      .filter((n) => /Completion$/.test(n)
        && n !== 'multiTurnCorrectionCompletion')
      .sort();
    const runChain = () => {
      for (const name of names) {
        (adv as Record<string, Function>)[name](
          SHIP_MSG, doubled, 'en', SHIP_ANS);
      }
    };
    runChain(); // warm caches
    const { calls } = countRegExpConstructions(() => {
      runChain();
      runChain();
      runChain();
    });
    // Base recompiled ~1,268 per chain pass (3,804 over 3);
    // warm passes need ~zero new patterns (gi matchAll sites
    // bypass the cache by design and stay counted).
    expect(calls).toBeLessThan(150);
  });

  it('vertical-outcome bound-card conclusion unchanged', () => {
    const out = verticalOutcomeTermsCompletion(
      'monthly advisory mein kya kya shamil hai aur charges kya hain',
      'Service: Monthly Advisory\nPrice: AUD 200\n'
        + 'Details: includes monthly reports, calls and quarterly reviews.',
      'roman-urdu', 'Details listed nahi hain.');
    expect(out?.replace || '').toMatch(/Monthly Advisory/);
    expect(out?.replace || '').toMatch(/A\$200/);
    expect(out?.replace || '').toMatch(/monthly reports/);
  });

  it('objection-trust discount conclusion unchanged', () => {
    const out = objectionTrustCompletion(
      'is there a discount code for the Trail Jacket?',
      'Product: Trail Jacket\nPrice: AUD 80.00\nDetails: warm jacket.',
      'en', 'The Trail Jacket is AUD 80.00.');
    expect(out?.replace || '').toMatch(/don't have a discount code listed/i);
    expect(out?.replace || '').toMatch(/Trail Jacket is A\$80/);
  });

  it('vertical completer maths conclusion unchanged', () => {
    const out = tennisCompletion(
      'tennis lessons ka total 4 lessons ke liye kitna hoga?',
      'Tennis lessons A$30 per lesson. Court hire A$20 per hour.',
      'roman-urdu', 'Tennis lessons listed hain.');
    expect(out?.replace || '').toMatch(/4 × A\$30 = A\$120/);
  });

  it('compound two-question conclusion unchanged', () => {
    const out = compoundTwoQuestionCompletion(
      'do you offer free shipping and what is the Trail Jacket price?',
      'Product: Trail Jacket\nPrice: AUD 80.00\nDetails: warm jacket.\n'
        + 'Free shipping Australia-wide.',
      'en', 'Free shipping Australia-wide.');
    expect(out?.append || '').toMatch(/Trail Jacket is listed at A\$80\.00/);
  });

  it('interleaved tenants keep their own conclusions', () => {
    const kbA = 'Service: Monthly Advisory\nPrice: AUD 200\n'
      + 'Details: includes alpha reports and calls.';
    const kbB = 'Service: Monthly Advisory\nPrice: AUD 350\n'
      + 'Details: includes bravo reports and calls.';
    const msg = 'monthly advisory mein kya kya shamil hai aur charges kya hain';
    const a1 = verticalOutcomeTermsCompletion(msg, kbA, 'roman-urdu', 'x');
    const b1 = verticalOutcomeTermsCompletion(msg, kbB, 'roman-urdu', 'x');
    const a2 = verticalOutcomeTermsCompletion(msg, kbA, 'roman-urdu', 'x');
    expect(a1?.replace || '').toMatch(/A\$200/);
    expect(b1?.replace || '').toMatch(/A\$350/);
    expect(a2).toEqual(a1);
  });
});
