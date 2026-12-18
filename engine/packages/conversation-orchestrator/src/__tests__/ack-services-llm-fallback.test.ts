import { describe, expect, it } from 'vitest';
import { featuresReply } from '../advanced-sales';
import { outOfKnowledgeReply } from '../tenant-grounding';

const SAAS_KB = 'BurFlow scans your website to learn your offer. Lead capture included. Analytics and reporting. Book a demo. Free plan $0.';
const STORE_KB = 'Information you submit to the Services will be shared with Shopify. Dog Cooling Vest A$59.95. Free shipping Australia-wide.';

describe('services/features bare asks (live 2026-12-18)', () => {
  it('SaaS bare services? lists evidenced features', () => {
    const r = featuresReply('services?', { vertical: 'saas', trialDemo: true }, SAAS_KB);
    expect(r).toBeTruthy();
    expect(r).not.toMatch(/don't have that|won't guess/i);
    expect(r).toMatch(/Lead capture|Analytics|scan/i);
  });
  it('store services? is product scope, never legal chunk', () => {
    const r = featuresReply('services?', { vertical: 'pet-store', ordering: true }, STORE_KB);
    expect(r).toMatch(/products/i);
    expect(r).not.toMatch(/Shopify|submit to the Services/i);
  });
  it('what services do you offer on clinic', () => {
    const r = featuresReply('What services do you offer?', { vertical: 'clinic' }, 'Dental cleaning. Teeth whitening. Consultations.');
    expect(r).toMatch(/cleaning/i);
  });
});

describe('decline wording per vertical', () => {
  it('SaaS decline has no store language', () => {
    expect(outOfKnowledgeReply('english', 'saas')).not.toMatch(/products or policies/);
    expect(outOfKnowledgeReply('english', 'saas')).toMatch(/plans, pricing or features/);
  });
  it('store decline keeps store language', () => {
    expect(outOfKnowledgeReply('english', 'pet-store')).toMatch(/products or policies/);
  });
});
