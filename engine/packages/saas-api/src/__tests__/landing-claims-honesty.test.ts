import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Landing/pricing honesty regression.
 *
 * Built reality (services/booking.ts): booking is a *request* inbox —
 * never a confirmed booking; the team confirms/declines. Public landing
 * and pricing copy must therefore say "demo request(s) your team
 * confirms", never booked/automatic booking, and must not invent
 * stats, testimonials, popularity, or setup-time guarantees.
 *
 * Scope: live landing (V3), legacy V2, index.html meta/noscript, the
 * landing components V3 renders, and the pricing page. Trial copy and
 * integrations copy are owned by parallel batches and are not asserted
 * here.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');

const FILES = [
  'frontend/src/pages/landing/LandingPageV3.tsx',
  'frontend/src/pages/landing/LandingPageV2.tsx',
  'frontend/index.html',
  'frontend/src/components/landing/social.tsx',
  'frontend/src/components/landing/SiteFooter.tsx',
  'frontend/src/components/landing/ExitIntentPopup.tsx',
  'frontend/src/components/landing/sticky-cta.tsx',
  'frontend/src/pages/pricing/PricingPage.tsx',
] as const;

const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');
const all = FILES.map((f) => [f, read(f)] as const);

const FALSE_STRINGS = [
  'booked demos',
  'booked demo',
  'books demos automatically',
  'books meetings',
  'book demos on their own',
  'Automated demo booking',
  'Demo booking',
  'demo booking',
  'book a demo',
  'Most popular',
  '97% ready',
  'live in under 10 minutes',
  'Live in under 10 minutes',
  'live in 10 min',
  'millions of monthly conversations',
  'Pay only when it is already working',
  'seamless handover',
  'Social proof',
  'Why teams switch',
  'readyIn',
];

describe('landing/pricing claims honesty', () => {
  it.each(FALSE_STRINGS)('false claim %j stays out of landing/pricing copy', (claim) => {
    for (const [file, content] of all) {
      expect(content, `${file} must not contain ${JSON.stringify(claim)}`).not.toContain(claim);
    }
  });

  it('states the request/team-confirms reality on the live landing', () => {
    const v3 = read('frontend/src/pages/landing/LandingPageV3.tsx');
    expect(v3).toContain('demo requests');
    expect(v3).toContain('your team confirms');
    expect(v3).toContain('Demo-request capture (your team confirms)');
  });

  it('legacy V2 scan preview never invents counts on failure', () => {
    const v2 = read('frontend/src/pages/landing/LandingPageV2.tsx');
    expect(v2).not.toContain('intents: 5');
    expect(v2).not.toContain('Math.max(5');
    expect(v2).toContain('never present invented counts as a completed scan');
  });

  it('pricing page describes requests, not booked meetings', () => {
    const pricing = read('frontend/src/pages/pricing/PricingPage.tsx');
    expect(pricing).toContain('captures meeting and demo requests your team confirms');
  });
});
