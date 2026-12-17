import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Legal/trust/pricing severe-claims regression (audit 2026-12-17 S1-S5).
 *
 * Public pages must not invent a legal entity or governing law, point
 * at a refund policy that does not exist, claim audits/a DPA that the
 * trust pages say do not exist, promise zero hallucination from a
 * template-only engine, or present paid plans as purchasable/free
 * trials while server checkout is not configured.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

const PUBLIC_FILES = [
  'frontend/src/pages/legal/TermsPage.tsx',
  'frontend/src/pages/legal/RefundPage.tsx',
  'frontend/src/pages/trust/ResponsibleAIPage.tsx',
  'frontend/src/pages/trust/GroundedAnswersPage.tsx',
  'frontend/src/pages/trust/TrustCenterPage.tsx',
  'frontend/src/pages/trust/MethodologyPage.tsx',
  'frontend/src/pages/trust/PrivacyPage.tsx',
  'frontend/src/pages/trust/CompliancePage.tsx',
  'frontend/src/pages/pricing/PricingPage.tsx',
  'frontend/src/pages/landing/LandingPageV3.tsx',
  'frontend/src/lib/plans.ts',
] as const;

const FALSE_STRINGS = [
  'BurFlow Inc',
  'Delaware',
  'regular audits',
  'zero hallucination',
  'Zero hallucination',
  'no hallucinations',
  'eliminating the risk of hallucination',
  'template-based approach inherently avoids',
  'expert-authored templates',
  'reviewed by human experts',
  'full auditability of every answer',
  'how to request a signed copy',
  'Enterprise security and compliance',
];

describe('legal/trust/pricing severe claims honesty', () => {
  it.each(FALSE_STRINGS)('false claim %j stays out of public legal/trust/pricing copy', (claim) => {
    for (const file of PUBLIC_FILES) {
      expect(read(file), `${file} must not contain ${JSON.stringify(claim)}`).not.toContain(claim);
    }
  });

  it('terms align audits/DPA/residency with the trust pages and link the refund policy', () => {
    const terms = read('frontend/src/pages/legal/TermsPage.tsx');
    expect(terms).toContain('have not commissioned external audits or penetration tests');
    expect(terms).toContain('No standard Data Processing Agreement (DPA) is published');
    expect(terms).toContain('do not offer selectable data-residency regions');
    expect(terms).toContain('to="/refund"');
    expect(terms).toContain('Online checkout for paid plans is not configured yet');
  });

  it('refund page exists, is routed, and states current + Whop cancel/refund reality', () => {
    const refund = read('frontend/src/pages/legal/RefundPage.tsx');
    expect(refund).toContain('Paid Checkout Is Not Configured Yet');
    expect(refund).toContain('cancel it in Whop');
    expect(refund).toContain('not refunded pro rata');
    expect(refund).toContain('marked past due while Whop retries');
    const app = read('frontend/src/App.tsx');
    expect(app).toContain('path="/refund"');
    expect(app).toContain('path="/refunds"');
    expect(read('frontend/src/components/landing/SiteFooter.tsx')).toContain("to: '/refund'");
    expect(read('frontend/public/sitemap.xml')).toContain('https://bur-flow.vercel.app/refund');
  });

  it('responsible AI describes the true LLM + retrieval mechanism with limits', () => {
    const page = read('frontend/src/pages/trust/ResponsibleAIPage.tsx');
    expect(page).toContain('third-party large language model providers');
    expect(page).toContain('they do not eliminate it');
    expect(page).toContain('does not operate a staffed human-operator queue');
    const privacy = read('frontend/src/pages/trust/PrivacyPage.tsx');
    expect(privacy).toContain('do not offer selectable data-residency regions');
  });

  it('paid CTAs are requests unless the server confirms checkout is configured', () => {
    const pricing = read('frontend/src/pages/pricing/PricingPage.tsx');
    expect(pricing).toContain('serverCheckoutConfigured === true');
    expect(pricing).toContain('`Request ${plan.name}`');
    expect(pricing).toContain('to="/refund"');
    const plans = read('frontend/src/lib/plans.ts');
    expect(plans).toContain("cta: 'Request Starter'");
    expect(plans).toContain("cta: 'Request Pro'");
    expect(plans).toContain("cta: 'Request Advanced'");
    expect(plans).not.toContain("cta: 'Start free'");
    const landing = read('frontend/src/pages/landing/LandingPageV3.tsx');
    expect(landing).toContain('data.checkoutConfigured === true');
    expect(landing).toContain('Online checkout is not configured yet');
  });
});
