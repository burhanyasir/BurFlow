import { describe, it, expect } from 'vitest';
import { extractCitations } from '../advanced-sales';

/**
 * Comp slice D: CustomGPT-style source per answer. A knowledge-base
 * section with no URL (owner-typed FAQ / uploaded doc) still cites
 * by label + snippet; page sources keep their link; unrelated
 * sections never cite.
 */
describe('comp-d citations — source shown per answer', () => {
  const KB_NO_URL = [
    '## Returns and exchanges',
    'Wrong-size exchanges are free within 30 days of delivery.',
    'Faulty items are refunded in full with photo proof.',
    '',
    '## Opening hours',
    'We are open Monday to Friday, 9am to 5pm.',
  ].join('\n');

  it('cites a no-URL knowledge section by label + snippet', () => {
    const cites = extractCitations(KB_NO_URL, [], 'What is your returns policy?');
    expect(cites.length).toBeGreaterThanOrEqual(1);
    expect(cites[0].label).toMatch(/Returns and exchanges/i);
    expect(cites[0].sourceType).toBe('knowledge');
    expect(cites[0].url).toBeUndefined();
    expect(cites[0].snippet).toMatch(/exchange|refund/i);
  });

  it('does not cite an unrelated section', () => {
    const cites = extractCitations(KB_NO_URL, [], 'Do you offer gift wrapping?');
    expect(cites.some((c) => /opening hours/i.test(c.label))).toBe(false);
  });

  it('page URL source still wins and carries sourceType page', () => {
    const kb = [
      '## Shipping',
      'Shipping is free over $50. Details: https://example-store.test/pages/shipping-policy',
    ].join('\n');
    const cites = extractCitations(kb, [], 'How much is shipping?');
    expect(cites.some((c) => c.url === 'https://example-store.test/pages/shipping-policy'
      && c.sourceType === 'page')).toBe(true);
  });

  it('generic business: dentist fees section cites without a URL', () => {
    const kb = [
      '## Fees and pricing',
      'A check-up and clean costs $120. Whitening starts at $399.',
      '',
      '## Location',
      'We are at 12 Example Street.',
    ].join('\n');
    const cites = extractCitations(kb, [], 'How much does a check-up cost?');
    expect(cites[0]?.label).toMatch(/Fees and pricing/i);
    expect(cites[0]?.snippet).toMatch(/\$120/);
  });
});
