import { describe, expect, it } from 'vitest';
import { catalogueListReply, featuresReply } from '../advanced-sales';

/**
 * Lat1653: typedCatalogueItems and extractedOfferingLines are pure
 * functions of the exact knowledge (offering lines also of vertical)
 * but rescanned the whole ~46k corpus on every call.
 * catalogueListReply runs up to 2x/turn in conversation-brain
 * (canon + main); featuresReply up to 3x/turn plus
 * competitorComparisonReply, each re-walking every corpus line
 * through the offering-line regex chain when fewer than 6 offering
 * lines are found early. Both now share memoisedKbDerived like
 * evidencedFeatureLabels (lat1553): a hit requires byte-identical
 * knowledge, never cross-tenant, a rescanned KB rebuilds,
 * copy-on-return keeps caller semantics identical.
 */
const fillerLine =
  '[Info] Onboarding checklist training session support hours rollout planning regions guidance notes.';
const filler = `\n${fillerLine}`.repeat(460); // ~46k, no topic/offering words

const saasKbA = '[Features]\nLead capture dashboard included for teams.'
  + filler;
const saasKbB = '[Features]\nAnalytics reporting widget included for clinics.'
  + filler.replaceAll('Onboarding', 'Orientation');
const menuKbA = '[Menu]\nDish: Alpha Biryani\nPrice: EUR 12.50\n'
  + 'Dish: Alpha Platter\nPrice: EUR 20.00' + filler;
const menuKbB = '[Menu]\nDish: Beta Salad\nPrice: EUR 9.00\n'
  + 'Dish: Beta Soup\nPrice: EUR 7.50'
  + filler.replaceAll('Onboarding', 'Orientation');

function countRegexTests<T>(fn: () => T): { result: T; tests: number } {
  const orig = RegExp.prototype.test;
  let tests = 0;
  RegExp.prototype.test = function (s: string) {
    tests += 1;
    return orig.call(this, s);
  };
  try {
    return { result: fn(), tests };
  } finally {
    RegExp.prototype.test = orig;
  }
}

function countCorpusMatchAll<T>(fn: () => T): { result: T; scans: number } {
  const orig = String.prototype.matchAll;
  let scans = 0;
  String.prototype.matchAll = function (re: RegExp) {
    if (this.length > 10_000) scans += 1;
    return orig.call(this, re);
  } as typeof String.prototype.matchAll;
  try {
    return { result: fn(), scans };
  } finally {
    String.prototype.matchAll = orig;
  }
}

describe('lat1653 catalogue/offering corpus rescans', () => {
  it('repeat featuresReply calls do not re-walk offering lines', () => {
    expect(saasKbA.length).toBeGreaterThan(40_000);
    const warm = featuresReply('show features', { vertical: 'saas' }, saasKbA);
    expect(warm).toContain('Lead capture');
    const { result, tests } = countRegexTests(() => {
      let reply = warm;
      for (let i = 0; i < 5; i++) {
        reply = featuresReply('show features', { vertical: 'saas' }, saasKbA);
      }
      return reply;
    });
    // Ask-shape regexes only (~tens/call); a line re-walk is
    // ~460 lines x several tests x 5 calls = thousands.
    expect(tests).toBeLessThanOrEqual(400);
    expect(result).toBe(warm);
  });

  it('repeat catalogueListReply calls do not rescan typed records', () => {
    expect(menuKbA.length).toBeGreaterThan(40_000);
    const warm = catalogueListReply('what is on the menu?',
      { vertical: 'restaurant' }, menuKbA);
    expect(warm).toContain('Alpha Biryani — EUR 12.50');
    const { result, scans } = countCorpusMatchAll(() => {
      let reply = warm;
      for (let i = 0; i < 5; i++) {
        reply = catalogueListReply('what is on the menu?',
          { vertical: 'restaurant' }, menuKbA);
      }
      return reply;
    });
    expect(scans).toBe(0);
    expect(result).toBe(warm);
  });

  it('no cross-tenant bleed; small KBs still answer directly', () => {
    const bFeat = featuresReply('show features', { vertical: 'saas' }, saasKbB);
    expect(bFeat).toContain('Analytics reporting');
    expect(bFeat).not.toContain('Lead capture dashboard');
    const bMenu = catalogueListReply('what is on the menu?',
      { vertical: 'restaurant' }, menuKbB);
    expect(bMenu).toContain('Beta Salad — EUR 9.00');
    expect(bMenu).not.toContain('Alpha Biryani');
    const small = catalogueListReply('what is on the menu?',
      { vertical: 'restaurant' },
      '[Menu]\nDish: Solo Soup\nPrice: EUR 5.00');
    expect(small).toContain('Solo Soup — EUR 5.00');
  });
});
