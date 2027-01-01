import { describe, expect, it } from 'vitest';
import { verticalDetailCompletion } from '../advanced-sales';

/**
 * Speed0832 (2027-01-01, Team 3 + Team 15): verticalDetailCompletion
 * built its sentence list and priced-items list (full-corpus
 * kbSentences + sentence-priced regex scan) eagerly at entry,
 * before any branch gate. The joined completion knowledge carries
 * a per-message grounding prefix, so the memo missed per visitor
 * ask and a cue-less shipping/exchange/suitability/hours ask paid
 * both builds to return null — measured 65-82ms/call on a 167k
 * fresh joined KB, 0.41-0.56ms/call after. Every non-null branch
 * sits behind a message/answer cue, so both structures are now
 * lazy singletons built on first use; the same arrays/objects are
 * reused within the call, keeping answers identical by
 * construction. These tests pin the cue-less nulls and every cue
 * branch's surviving behaviour. No wall-clock assertions.
 */
function corpus(): string {
  const parts = [
    '[Dog Cooling Vest] Product: Dog Cooling Vest',
    'Price: AUD 59.95',
    'The Dog Cooling Vest A$59.95 keeps dogs cool in summer heat.',
    'The Dog Cooling Mat A$64.95 gives a cool resting surface.',
    'Cat desexing from A$180 includes anaesthetic and monitoring.',
    'Dog desexing from A$250 includes anaesthetic and monitoring.',
    'Microchip implantation A$45 is available at reception.',
    'Payment plans are available for bills over A$500 with weekly instalments.',
    'Boarding includes feeding twice daily and daily exercise.',
    'Shipping is free within Australia on every order.',
  ];
  for (let i = 0; i < 40; i++) {
    parts.push(
      `Catalogue entry ${i} describes a seasonal pet accessory with ` +
      `durable stitching for everyday use at home and on walks.`);
  }
  return parts.join('\n');
}

const kb = corpus();

describe('speed0832 verticalDetailCompletion lazy builds', () => {
  it('cue-less asks return null (shipping/exchange/suitability/hours)', () => {
    expect(verticalDetailCompletion(
      'Do you ship to Perth and how long does delivery take?',
      kb, 'en', 'Shipping is free within Australia on every order.'))
      .toBeNull();
    expect(verticalDetailCompletion(
      'What is your wrong size exchange policy?',
      kb, 'en', 'Wrong size exchanges are accepted within 30 days.'))
      .toBeNull();
    expect(verticalDetailCompletion(
      'Is the cooling vest good for a large dog in summer heat?',
      kb, 'en', 'Yes, the vest helps large dogs stay cool in summer heat.'))
      .toBeNull();
    expect(verticalDetailCompletion(
      'What time do you open on Saturday morning?',
      kb, 'en', 'We open at 9am on Saturday morning.'))
      .toBeNull();
  });

  it('quantity total cue still totals both named items', () => {
    const out = verticalDetailCompletion(
      'cat desexing aur microchip dono ka total kitna hoga?',
      kb, 'roman-urdu', 'Cat desexing aur microchip dono available hain.');
    expect(out?.replace).toContain('A$180');
    expect(out?.replace).toContain('A$45');
    expect(out?.replace).toContain('total A$225');
  });

  it('payment plan cue still appends the listed plan sentence', () => {
    const out = verticalDetailCompletion(
      'kya payment plan available hai?',
      kb, 'roman-urdu', 'Team se confirm kar dein.');
    expect(out?.append).toContain('Payment plans are available');
    expect(out?.append).toContain('A$500');
  });

  it('negated switch still answers the wanted item price', () => {
    const out = verticalDetailCompletion(
      'dog desexing nahi, cat desexing ki price kitni hai?',
      kb, 'roman-urdu', 'Dog desexing A$250 hai.');
    expect(out?.replace).toContain('Cat desexing');
    expect(out?.replace).toContain('A$180');
    expect(out?.replace).not.toContain('A$250');
  });

  it('canned answer still replaced by the covering KB sentence', () => {
    const out = verticalDetailCompletion(
      'microchip implantation kitne ka hai?',
      kb, 'roman-urdu', 'ye tafseel mere paas yahan listed nahi hai');
    expect(out?.replace).toContain('Microchip implantation A$45');
  });

  it('named price append still fires when the answer dropped it', () => {
    const out = verticalDetailCompletion(
      'microchip implantation kitne ka hai aur timing kya hai?',
      kb, 'roman-urdu', 'Hum subah 9 baje khulte hain.');
    expect(out?.append).toContain('Microchip implantation');
    expect(out?.append).toContain('A$45');
  });

  it('compound half still appends the boarding feeding line', () => {
    const out = verticalDetailCompletion(
      'boarding mein khana included hai?',
      kb, 'roman-urdu', 'Boarding available hai.');
    expect(out?.append).toContain('Boarding includes feeding');
  });

  it('header-word label still resolves to the real item label', () => {
    const out = verticalDetailCompletion(
      'microchip kitne ka hai?',
      kb, 'roman-urdu', 'Fees ki price A$45 hai.');
    expect(out?.replace).toContain('Microchip implantation');
    expect(out?.replace).toContain('A$45');
  });
});
