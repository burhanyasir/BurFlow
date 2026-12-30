import { describe, it, expect } from 'vitest';
import { dynamicChips } from '../advanced-sales';

const ARABIC = /[\u0600-\u06FF]/;

describe('comp-b localized follow-up chips', () => {
  it('Arabic visitor on a clinic gets Arabic chips, no shipping leak', () => {
    const chips = dynamicChips({
      message: 'كم سعر الكشف؟',
      history: [],
      language: 'arabic',
      capability: { vertical: 'clinic', booking: true },
    });
    expect(chips.length).toBeGreaterThanOrEqual(3);
    for (const chip of chips) expect(chip.label).toMatch(ARABIC);
    expect(chips.map((c) => c.payload).join(' ')).not.toMatch(/shipping/i);
  });

  it('Arabic visitor on a restaurant gets Arabic reservation chips', () => {
    const chips = dynamicChips({
      message: 'ما هي ساعات العمل؟',
      history: [],
      language: 'arabic',
      capability: { vertical: 'restaurant', booking: true, menu: true },
    });
    expect(chips.length).toBeGreaterThanOrEqual(3);
    for (const chip of chips) expect(chip.label).toMatch(ARABIC);
  });

  it('Roman Urdu visitor on ecommerce keeps Roman Urdu chips', () => {
    const chips = dynamicChips({
      message: 'price kitni hai',
      history: [],
      language: 'roman-urdu',
      capability: { vertical: 'ecommerce', ordering: true, shipping: true, returns: true },
    });
    expect(chips.length).toBeGreaterThanOrEqual(3);
    for (const chip of chips) expect(chip.label).not.toMatch(ARABIC);
  });

  it('English SaaS chips unchanged', () => {
    const chips = dynamicChips({
      message: 'What does it do?',
      history: [],
      language: 'en',
      capability: { vertical: 'saas', trialDemo: true },
    });
    expect(chips.length).toBeGreaterThanOrEqual(3);
    for (const chip of chips) expect(chip.label).not.toMatch(ARABIC);
  });
});
