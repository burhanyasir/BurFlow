import { describe, it, expect } from 'vitest';
import { detectPolicies, computeScanReadiness, buildScanGaps, buildSampleQuestions } from '../routes/public';

describe('landing preview scan honesty', () => {
  it('readiness has no base points for a bare URL', () => {
    const r = computeScanReadiness({ pagesScanned: 0, products: 0, services: 0, priceCount: 0, faqCount: 0, policies: [] });
    expect(r.score).toBe(0);
    expect(r.factors).toEqual([]);
  });

  it('readiness only grows with evidence', () => {
    const policies = detectPolicies(['/policies/shipping-policy', '/policies/refund-policy', '/pages/contact'], '');
    const r = computeScanReadiness({ pagesScanned: 5, products: 12, services: 0, priceCount: 20, faqCount: 4, policies });
    expect(r.score).toBeGreaterThan(70);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(policies.find((p) => p.key === 'shipping')?.found).toBe(true);
    expect(policies.find((p) => p.key === 'returns')?.found).toBe(true);
    expect(policies.find((p) => p.key === 'privacy')?.found).toBe(false);
  });

  it('gaps name what is missing instead of hiding it', () => {
    const gaps = buildScanGaps(
      { pagesScanned: 1, products: 0, services: 0, priceCount: 0, faqCount: 0, policies: detectPolicies([], '') },
      2,
    );
    expect(gaps.join(' ')).toMatch(/No products/);
    expect(gaps.join(' ')).toMatch(/No prices/);
    expect(gaps.join(' ')).toMatch(/shipping/i);
    expect(gaps.join(' ')).toMatch(/2 linked pages/);
  });

  it('sample questions only cover evidence found', () => {
    const none = buildSampleQuestions({ products: [], services: [], priceCount: 0, policies: detectPolicies([], ''), faqQuestions: [] });
    expect(none).toEqual([]);
    const qs = buildSampleQuestions({
      products: ['Dog Cooling Vest', 'Cooling Bandana'],
      services: [],
      priceCount: 5,
      policies: detectPolicies(['/policies/shipping-policy'], ''),
      faqQuestions: [],
    });
    expect(qs[0]).toContain('How much is the Dog Cooling Vest?');
    expect(qs.join(' ')).toMatch(/shipping/i);
    expect(qs.join(' ')).not.toMatch(/returns/i);
  });
});
