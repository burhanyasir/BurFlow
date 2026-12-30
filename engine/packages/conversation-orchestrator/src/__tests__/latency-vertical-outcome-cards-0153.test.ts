import { describe, expect, it } from 'vitest';
import { verticalOutcomeTermsCompletion } from '../advanced-sales';

/**
 * Lat0153: verticalOutcomeTermsCompletion rebuilt its bound-card
 * catalogue on every call, before any relevance gate: a full
 * kb.split(/\n\n+/) plus three regex matches per block and an
 * O(cards^2) dedupe (findIndex + toLowerCase per comparison),
 * then re-tokenised every card title for binding scores — even
 * for a plain shipping ask returning null. Measured warm on the
 * synthetic 107.7k doubled corpus (160 records x2): 6,495
 * match/test ops over 3 calls, ~7.5ms/call. The card list and
 * title tokens are pure functions of the exact KB text (the
 * message only scores/binds afterwards), so they are memoised
 * in memoisedKbDerived's bounded LRU — a hit requires
 * byte-identical knowledge, so one tenant's cards can never
 * answer for another's and a rescanned/edited KB rebuilds.
 * Conclusions pinned below on cache-sized KBs, including
 * interleaved tenants and an edited-KB rebuild.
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

function padded(lines: string[]): string {
  const filler = 'Our team replies during opening hours and the '
    + 'waiting area has seating, water and clear signage for visitors. ';
  return [...lines, filler.repeat(30)].join('\n');
}

function countScanOps<T>(fn: () => T): { result: T; ops: number } {
  const origMatch = String.prototype.match;
  const origTest = RegExp.prototype.test;
  let ops = 0;
  String.prototype.match = function (this: string, ...args: never[]) {
    ops += 1;
    return origMatch.apply(this, args);
  } as typeof String.prototype.match;
  RegExp.prototype.test = function (this: RegExp, ...args: never[]) {
    ops += 1;
    return origTest.apply(this, args);
  } as typeof RegExp.prototype.test;
  try {
    return { result: fn(), ops };
  } finally {
    String.prototype.match = origMatch;
    RegExp.prototype.test = origTest;
  }
}

const SHIP_MSG = 'do you offer free shipping?';
const SHIP_ANS = 'Free shipping Australia-wide.';

describe('latency-vertical-outcome-cards-0153', () => {
  it('warm repeat calls do not rebuild the card catalogue', () => {
    const kb = corpus('Alpha0153');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    verticalOutcomeTermsCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = verticalOutcomeTermsCompletion(SHIP_MSG, doubled, 'en', SHIP_ANS);
      }
      return out;
    });
    expect(result).toBeNull();
    // Base re-split the corpus and re-matched every block per
    // call (6,495 match/test ops over 3 calls); warm calls only
    // score/bind against the memoised cards.
    expect(ops).toBeLessThan(3000);
  });

  it('bound-card conclusion unchanged on cache-sized KBs, interleaved', () => {
    const kbA = padded([
      'Service: Monthly Advisory',
      'Price: AUD 200',
      'Details: includes alpha reports and calls.',
    ]);
    const kbB = padded([
      'Service: Monthly Advisory',
      'Price: AUD 350',
      'Details: includes bravo reports and calls.',
    ]);
    const msg = 'monthly advisory mein kya kya shamil hai aur charges kya hain';
    const a1 = verticalOutcomeTermsCompletion(msg, kbA, 'roman-urdu', 'x');
    const b1 = verticalOutcomeTermsCompletion(msg, kbB, 'roman-urdu', 'x');
    const a2 = verticalOutcomeTermsCompletion(msg, kbA, 'roman-urdu', 'x');
    expect(a1?.replace || '').toMatch(/A\$200/);
    expect(a1?.replace || '').toMatch(/alpha reports/);
    expect(b1?.replace || '').toMatch(/A\$350/);
    expect(b1?.replace || '').toMatch(/bravo reports/);
    expect(a2).toEqual(a1);
  });

  it('edited KB rebuilds instead of serving stale cards', () => {
    const before = padded([
      'Service: Monthly Advisory',
      'Price: AUD 200',
      'Details: includes alpha reports and calls.',
    ]);
    const after = padded([
      'Service: Monthly Advisory',
      'Price: AUD 275',
      'Details: includes alpha reports and calls.',
    ]);
    const msg = 'monthly advisory mein kya kya shamil hai aur charges kya hain';
    expect(verticalOutcomeTermsCompletion(msg, before, 'roman-urdu', 'x')?.replace || '')
      .toMatch(/A\$200/);
    expect(verticalOutcomeTermsCompletion(msg, after, 'roman-urdu', 'x')?.replace || '')
      .toMatch(/A\$275/);
  });
});
