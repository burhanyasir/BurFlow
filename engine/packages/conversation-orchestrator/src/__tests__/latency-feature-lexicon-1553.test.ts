import { describe, expect, it } from 'vitest';
import { competitorComparisonReply, featuresReply } from '../advanced-sales';

/**
 * Lat1553: the evidenced-feature lexicon scan was an unmemoised
 * full-corpus rescan. featuresReply ran every FEATURE_LEXICON regex
 * (12 for saas) over the whole ~46k tenant corpus on EVERY call —
 * and conversation-brain can call featuresReply up to 3x in one
 * turn (canon, catalogue-overview, decline chain), with
 * competitorComparisonReply re-running the same saas lexicon scan.
 * The evidenced labels are a pure function of (vertical, exact
 * filtered knowledge), so they memoise on exact content like
 * plan-pricing/kbDerived: a hit requires byte-identical knowledge,
 * never cross-tenant, and a rescanned KB rebuilds.
 */
const filler =
  '\n[Info] Guidance about onboarding checklists training sessions support hours and rollout planning for small teams in many regions.';
function corpus(tag: string, featureLines: string): string {
  return `[Features] ${tag}\n${featureLines}` + filler.repeat(340); // ~46k
}
const kbA = corpus('Alpha1553',
  'Verified answers from your own website knowledge base.\nLead capture is included.\nAnalytics and reporting dashboard.\nEmbeddable chat widget.\nHuman handoff to a team.');
const kbB = corpus('Beta1553',
  'Multi-tenant workspaces.\nIntegrations and API access.\nFree plan to start at $0 free.');

/** Count regex .test() calls against a corpus-sized receiver (the
 * lexicon scan shape; internal split/matchAll execs are excluded). */
function countCorpusRegex<T>(fn: () => T): { result: T; scans: number } {
  const origTest = RegExp.prototype.test;
  let scans = 0;
  RegExp.prototype.test = function (s: string) {
    if (typeof s === 'string' && s.length > 10_000) scans += 1;
    return origTest.call(this, s);
  };
  try {
    return { result: fn(), scans };
  } finally {
    RegExp.prototype.test = origTest;
  }
}

describe('lat1553 evidenced-feature lexicon corpus rescan', () => {
  it('repeat featuresReply calls do not rescan the lexicon over the corpus', () => {
    expect(kbA.length).toBeGreaterThan(40_000);
    const { result, scans } = countCorpusRegex(() => {
      let reply = featuresReply('show features', { vertical: 'saas' }, kbA);
      for (let i = 0; i < 4; i++) {
        reply = featuresReply('show features', { vertical: 'saas' }, kbA);
      }
      return reply;
    });
    // One cold lexicon pass is 12 saas regexes; repeats must add ~0.
    // (extractedOfferingLines/plan paths may add a bounded few on the
    // cold call only, so allow one cold pass worth, not five.)
    expect(scans).toBeLessThanOrEqual(24);
    expect(result).toContain('Lead capture');
    expect(result).toContain('Analytics and reporting');
  });

  it('competitor reply reuses the same evidenced scan, no cross-tenant bleed', () => {
    const a = featuresReply('show features', { vertical: 'saas' }, kbA);
    const { result: comp, scans } = countCorpusRegex(() =>
      competitorComparisonReply('how are you better than competitors?',
        { vertical: 'saas' }, kbA));
    expect(scans).toBeLessThanOrEqual(4);
    expect(comp).toContain('Lead capture');
    const b = featuresReply('show features', { vertical: 'saas' }, kbB);
    expect(b).toContain('Multi-tenant workspaces');
    expect(b).not.toContain('Lead capture');
    expect(a).not.toContain('Multi-tenant workspaces');
  });

  it('small KB still answers directly (no cache requirement)', () => {
    const small = '[Features] Lead capture and analytics and reporting.';
    const reply = featuresReply('show features', { vertical: 'saas' }, small);
    expect(reply).toContain('Lead capture');
  });
});
