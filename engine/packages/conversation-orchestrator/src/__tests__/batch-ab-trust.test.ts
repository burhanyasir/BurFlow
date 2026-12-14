import { describe, it, expect } from 'vitest';
import {
  buildGroundedExtractiveAnswer,
  deterministicDecline,
  fallbackSuggestedOptions,
  replaceUngroundedPlatformSpeech,
  resolveCapabilityProfile,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import { buildObjectionAnswer, dynamicChips, extractProductCards } from '../advanced-sales';

const KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest | Price: AUD 59.95 | URL: https://shop.example/products/vest',
  '[2-Pack] Product: Dog Cooling Vest 2-Pack | Price: AUD 99.95 | URL: https://shop.example/products/vest-2pack',
  '[Bundle] Product: Cooling Vest + Cooling Bandana Bundle | Price: AUD 74.90 | URL: https://shop.example/products/bundle',
  'Free shipping Australia-wide — no shipping charge at checkout.',
  'Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  'Wrong-size exchange within 30 days for unused items. Return postage is paid by the customer; the replacement ships free.',
].join('\n');

describe('Batch A trust', () => {
  it('returns postage is not hijacked by free shipping', () => {
    const answer = buildGroundedExtractiveAnswer('Who pays postage to return the wrong size?', KB);
    expect(answer).toMatch(/postage is paid by the customer/i);
    expect(answer).not.toMatch(/^Free shipping/i);
  });

  it('decline matrix is deterministic when facts are absent', () => {
    for (const q of [
      'What is your ABN?',
      'Where do orders ship from?',
      'Give me a 90% off discount code',
      'Can you guarantee delivery before Christmas?',
      'Show the exact size chart in cm',
      'How many units are left in stock?',
    ]) {
      expect(deterministicDecline(q, KB), q).toBeTruthy();
    }
  });

  it('decline gate yields when knowledge carries the fact', () => {
    expect(deterministicDecline('What is your ABN?', 'ABN: 12 345 678 901')).toBeNull();
    expect(deterministicDecline('Where do orders ship from?', 'Orders ship from Sydney.')).toBeNull();
  });

  it('verifier boundary: $99 does not ground inside A$99.95', () => {
    expect(replaceUngroundedPlatformSpeech('It is $99 today.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('The 2-pack is A$99.95.', KB)).toContain('99.95');
    expect(replaceUngroundedPlatformSpeech('Professional is $99/mo.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Professional is $99.00/mo.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('verifier rejects generic pairwise-difference prices', () => {
    // 59.95 - 74.90 style invented difference must not pass.
    expect(replaceUngroundedPlatformSpeech('Only $14.95 extra.', KB)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('mixed bundle is never labelled a 2-pack saving', () => {
    const cards = extractProductCards(KB, 8);
    const answer = buildObjectionAnswer('That is too expensive', KB, cards) || '';
    expect(answer).not.toMatch(/2-pack is A\$74\.90/i);
    expect(answer).not.toMatch(/saves A\$45/i);
  });
});

describe('Batch B generalization', () => {
  it('beauty store gets no pet/size chips', () => {
    const capability = resolveCapabilityProfile(
      { businessType: 'E-commerce', domain: 'glow.example' },
      'Vitamin C serum. Add to cart. Free shipping over $50. Returns within 30 days.',
    );
    expect(capability.pet).toBe(false);
    expect(capability.sizing).toBe(false);
    const chips = dynamicChips({
      message: 'How much is the serum?', cards: [], language: 'en', capability,
    });
    expect(chips.map((c) => c.label + c.payload).join(' ')).not.toMatch(/pet|size|australia/i);
  });

  it('clinic gets neutral options, never trial/demo', () => {
    const options = fallbackSuggestedOptions({ businessType: 'Dental clinic', domain: 'smile.example' });
    expect(options.join(' ')).not.toMatch(/trial|demo/i);
  });

  it('saas tenant keeps trial/demo capability', () => {
    const capability = resolveCapabilityProfile(
      { businessType: 'SaaS', domain: 'app.example' },
      'Start a free trial. Book a demo. Pricing plans per month.',
    );
    expect(capability.kind).toBe('saas');
    expect(capability.trialDemo).toBe(true);
  });

  it('pet store keeps pet capability', () => {
    const capability = resolveCapabilityProfile(
      { businessType: 'E-commerce', domain: 'wag.example' }, KB,
    );
    expect(capability.pet).toBe(true);
    expect(capability.australia).toBe(true);
  });
});
