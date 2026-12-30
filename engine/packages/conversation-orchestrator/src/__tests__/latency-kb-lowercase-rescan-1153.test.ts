import { describe, expect, it } from 'vitest';
import {
  coolingDurationBinding,
  durationRecordForTitle,
  efficacyBinding,
  lifespanBinding,
  namedRecordDetailsBinding,
} from '../advanced-sales';

/**
 * Lat1153 (2026-12-29 11:53 PKT): the corpus splits/sentences/blocks
 * are memoised on exact KB content (memoisedKbDerived), but the
 * whole-corpus lowercase was not — 15 `kb.toLowerCase()` sites in
 * advanced-sales (plus one raw-kb site in tenant-grounding) each
 * re-lowercased the full ~46k tenant corpus per call, and the
 * per-title lineFor closures in cooling/efficacy/lifespan bindings
 * did it once per candidate title. Lowercase is a pure function of
 * the exact KB string, so it belongs in the same memo (strings are
 * immutable, identity copy). Output must stay bit-identical.
 */
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days. ` +
  `Wrong-size exchange is available within 30 days. Faulty or damaged items get a refund or replacement with photo proof. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`,
).join('\n\n');
const KB = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\n` +
  `Details: Wet it, wring it out and it keeps your dog cool for up to 4 hours on a hot day.\n` +
  `Free shipping Australia-wide.\n\n${FILLER}`;

function runAll() {
  return {
    duration: durationRecordForTitle('Dog Cooling Vest', KB),
    details: namedRecordDetailsBinding('what does the dog cooling vest cover?', KB),
    cooling: coolingDurationBinding('how long does the dog cooling vest keep my dog cool?', KB),
    efficacy: efficacyBinding('does the dog cooling vest actually work?', KB),
    lifespan: lifespanBinding('how long does the dog cooling vest last?', KB),
  };
}

describe('lat1153 whole-corpus lowercase is memoised per exact KB', () => {
  it('repeat binding calls do not re-lowercase the corpus, output identical', () => {
    const warm = runAll();
    expect(warm.duration.title).toBe('Dog Cooling Vest');
    expect(warm.duration.line).toContain('cool for up to 4 hours');

    const orig = String.prototype.toLowerCase;
    let corpusLowers = 0;
    String.prototype.toLowerCase = function (this: string) {
      if (this.length >= 1000) corpusLowers += 1;
      return orig.call(this);
    };
    let repeat: ReturnType<typeof runAll>;
    try {
      repeat = runAll();
      runAll();
    } finally {
      String.prototype.toLowerCase = orig;
    }
    expect(repeat!).toEqual(warm);
    expect(corpusLowers).toBe(0);
  });

  it('a different corpus still gets its own lowercase (no cross-tenant hit)', () => {
    const other = KB.replace('Dog Cooling Vest', 'Cat Water Fountain')
      .replace('cool for up to 4 hours', 'runs quietly for up to 9 hours');
    const bound = durationRecordForTitle('Cat Water Fountain', other);
    expect(bound.title).toBe('Cat Water Fountain');
    expect(bound.line).toContain('9 hours');
    // Original corpus answer is unchanged after the other tenant ran.
    expect(durationRecordForTitle('Dog Cooling Vest', KB).line)
      .toContain('cool for up to 4 hours');
  });
});
