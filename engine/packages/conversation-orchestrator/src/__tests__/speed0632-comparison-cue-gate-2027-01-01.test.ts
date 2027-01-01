import { describe, expect, it } from 'vitest';
import { comparisonCompletion } from '../advanced-sales';

/**
 * Speed0632 (2027-01-01 freeze hunt, Team 3 + Team 15): the
 * comparison completer built its priced-items list (plan/block/
 * sentence regex scans over the whole joined corpus) on every
 * turn before any branch gate. The joined completion knowledge
 * carries a per-message grounding prefix, so the memo missed
 * per visitor ask and a plain shipping/exchange/payment ask
 * paid the full scan to return null — measured 106-157ms/call
 * on a 144k corpus with a fresh joined variant per call,
 * CPU-blocking the shared event loop under concurrent chat
 * (live hunt-0553: recent max lag 14613ms under chat load).
 * Every non-null path needs a message cue (pack-vs-single,
 * demo-vs-free, canned single-item price rescue, generic
 * comparison cue), so cue-less asks now return the same null
 * before the items build. These tests pin the cue-less nulls
 * and every cue branch's surviving behaviour. No wall-clock
 * assertions.
 */
function corpus(extra = ''): string {
  return [
    '[Dog Cooling Vest] Product: Dog Cooling Vest',
    'Price: AUD 59.95',
    'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
    'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
    '[Dog Cooling Mat] Product: Dog Cooling Mat',
    'Price: AUD 64.95',
    'Free plan $0/month (100 conversations/month)',
    'Pro plan $49/month (10,000 conversations/month)',
    extra,
  ].join('\n');
}

const kb = corpus('Shipping is free within Australia on every order.');
const answer = 'Shipping is free within Australia on every order.';

describe('speed0632 comparison cue gate', () => {
  it('cue-less asks return null (shipping/exchange/payment)', () => {
    expect(comparisonCompletion(
      'Do you ship to Perth and how long does delivery take?',
      kb, 'en', answer)).toBeNull();
    expect(comparisonCompletion(
      'What is your wrong size exchange policy?',
      kb, 'en', answer)).toBeNull();
    expect(comparisonCompletion(
      'What payment methods do you accept?',
      kb, 'en', answer)).toBeNull();
    expect(comparisonCompletion(
      'Is the cooling vest good for a large dog in summer heat?',
      kb, 'en', answer)).toBeNull();
  });

  it('pack-vs-single cue still completes with the saving', () => {
    const out = comparisonCompletion(
      '2-pack behtar hai ya 2 single?', kb, 'roman-urdu', answer);
    expect(out?.replace).toContain('99.95');
    expect(out?.replace).toContain('119.90');
  });

  it('generic comparison cue still compares both named items', () => {
    const out = comparisonCompletion(
      'cooling vest aur cooling mat mein konsa sasta hai?',
      kb, 'roman-urdu', answer);
    expect(out).not.toBeNull();
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('59.95');
    expect(text).toContain('64.95');
  });

  it('demo-vs-free cue still recommends starting free', () => {
    const out = comparisonCompletion(
      'demo loon ya direct free plan se shuru karna behtar hai?',
      kb, 'roman-urdu', answer);
    expect(out?.replace).toContain('Free plan');
  });

  it('canned single-item price rescue still fires on a price ask', () => {
    const cannedAnswer =
      "I don't have that in the details listed here.";
    const out = comparisonCompletion(
      'cooling mat kitne ka hai?', kb, 'roman-urdu', cannedAnswer);
    expect(out?.replace).toContain('64.95');
  });

  it('which-size ask stays null (size flow owns it)', () => {
    expect(comparisonCompletion(
      'vest ka konsa size behtar hai?', kb, 'roman-urdu', answer))
      .toBeNull();
  });
});
