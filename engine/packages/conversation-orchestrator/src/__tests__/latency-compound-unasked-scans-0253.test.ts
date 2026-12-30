import { describe, expect, it } from 'vitest';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

/**
 * Lat0253: compoundTwoQuestionCompletion ran two unbounded
 * corpus scans for topics the visitor never asked about, on
 * every call that reached the topic table:
 * - dimRecord2153 walked every headed block (label match +
 *   tokenise per block) although its result is only read by
 *   the sizes topic;
 * - replacementUnit1353b scanned every quotable unit for a
 *   replacement sentence although it only feeds the
 *   exchange/return segment.
 * add() drops unasked topics, so both scans were pure waste
 * on e.g. a plain shipping or price ask (measured warm on
 * the synthetic 107.7k doubled corpus: dim walk 642 blocks
 * and replacement find 1,282 units per call). Both are now
 * gated on their topic's asked predicate — the exact
 * predicate add() already used — so conclusions are
 * unchanged; pins below cover the asked paths.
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

describe('latency-compound-unasked-scans-0253', () => {
  it('warm shipping ask does not scan blocks/units for unasked size/exchange topics', () => {
    const kb = corpus('Alpha0253');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    compoundTwoQuestionCompletion(
      'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = compoundTwoQuestionCompletion(
          'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
      }
      return out;
    });
    expect(result).toBeNull();
    // Base: 7,293 match/test ops over 3 calls. Gated: ~1.5k.
    expect(ops).toBeLessThan(2000);
  });

  it('asked size dimension still binds the named record', () => {
    const kb = [
      '[VoltEdge] Electronics store, prices in US dollars.',
      '[27-inch Monitor] Product: 27-inch Monitor\nPrice: USD 199.99\nDetails: 27-inch QHD display, 165Hz refresh rate.\nAvailability: In stock',
      '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order.',
    ].join('\n\n');
    const out = compoundTwoQuestionCompletion(
      'monitor ka size kya hai aur shipping kitni hai?', kb, 'roman-urdu',
      'Shipping USD 6.99 hai.');
    expect(out?.append || '').toMatch(/27-inch/);
  });

  it('asked exchange process still composes the replacement sentence', () => {
    const kb = [
      '[Store] Pet store.',
      '[Returns policy] Wrong-size exchange within 30 days of delivery. A free replacement is sent after we receive the returned item. Customer pays return postage.',
      '[Shipping] Free shipping Australia-wide.',
    ].join('\n\n');
    const out = compoundTwoQuestionCompletion(
      'exchange ka process kya hai aur postage kon dega?', kb, 'roman-urdu',
      'Exchange ho jata hai.');
    expect(out?.append || '').toMatch(/replacement is sent/i);
  });
});
