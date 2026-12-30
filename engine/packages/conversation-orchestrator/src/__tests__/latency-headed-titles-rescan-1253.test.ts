import { describe, expect, it } from 'vitest';
import {
  coolingDurationBinding,
  efficacyBinding,
  lifespanBinding,
  namedDurationBinding,
  namedRecordDetailsBinding,
} from '../advanced-sales';

/**
 * Lat1253 (2026-12-29 12:53 PKT): corpus splits/sentences/blocks and
 * the whole-corpus lowercase are memoised on exact KB content
 * (memoisedKbDerived, lat1153), but the headed-block title list was
 * not — namedDurationBinding, namedRecordDetailsBinding,
 * coolingDurationBinding, efficacyBinding and lifespanBinding each
 * re-ran `[...kb.matchAll(/^\[([^\]]{2,80})\]/gm)]` over the full
 * ~46k tenant corpus on every call, and compound turns invoke
 * several of these bindings back to back (lifespan+named-duration,
 * cooling+named-duration+lifespan+details). The title list is a pure
 * function of the exact KB string, so it belongs in the same memo
 * (copy-on-return, like the splits). Output must stay bit-identical.
 */
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days. ` +
  `Wrong-size exchange is available within 30 days. Faulty or damaged items get a refund or replacement with photo proof. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`,
).join('\n\n');
const KB = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\n` +
  `Details: Wet it, wring it out and it keeps your dog cool for up to 4 hours on a hot day. ` +
  `The vest is made to last for years of regular use.\n` +
  `Free shipping Australia-wide.\n\n${FILLER}`;

function runAll() {
  return {
    named: namedDurationBinding('how long does the dog cooling vest keep my dog cool?', KB),
    details: namedRecordDetailsBinding('what does the dog cooling vest cover?', KB),
    cooling: coolingDurationBinding('how long does the dog cooling vest keep my dog cool?', KB),
    efficacy: efficacyBinding('does the dog cooling vest actually work?', KB),
    lifespan: lifespanBinding('how long does the dog cooling vest last?', KB),
  };
}

describe('lat1253 headed-block titles are memoised per exact KB', () => {
  it('repeat binding calls do not re-scan the corpus for headings, output identical', () => {
    const warm = runAll();
    expect(warm.named?.title).toBe('Dog Cooling Vest');
    expect(warm.cooling?.title).toBe('Dog Cooling Vest');

    const orig = String.prototype.matchAll;
    let corpusScans = 0;
    String.prototype.matchAll = function (this: string, re: RegExp) {
      if (this.length >= 1000 && re.source.includes('\\[')) corpusScans += 1;
      return orig.call(this, re);
    } as typeof String.prototype.matchAll;
    let repeat: ReturnType<typeof runAll>;
    try {
      repeat = runAll();
      runAll();
    } finally {
      String.prototype.matchAll = orig;
    }
    expect(repeat!).toEqual(warm);
    expect(corpusScans).toBe(0);
  });

  it('a different corpus still gets its own headings (no cross-tenant hit)', () => {
    const other = KB.replaceAll('Dog Cooling Vest', 'Cat Water Fountain')
      .replace('cool for up to 4 hours', 'runs quietly for up to 9 hours');
    const bound = namedDurationBinding('how long does the cat water fountain run?', other);
    expect(bound?.title).toBe('Cat Water Fountain');
    expect(bound?.line).toContain('9 hours');
    // Original corpus answer is unchanged after the other tenant ran.
    expect(namedDurationBinding('how long does the dog cooling vest keep my dog cool?', KB)?.line)
      .toContain('cool for up to 4 hours');
  });
});
