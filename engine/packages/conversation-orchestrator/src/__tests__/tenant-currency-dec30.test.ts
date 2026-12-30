import { describe, expect, it } from 'vitest';
import {
  childcarePetTradesCompletion,
  brain156ResidualCompletion,
} from '../advanced-sales';

// Slice A (dec30): tenant currency. The 131 hardcoded `A$${...}`
// answer templates in advanced-sales rendered every tenant's maths
// in Australian dollars: a USD tenant's "$40 per day" answered
// "A$40 ... = A$120", and a EUR/GBP tenant's "€40/£40 per day"
// never even extracted. Resolution order: explicit tenant currency
// (tenants.currency) > dominant currency detected in THIS tenant's
// knowledge > bare '$' (faithful to a bare-$ listed price, never an
// invented A$).

const childcareKb = (price: string) =>
  `Kids Club ${price} per day. CCS subsidy approved. Waitlist is two weeks.`;
const childcareAsk = 'How much for 3 days per week in total?';
const baseAnswer = 'Kids Club is our childcare programme for ages two to five.';

function childcare(price: string, tenantCurrency?: string | null) {
  const out = childcarePetTradesCompletion(
    childcareAsk, childcareKb(price), 'en', baseAnswer, tenantCurrency);
  return `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
}

describe('tenant currency dec30 — answer templates', () => {
  it('AUD tenant: A$ maths unchanged (WagBreeze shape)', () => {
    const text = childcare('A$40', 'AUD');
    expect(text).toContain('A$40');
    expect(text).toContain('A$120');
  });

  it('AUD detected from KB when tenant currency unset', () => {
    const text = childcare('A$40');
    expect(text).toContain('A$120');
  });

  it('EUR tenant: € maths, no A$ leak', () => {
    const text = childcare('€40', 'EUR');
    expect(text).toContain('€40');
    expect(text).toContain('€120');
    expect(text).not.toContain('A$');
  });

  it('EUR detected from KB when tenant currency unset', () => {
    const text = childcare('€40');
    expect(text).toContain('€120');
    expect(text).not.toContain('A$');
  });

  it('GBP tenant: £ maths, no A$ leak', () => {
    const text = childcare('£40', 'GBP');
    expect(text).toContain('£120');
    expect(text).not.toContain('A$');
  });

  it('USD tenant: bare-$ listed price stays $, never A$', () => {
    const text = childcare('$40', 'USD');
    expect(text).toContain('US$120');
    expect(text).not.toContain('A$');
  });

  it('explicit tenant currency wins over KB detection (bare prices)', () => {
    // Owner set EUR; catalogue lists bare numbers with a stray AUD
    // mention. The explicit field denominates the maths.
    const kb = 'Kids Club $40 per day. Prices compared with AUD listings elsewhere.';
    const out = childcarePetTradesCompletion(childcareAsk, kb, 'en', baseAnswer, 'EUR');
    const text = `${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('€120');
    expect(text).not.toContain('A$');
  });

  it('no cross-currency leak between tenants (sequential, cached detection)', () => {
    const eur = childcare('€40');
    const aud = childcare('A$40');
    const gbp = childcare('£40');
    const eurAgain = childcare('€40');
    expect(eur).toContain('€120');
    expect(aud).toContain('A$120');
    expect(gbp).toContain('£120');
    expect(eurAgain).toContain('€120');
    expect(aud).not.toContain('€');
    expect(eur).not.toContain('A$');
  });

  it('invalid tenant currency falls back to KB detection, never crashes', () => {
    const text = childcare('€40', 'not-a-currency!!');
    expect(text).toContain('€120');
  });

  it('brain156 listed-price sentence uses tenant currency (EUR product)', () => {
    const kb = 'Product: Trail Jacket\nPrice: EUR 80.00\nWaterproof shell jacket.';
    const out = brain156ResidualCompletion(
      'Trail Jacket ki price kya hai aur kya aap data collect karte hain?',
      kb, 'en', 'The Trail Jacket is waterproof.', 'EUR');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('€80.00');
    expect(text).not.toContain('A$');
  });

  it('brain156 AUD product still renders A$', () => {
    const kb = 'Product: Trail Jacket\nPrice: AUD 80.00\nWaterproof shell jacket.';
    const out = brain156ResidualCompletion(
      'Trail Jacket ki price kya hai aur kya aap data collect karte hain?',
      kb, 'en', 'The Trail Jacket is waterproof.', 'AUD');
    const text = `${out?.prepend || ''} ${out?.append || ''} ${out?.replace || ''}`;
    expect(text).toContain('A$80.00');
  });
});
