import { describe, expect, it } from 'vitest';
import { parsePlanPricing, composePlanPricingReply, vagueBestProductReply } from '../advanced-sales';
import { buildCareRetrievalQuery, resolveFollowUpQuery, deterministicDecline, isStoreProfile } from '../tenant-grounding';

describe('Phase2 de-overfit: knowledge-driven plan pricing', () => {
  it('homepage knowledge still composes Free/Starter/Pro/Advanced', () => {
    const kb = 'Free $0/month Starter $29/month Pro $49/month Advanced $99/month';
    expect(parsePlanPricing(kb)).toEqual([
      { name: 'Free', amount: 0 },
      { name: 'Starter', amount: 29 },
      { name: 'Pro', amount: 49 },
      { name: 'Advanced', amount: 99 },
    ]);
    expect(composePlanPricingReply(kb)).toContain(
      'Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month');
    const best = vagueBestProductReply('Best product', { vertical: 'saas', trialDemo: true }, kb);
    expect(best).toContain('Pro plan ($49/month)');
    expect(best).toContain('Starter is $29/month and Advanced $99/month');
  });

  it('a different SaaS tenant is answered with ITS listed plans, not platform prices', () => {
    const kb = 'Basic plan $19/month. Growth plan $79/month. Enterprise plan $199/month.';
    expect(composePlanPricingReply(kb)).toContain('Basic $19/month, Growth $79/month, Enterprise $199/month');
    expect(composePlanPricingReply(kb)).not.toMatch(/\$29|\$49|\$99/);
    const best = vagueBestProductReply('What is your best product?', { vertical: 'saas', trialDemo: true }, kb);
    expect(best).toContain('Growth plan ($79/month)');
    expect(best).not.toMatch(/\$29|\$49|\$99/);
  });

  it('no listed plans -> no invented pricing', () => {
    expect(composePlanPricingReply('We help teams support customers.')).toBeNull();
    expect(composePlanPricingReply('Starter $29/month only.')).toBeNull();
  });
});

describe('Phase2 de-overfit: generic care retrieval + follow-up memory', () => {
  it('care query derives from visitor-named product (vest history preserved)', () => {
    const q = buildCareRetrievalQuery('Can I wash it?', ['How much is the dog cooling vest?']);
    expect(q).toContain('cooling');
    expect(q).toContain('vest');
    expect(q).toContain('wash care');
  });

  it('care query for another store names its product, never a vest', () => {
    const q = buildCareRetrievalQuery('Can I wash it?', ['Do the trail running shoes come in size 10?']);
    expect(q).toContain('shoes');
    expect(q).not.toContain('vest');
  });

  it('turn-3 pronoun follow-up still borrows the turn-1 product', () => {
    const q = resolveFollowUpQuery('And can I wash it?', [
      'How much is the dog cooling vest?',
      'What about the 2-pack?',
    ]);
    expect(q).toContain('cooling vest');
  });
});

describe('Phase2 de-overfit: cooling duration + store profile', () => {
  it('quotes listed re-wet guidance without assuming a vest', () => {
    const kb = '[Cooling Mat] Wet the mat, wring out the excess and re-wet it as it dries. Price: A$39.95';
    const reply = deterministicDecline('How long does it stay cool?', kb, 'en');
    expect(reply).toMatch(/no fixed hour/i);
    expect(reply).toMatch(/re-wet/i);
    expect(reply).not.toMatch(/vest cools by evaporation/i);
  });

  it('a greeting mentioning one product is not a store signal by itself', () => {
    expect(isStoreProfile({
      greeting: 'Ask about our cooling vest',
      domain: 'example.com',
    } as any)).toBe(false);
    expect(isStoreProfile({
      greeting: 'Free shipping and easy returns',
      domain: 'example.com',
    } as any)).toBe(true);
  });
});
