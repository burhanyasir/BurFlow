import { describe, expect, it } from 'vitest';
import { featuresReply } from '../advanced-sales';

/**
 * Lat1953: featuresReply non-saas labelled-record scan memo
 * (hunt-1853-lat next candidate). evidencedFeatureLabels and
 * extractedOfferingLines already share memoisedKbDerived, but the
 * Brain184/188 labelled-record scan (Service/Dish/Course/
 * Treatment/Item matchAll over the whole filtered corpus + span
 * slicing per record) re-ran on EVERY featuresReply call for
 * non-saas verticals — up to 3x per turn in conversation-brain
 * (canon, catalogue-overview, decline chain). The scan is a pure
 * function of the exact filtered knowledge (vertical only gates
 * it), so it belongs in the same memo: byte-identical KB hit,
 * copy-on-return, small KBs build direct. Answers must not
 * change: priced-merge, zero-price-free and duplicate-title
 * semantics are pinned below.
 */
function corpus(tag: string, records = 160): string {
  const filler =
    `\n[${tag} guide] Keeping ${tag} customers comfortable means shade, `
    + 'fresh water, rest breaks and watching for signs of overheating '
    + 'on warm days, with a calm waiting area and clear signage.';
  let kb = `[${tag} services]`;
  for (let i = 0; i < records; i++) {
    kb += `\nService: ${tag} Treatment ${i}\nPrice: USD ${100 + i}.00`
      + `\nDetails: ${tag} treatment number ${i} delivered by the team.`
      + filler;
  }
  return kb; // ~60k corpus, records spread through the whole KB
}

function countMatchAll<T>(fn: () => T): { result: T; calls: number } {
  const orig = String.prototype.matchAll;
  let calls = 0;
  String.prototype.matchAll = function (
    this: string,
    ...args: Parameters<typeof orig>
  ) {
    calls += 1;
    return orig.apply(this, args as never);
  } as typeof orig;
  try {
    return { result: fn(), calls };
  } finally {
    String.prototype.matchAll = orig;
  }
}

const ASK = 'what services do you offer?';
const CAP = { vertical: 'services' };

describe('latency-features-labelled-scan-1953', () => {
  it('repeat features calls on a large KB do not re-scan labelled records', () => {
    const kb = corpus('Alpha1953');
    const first = featuresReply(ASK, CAP, kb);
    expect(first).toContain('Alpha1953 Treatment 0 — USD 100.00');
    const { result, calls } = countMatchAll(() => {
      let out: string | null = null;
      for (let i = 0; i < 5; i++) out = featuresReply(ASK, CAP, kb);
      return out;
    });
    expect(result).toBe(first);
    expect(calls).toBe(0);
  });

  it('interleaved tenants keep their own lists, no re-scan either side', () => {
    const kbA = corpus('Bravo1953');
    const kbB = corpus('Charlie1953');
    const a1 = featuresReply(ASK, CAP, kbA);
    const b1 = featuresReply(ASK, CAP, kbB);
    expect(a1).toContain('Bravo1953 Treatment 0');
    expect(a1).not.toContain('Charlie1953');
    expect(b1).toContain('Charlie1953 Treatment 0');
    expect(b1).not.toContain('Bravo1953');
    const { calls } = countMatchAll(() => {
      expect(featuresReply(ASK, CAP, kbA)).toBe(a1);
      expect(featuresReply(ASK, CAP, kbB)).toBe(b1);
      expect(featuresReply(ASK, CAP, kbA)).toBe(a1);
    });
    expect(calls).toBe(0);
  });

  it('a rescanned KB (changed price) rebuilds instead of serving stale', () => {
    const kb = corpus('Delta1953');
    const before = featuresReply(ASK, CAP, kb);
    expect(before).toContain('Delta1953 Treatment 0 — USD 100.00');
    const rescanned = kb.replace('Price: USD 100.00', 'Price: USD 175.00');
    const after = featuresReply(ASK, CAP, rescanned);
    expect(after).toContain('Delta1953 Treatment 0 — USD 175.00');
    expect(after).not.toContain('USD 100.00');
  });

  it('priced-merge, zero-price-free and duplicate semantics unchanged', () => {
    const filler = '\n[Echo1953 guide] '.padEnd(1400, 'x');
    const kb = '[Echo1953 services]'
      + '\nService: Echo1953 Consult\nDetails: first copy, no price listed.'
      + filler
      + '\nService: Echo1953 Consult\nPrice: USD 150.00'
      + '\nService: Echo1953 Discovery Call\nPrice: USD 0.00'
      + '\nDetails: this introductory call is free.'
      + '\nService: Echo1953 Trial Session\nPrice: USD 0.00'
      + '\nDetails: introductory session with the team.'
      + filler;
    const out = featuresReply(ASK, CAP, kb) || '';
    // Duplicate title lists once, upgraded to the priced form.
    expect(out.match(/Echo1953 Consult/g)).toHaveLength(1);
    expect(out).toContain('Echo1953 Consult — USD 150.00');
    expect(out).toContain('Echo1953 Discovery Call — free');
    expect(out).toContain('Echo1953 Trial Session');
    expect(out).not.toContain('USD 0.00');
    // Repeat is byte-identical.
    expect(featuresReply(ASK, CAP, kb)).toBe(out);
  });

  it('small KB still answers direct (below memo threshold)', () => {
    const kb = 'Service: Foxtrot1953 Cleaning\nPrice: USD 80.00'
      + '\nService: Foxtrot1953 Polish\nPrice: USD 45.00';
    const out = featuresReply(ASK, CAP, kb) || '';
    expect(out).toContain('Foxtrot1953 Cleaning — USD 80.00');
    expect(out).toContain('Foxtrot1953 Polish — USD 45.00');
    expect(featuresReply(ASK, CAP, kb)).toBe(out);
  });

  it('saas vertical never lists labelled records (unchanged gate)', () => {
    const kb = corpus('Golf1953');
    const out = featuresReply('what features do you offer?',
      { vertical: 'saas', trialDemo: true }, kb) || '';
    expect(out).not.toContain('Golf1953 Treatment 0 — USD');
  });
});
