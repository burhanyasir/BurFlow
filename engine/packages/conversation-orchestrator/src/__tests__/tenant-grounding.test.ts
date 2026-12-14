import { describe, it, expect } from 'vitest';
import {
  OUT_OF_KNOWLEDGE_REPLY,
  buildGroundedSystemPrompt,
  fallbackSuggestedOptions,
  replaceUngroundedPlatformSpeech,
  resolveTenantIdentity,
  sanitizeSuggestedOptions,
} from '../tenant-grounding';

describe('resolveTenantIdentity', () => {
  it('uses scraped company name and domain from the business profile', () => {
    const identity = resolveTenantIdentity({
      companyName: 'Bright Smile Dental',
      domain: 'brightsmile.example',
    });
    expect(identity.name).toBe('Bright Smile Dental');
    expect(identity.domain).toBe('brightsmile.example');
  });

  it('falls back to website host when company name is missing', () => {
    const identity = resolveTenantIdentity({ website: 'https://oakandiron.plumbing/services' });
    expect(identity.name).toBe('oakandiron.plumbing');
    expect(identity.domain).toBe('oakandiron.plumbing');
  });
});

describe('buildGroundedSystemPrompt', () => {
  const knowledge = 'Bright Smile Dental offers cleanings, Invisalign, and emergency care. Book online.';

  it('defines the persona from the imported website brand, not BurFlow', () => {
    const prompt = buildGroundedSystemPrompt({
      businessProfile: { companyName: 'Bright Smile Dental', domain: 'brightsmile.example', primary_goal: 'appointment_booking', top_offers: ['New patient exam $99'] },
      businessContext: knowledge,
    });

    expect(prompt).toContain('You are an AI assistant for Bright Smile Dental');
    expect(prompt).toMatch(/MUST ONLY answer using the provided website knowledge base/i);
    expect(prompt).toContain('NEVER mention BurFlow, BurFlow platform features, or SaaS pricing ($29/$49/$99)');
    expect(prompt).toContain(OUT_OF_KNOWLEDGE_REPLY);
    expect(prompt).not.toMatch(/BurFlow sales representative/i);
    expect(prompt).not.toMatch(/workflow automation platform/i);
    expect(prompt).toMatch(/suggestedOptions/);
    expect(prompt).toMatch(/See Workflow Demo|Calculate Time Saved|Compare Automation Features|Buy Product|Best Selling|Book Appointment|View Services/);
    expect(prompt).not.toMatch(/Start BurFlow Trial|Demo AI Agent/);
  });
});

describe('sanitizeSuggestedOptions', () => {
  it('drops generic BurFlow platform chips', () => {
    expect(sanitizeSuggestedOptions([
      'Book Appointment',
      'Start BurFlow Trial',
      'Demo AI Agent',
      'View Pricing',
      'Contact Team',
    ])).toEqual(['Book Appointment', 'View Pricing']);
  });
});

describe('fallbackSuggestedOptions', () => {
  it('uses tenant offerings and CTA labels instead of BurFlow defaults', () => {
    const opts = fallbackSuggestedOptions({
      cta: { label: 'Book Appointment', link: '/book' },
      top_offers: ['Teeth Whitening'],
      button_catalog: [{ id: '1', label: 'View Pricing', payload: 'pricing' }],
    });
    expect(opts.length).toBeGreaterThanOrEqual(2);
    expect(opts.length).toBeLessThanOrEqual(5);
    expect(opts.join(' ')).not.toMatch(/BurFlow|Demo AI Agent/i);
    expect(opts).toContain('Book Appointment');
  });
});

describe('replaceUngroundedPlatformSpeech', () => {
  it('replaces BurFlow / SaaS-price leaks when the tenant knowledge does not contain them', () => {
    const leaked = 'BurFlow Starter is $49/mo and Professional is $99/mo.';
    expect(replaceUngroundedPlatformSpeech(leaked, 'We offer dental cleanings and Invisalign.')).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('keeps tenant prices that actually appear in the knowledge base', () => {
    const kb = 'New patient exam $99. Whitening from $49.';
    const reply = 'Our new patient exam is $99 and whitening starts at $49.';
    expect(replaceUngroundedPlatformSpeech(reply, kb)).toBe(reply);
  });
});

describe('numeric price grounding', () => {
  const knowledge = 'Product: Dog Cooling Vest\nPrice: A$59.95\nAvailability: In stock';

  it('keeps a reply whose price appears in tenant knowledge', () => {
    const reply = 'The Dog Cooling Vest is A$59.95 and in stock.';
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(reply);
  });

  it('declines a reply inventing a price absent from knowledge', () => {
    expect(replaceUngroundedPlatformSpeech('The vest is only A$39.95 today!', knowledge))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It costs 45 dollars.', knowledge))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('keeps replies with no price claim', () => {
    const reply = 'The vest comes in sizes S to XL and ships free over the threshold.';
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(reply);
  });
});
