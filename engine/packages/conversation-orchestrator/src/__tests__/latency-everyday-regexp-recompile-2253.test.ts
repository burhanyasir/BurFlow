import { describe, expect, it } from 'vitest';
import { everydayParaphraseReply } from '../advanced-sales';

/**
 * Lat2253: lat2153 residual — everydayParaphraseReply (the
 * composer the brain tries before the canned decline) still
 * constructed 109 new RegExp per warm call on a fallthrough ask
 * over the synthetic 107.7k doubled corpus (160 records x2).
 * Stack attribution: 96 from the shared-head scan
 * (namedHeads46: one `\b<head>\b` construction per card, cap
 * 96 cards, same head recompiled per card) + 13 from the
 * COLOURS52 find (one construction per colour name, every
 * call). Early-return asks (cheapest/gift/refund) still paid
 * the 13. All 83 `new RegExp(` sites in the everyday range
 * (everydayParaphraseReply..categoryMissCompletion) are
 * flag-'i'/none except 4 'gi' matchAll/exec sites, which
 * cachedRegExp bypasses uncached, and none relies on
 * lastIndex — so routing them through lat2053's bounded
 * (1024, FIFO) source+flags cache is semantics-identical.
 * A hit requires identical source, so no tenant fact leaks
 * through a pattern. Answers pinned below.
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

const STORE = { vertical: 'ecommerce' };
const SMALL_KB = [
  'Product: Trail Jacket',
  'Price: AUD 80.00',
  'Details: Trail Jacket in black and orange colours, sizes M and XL.',
  '',
  'Product: Trail Vest',
  'Price: AUD 60.00',
  'Details: Trail Vest in blue colour.',
  '',
  'Free shipping Australia-wide. Refunds are processed within 5 business days.',
].join('\n');

describe('latency-everyday-regexp-recompile-2253', () => {
  it('warm fallthrough calls do not recompile per card/colour', () => {
    const kb = corpus('Alpha2253');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    const msg = 'do you offer free shipping?';
    // Warm any caches, then count constructions over repeat calls.
    expect(everydayParaphraseReply(msg, STORE, doubled, 'en')).toBeNull();
    const { result, calls } = countRegExpConstructions(() => {
      let out: string | null = 'x';
      for (let i = 0; i < 3; i++) {
        out = everydayParaphraseReply(msg, STORE, doubled, 'en');
      }
      return out;
    });
    expect(result).toBeNull();
    // Base recompiled 109 per call (327 over 3: 96 shared-head
    // card tests + 13 colour-name tests); warm calls need ~zero.
    expect(calls).toBeLessThan(20);
  });

  it('colour availability answer unchanged', () => {
    const out = everydayParaphraseReply(
      'trail jacket black colour milega?', STORE, SMALL_KB, 'roman-urdu');
    expect(out).toMatch(/listed colours black, orange/);
    expect(out).toMatch(/A\$80\.00/);
  });

  it('shared-head both-rates answer unchanged', () => {
    const out = everydayParaphraseReply(
      'trail dono ke rates batao', STORE, SMALL_KB, 'roman-urdu');
    expect(out).toMatch(/Trail Vest — A\$60\.00/);
    expect(out).toMatch(/Trail Jacket — A\$80\.00/);
  });

  it('split-between-people maths unchanged', () => {
    const out = everydayParaphraseReply(
      'ek trail jacket do doston mein baantna hai, har ek kitna de ga?',
      STORE, SMALL_KB, 'roman-urdu');
    expect(out).toMatch(/A\$80\.00 \/ 2 = A\$40\.00/);
  });

  it('cheapest answer unchanged on the big corpus', () => {
    const kb = corpus('Alpha2253');
    const out = everydayParaphraseReply(
      'sab se sasta wala konsa hai?', STORE, `${kb}\n${kb}`, 'roman-urdu');
    expect(out).toMatch(/Alpha2253 Cooling Vest 0/);
    expect(out).toMatch(/A\$50\.95/);
  });

  it('interleaved tenants keep their own conclusions', () => {
    const kbB = SMALL_KB.replace('AUD 80.00', 'AUD 95.00')
      .replace('black and orange', 'green and white');
    const msg = 'trail jacket black colour milega?';
    const a1 = everydayParaphraseReply(msg, STORE, SMALL_KB, 'roman-urdu');
    const b1 = everydayParaphraseReply(msg, STORE, kbB, 'roman-urdu');
    const a2 = everydayParaphraseReply(msg, STORE, SMALL_KB, 'roman-urdu');
    expect(a1).toMatch(/black, orange/);
    expect(b1).not.toMatch(/black, orange/);
    expect(a2).toEqual(a1);
  });
});
