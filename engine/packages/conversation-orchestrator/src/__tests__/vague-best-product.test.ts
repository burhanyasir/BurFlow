import { describe, expect, it } from 'vitest';
import { dynamicChips, vagueBestProductReply } from '../advanced-sales';

const SAAS_KB = 'Free $0 Starter $29 Pro $49 Advanced $99. Products to generate FAQs are text-based PDFs.';

describe('vagueBestProductReply', () => {
  it('SaaS "Best product" gets grounded plan answer, never the FAQ/PDF chunk', () => {
    const reply = vagueBestProductReply('Best product', { vertical: 'saas', trialDemo: true }, SAAS_KB);
    expect(reply).toContain('Pro plan ($49/month)');
    expect(reply).not.toMatch(/FAQ|PDF/i);
  });

  it('SaaS without plan facts in knowledge asks instead of inventing', () => {
    const reply = vagueBestProductReply('What is your best product?', { vertical: 'saas', trialDemo: true }, 'Some chunk about products.');
    expect(reply).not.toMatch(/\$\d/);
    expect(reply).toMatch(/depends|Tell me/);
  });

  it('pet store asks dog/cat instead of chunk-dumping', () => {
    const reply = vagueBestProductReply('best product', { vertical: 'pet', ordering: true, pet: true }, SAAS_KB);
    expect(reply).toMatch(/dog or a cat/);
    expect(reply).not.toMatch(/\$49|FAQ/);
  });

  it('named/specific questions are not intercepted', () => {
    expect(vagueBestProductReply('Is the cooling vest your best product for summer?', { vertical: 'pet', ordering: true, pet: true }, '')).toBeNull();
    expect(vagueBestProductReply('How much is the vest?', { vertical: 'pet', ordering: true }, '')).toBeNull();
  });
});

describe('dynamicChips minimum row', () => {
  it('SaaS chips stay >=3 even when pricing/demo topics already covered', () => {
    const chips = dynamicChips({
      message: 'Best product',
      history: ['What are your pricing plans?', 'I want to book a demo'],
      capability: { vertical: 'saas', trialDemo: true, kind: 'saas' },
    });
    expect(chips.length).toBeGreaterThanOrEqual(3);
    expect(chips.map((c) => c.label).join(' ')).not.toMatch(/delivery|return policy/i);
  });
});
