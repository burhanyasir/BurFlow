import { describe, expect, it } from 'vitest';
import {
  cleaningRemovalistEventsCompletion,
  educationFitnessSalonCompletion,
  realEstateAutoTravelCompletion,
} from '../advanced-sales';

/**
 * Lat0553: realEstateAutoTravel / educationFitnessSalon /
 * cleaningRemovalistEvents completers each built their
 * `priced` list — a regex match over every KB sentence plus
 * a dedupe pass — unconditionally at the top, before any
 * relevance gate. `priced` is only read inside the maths
 * branches (a total/logbook/sibling ask); a plain shipping
 * ask that matches no shape and returns null paid the full
 * corpus scan in all three completers on every message.
 * The list is now built lazily on first maths read, so
 * conclusions are unchanged; pins below cover one maths
 * branch per completer.
 */
function corpus(tag: string, records = 160): string {
  let kb = `[${tag} store] Free shipping Australia-wide.`;
  for (let i = 0; i < records; i++) {
    kb += `\n\n${tag} Service ${i} A$${40 + i} per week.`
      + ` Keeping ${tag} customers comfortable means shade, fresh water,`
      + ' rest breaks and a calm waiting area with clear signage.';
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

const completers = [
  ['realEstate', realEstateAutoTravelCompletion],
  ['education', educationFitnessSalonCompletion],
  ['cleaning', cleaningRemovalistEventsCompletion],
] as const;

describe('latency-priced-maths-unasked-0553', () => {
  it.each(completers)(
    'warm no-match shipping ask does not build priced list (%s)',
    (name, fn) => {
      const kb = corpus(`Alpha0553${name}`);
      const doubled = `${kb}\n${kb}`; // grounding + business shape
      const ask = 'do you offer free shipping?';
      const answer = 'Free shipping Australia-wide.';
      expect(fn(ask, doubled, 'en', answer)).toBeNull();
      const { result, ops } = countScanOps(() => {
        let out = null;
        for (let i = 0; i < 3; i++) out = fn(ask, doubled, 'en', answer);
        return out;
      });
      expect(result).toBeNull();
      // Base: priced map alone is one match per sentence
      // (~640 sentences doubled) per call, >1,900 over 3.
      expect(ops).toBeLessThan(600);
    },
  );

  it('real-estate per-week total still computed from priced list', () => {
    const kb = 'Richmond apartment A$520 per week. Bond is 4 weeks rent.';
    const out = realEstateAutoTravelCompletion(
      '4 haftay ka total kitna hoga?', kb, 'roman-urdu', 'Rent listed hai.');
    expect(out?.replace).toContain('A$2080');
  });

  it('education per-week fees total still computed from priced list', () => {
    const kb = 'Childcare fees A$80 per week. Sibling discount is 10%.';
    const out = educationFitnessSalonCompletion(
      '2 bachon ki fees ka total kitna hoga sibling discount ke sath?',
      kb, 'roman-urdu', 'Fees listed hain.');
    expect(out?.replace).toContain('A$152');
  });

  it('cleaning per-hour total still computed from priced list', () => {
    const kb = 'Regular cleaning A$45 per hour. Bond-back guarantee is offered.';
    const out = cleaningRemovalistEventsCompletion(
      '3 ghantay ki cleaning ka total kitna hoga?',
      kb, 'roman-urdu', 'Rate listed hai.');
    expect(out?.replace).toContain('A$135');
  });
});
