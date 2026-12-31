import { describe, expect, it } from 'vitest';
import {
  guardEmergencyFinalAnswer, kbEmergencyGuidance, parseEmergencyPolicy,
} from '../emergency-intercept';

/**
 * Lat0632 (2026-12-31 freeze hunt, next blocker after lat0453):
 * parseEmergencyPolicy re-ran the full corpus
 * replace+split+filter+score on every call, at least twice per
 * turn (guidance reply + final-answer guard), guidance or not.
 * Standalone on a 36k corpus: 1.1-2.3ms/call; on the ~144k
 * joined shape the brain passes: 3.9-5.3ms/call; ~3.2% of
 * sampled CPU on a quantity ask. The parse is a pure function
 * of the exact KB text, so it is memoised on exact content in
 * a bounded LRU with copy-on-return — same records, no
 * cross-tenant leak (a hit needs byte-identical knowledge).
 * These tests pin record semantics, cache-poison resistance,
 * tenant isolation, and the guard/guidance neighbours.
 */
const filler =
  '\n[Guide] Keeping pets comfortable in hot summers means shade, '
  + 'fresh water, rest breaks and watching for signs of overheating '
  + 'such as heavy panting and lethargy on warm days.';

function corpus(extra: string): string {
  let kb = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\n${extra}`;
  while (kb.length < 36000) kb += filler;
  return kb.slice(0, 36000);
}

const petKb = corpus(
  'Emergency: call your vet immediately if your dog is collapsed or '
  + 'struggling to breathe, urgent same-day appointments held every morning.',
);
const humanKb = corpus(
  'In an emergency call 999 or go to A&E immediately, urgent care '
  + 'appointments are held every morning for registered patients.',
);
const quietKb = corpus('Shipping is free within Australia on every order.');

describe('lat0632 emergency policy memo', () => {
  it('parses the same record on repeat calls', () => {
    const first = parseEmergencyPolicy(petKb);
    expect(first.guidance.length).toBeGreaterThan(0);
    expect(first.guidance[0].audience).toBe('pet');
    expect(first.hasSameDay).toBe(true);
    expect(parseEmergencyPolicy(petKb)).toEqual(first);
  });

  it('caller mutation cannot poison the cached record', () => {
    const first = parseEmergencyPolicy(petKb);
    first.guidance.length = 0;
    first.hasSameDay = false;
    const second = parseEmergencyPolicy(petKb);
    expect(second.guidance.length).toBeGreaterThan(0);
    expect(second.hasSameDay).toBe(true);
    second.guidance[0].text = 'tampered';
    expect(parseEmergencyPolicy(petKb).guidance[0].text)
      .not.toBe('tampered');
  });

  it('a different corpus never inherits the neighbour record', () => {
    const human = parseEmergencyPolicy(humanKb);
    expect(human.guidance.length).toBeGreaterThan(0);
    expect(human.guidance[0].audience).toBe('human');
    expect(human.hasEmergencyServices).toBe(true);
    // Quiet corpus after both: no guidance leaks in.
    expect(parseEmergencyPolicy(quietKb))
      .toEqual({ guidance: [], hasSameDay: false, hasEmergencyServices: false });
    // And the pet record is still its own afterwards.
    expect(parseEmergencyPolicy(petKb).guidance[0].audience).toBe('pet');
  });

  it('small and empty KBs keep exact semantics', () => {
    expect(parseEmergencyPolicy(''))
      .toEqual({ guidance: [], hasSameDay: false, hasEmergencyServices: false });
    const small = parseEmergencyPolicy(
      'Emergency: call your vet immediately if your dog is collapsed today.',
    );
    expect(small.guidance.length).toBeGreaterThan(0);
    expect(parseEmergencyPolicy(
      'Emergency: call your vet immediately if your dog is collapsed today.',
    )).toEqual(small);
  });

  it('guidance quote and final guard neighbours unchanged', () => {
    const quote = kbEmergencyGuidance(petKb, ['collapsed'], 'pet');
    expect(quote).toContain('call your vet immediately');
    expect(kbEmergencyGuidance(quietKb, [], 'pet')).toBeNull();
    const guarded = guardEmergencyFinalAnswer(
      'my dog is bleeding heavily',
      'We have a same-day emergency slot available, bring him in.',
      quietKb,
      { companyName: 'WagBreeze Australia', businessType: 'pet' },
    );
    expect(guarded.violation).not.toBeNull();
    expect(guarded.text).not.toContain('slot available');
    const clean = guardEmergencyFinalAnswer(
      'how much is the vest?',
      'The cooling vest is A$59.95.',
      petKb,
      { companyName: 'WagBreeze Australia', businessType: 'pet' },
    );
    expect(clean).toEqual({ text: 'The cooling vest is A$59.95.', violation: null });
  });
});
