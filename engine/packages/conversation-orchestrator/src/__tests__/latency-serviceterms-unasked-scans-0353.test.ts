import { describe, expect, it } from 'vitest';
import { serviceTermsCompletion } from '../advanced-sales';

/**
 * Lat0353: serviceTermsCompletion ran four unbounded corpus
 * sentence scans on every call before any relevance gate:
 * capLine / hireLine / perPersonLine (only read via
 * capacityCustom / venueTotalCustom, both of which require a
 * stated guest count) and bedLine (only read via
 * bedroomCustom, which requires a stated bedroom count).
 * Each scan is [...sentences].reverse().find(...) — a full
 * array copy plus a regex test per sentence, scanning the
 * whole corpus when nothing matches (the common case for
 * store/SaaS/clinic tenants with no venue/cleaning lines).
 * A plain shipping ask paid all four for nothing. The scans
 * are now gated on guestCount / bedAsk — the exact counts
 * their consumers already require — so conclusions are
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

describe('latency-serviceterms-unasked-scans-0353', () => {
  it('warm shipping ask does not scan corpus for unasked venue/bedroom topics', () => {
    const kb = corpus('Alpha0353');
    const doubled = `${kb}\n${kb}`; // grounding + business shape
    serviceTermsCompletion(
      'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
    const { result, ops } = countScanOps(() => {
      let out = null;
      for (let i = 0; i < 3; i++) {
        out = serviceTermsCompletion(
          'do you offer free shipping?', doubled, 'en', 'Free shipping Australia-wide.');
      }
      return out;
    });
    expect(result).toBeNull();
    // Base: 7,773 match/test ops over 3 calls (4 full-corpus
    // scans/call, no match). Gated: shape-table message
    // tests only.
    expect(ops).toBeLessThan(1000);
  });

  it('asked venue capacity still binds the listed seats', () => {
    const kb = [
      '[Hall] Our hall seats up to 60 guests for functions and events.',
      '[Shipping] Free shipping Australia-wide.',
    ].join('\n\n');
    const out = serviceTermsCompletion(
      '80 guests aa jayenge kya?', kb, 'roman-urdu',
      'ye tafseel mere paas yahan listed nahi hai.');
    expect(out?.replace || out?.append || '').toMatch(/seats up to 60/);
    expect(out?.replace || out?.append || '').toMatch(/80 guests/);
  });

  it('asked venue total still sums hire + per-person catering', () => {
    const kb = [
      '[Hall] Hall hire is A$500 for the evening.',
      '[Catering] Catering is A$20 per person for the set menu.',
    ].join('\n\n');
    const out = serviceTermsCompletion(
      '50 guests ka total kitna hoga?', kb, 'roman-urdu',
      'ye tafseel mere paas yahan listed nahi hai.');
    expect(out?.replace || out?.append || '').toMatch(/1,500/);
  });

  it('asked bedroom mismatch still refuses to apply the listed rate', () => {
    const kb = [
      '[Cleaning] Our 2 bedroom end of lease clean is A$300 fixed.',
      '[Shipping] Free shipping Australia-wide.',
    ].join('\n\n');
    const out = serviceTermsCompletion(
      '3 bedroom end of lease clean kitna hai?', kb, 'roman-urdu',
      'ye tafseel mere paas yahan listed nahi hai.');
    expect(out?.replace || out?.append || '').toMatch(/3 bedroom/);
    expect(out?.replace || out?.append || '').toMatch(/300/);
  });
});
