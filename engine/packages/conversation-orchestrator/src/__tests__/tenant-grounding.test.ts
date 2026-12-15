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
    const reply = 'The Dog Cooling Vest is A$59.95.';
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

import { buildGroundedExtractiveAnswer, isGenericSalesSpeech } from '../tenant-grounding';

describe('buildGroundedExtractiveAnswer — WagBreeze chunks, no LLM', () => {
  const knowledge = [
    '[Dog Cooling Vest] The Dog Cooling Vest is A$59.95. The 2-pack is A$99.95 and saves you money on two vests.',
    '[Shipping] We offer free shipping Australia-wide on all orders. Orders are usually dispatched within 1-3 business days.',
    '[Returns] Wrong-size exchange is available within 30 days of delivery. Faulty or damaged items get a refund or replacement with photo proof.',
    '[Cat Window Hammock] The Cat Window Hammock is A$44.95 and mounts to glass with suction cups.',
  ].join('\n');

  it('answers vest price from chunks', () => {
    const answer = buildGroundedExtractiveAnswer('What is the price of the dog cooling vest?', knowledge);
    expect(answer).toContain('A$59.95');
    expect(answer).not.toMatch(/team size|professional plan/i);
  });

  it('answers 2-pack price from chunks', () => {
    const answer = buildGroundedExtractiveAnswer('How much is the 2-pack?', knowledge);
    expect(answer).toContain('A$99.95');
  });

  it('answers shipping from chunks', () => {
    const answer = buildGroundedExtractiveAnswer('Do you ship to Australia and what does shipping cost?', knowledge);
    expect(answer).toMatch(/free shipping Australia-wide/i);
  });

  it('answers exchange policy from chunks', () => {
    const answer = buildGroundedExtractiveAnswer('Can I exchange if I ordered the wrong size?', knowledge);
    expect(answer).toMatch(/exchange/i);
    expect(answer).toContain('30 days');
  });

  it('declines out-of-scope questions (null, caller declines)', () => {
    expect(buildGroundedExtractiveAnswer('Do you sell laptops?', knowledge)).toBeNull();
    expect(buildGroundedExtractiveAnswer('What is the price of a laptop?', knowledge)).toBeNull();
    const withPrivacy = knowledge + '\n[Privacy] We do not sell, rent, or share your personal information with third parties.';
    expect(buildGroundedExtractiveAnswer('Do you sell laptops?', withPrivacy)).toBeNull();
  });

  it('cooling vest 2-pack is not answered by a bandana 2-pack', () => {
    const withBandana = knowledge + '\nProduct: Cooling Bandana 2-Pack\nPrice: 24.95';
    const answer = buildGroundedExtractiveAnswer('How much is the cooling vest 2-pack?', withBandana);
    expect(answer).not.toContain('24.95');
    expect(answer).toContain('99.95');
  });

  it('flags generic B2B sales speech', () => {
    expect(isGenericSalesSpeech('Pricing depends on the specific needs of your business. What is your team size?')).toBe(true);
    expect(isGenericSalesSpeech('I would recommend our Professional plan.')).toBe(true);
    expect(isGenericSalesSpeech('The vest is A$59.95 with free shipping.')).toBe(false);
  });
});

describe('buildGroundedExtractiveAnswer — realistic crawl chunk shapes', () => {
  // Exactly what the Shopify feed writer emits when no currency is
  // configured: labelled lines, bare amounts, long description, no
  // sentence punctuation around the price.
  const productRecord = [
    '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
    'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    'Type: Dog Apparel',
    'Brand: WagBreeze Australia',
    `Description: ${'Evaporative cooling technology keeps your dog comfortable on hot summer walks without ice packs or batteries, just wet it, wring it and wear it for hours of cooling relief on the beach, at the park or on the trail. '.repeat(3)}`,
    'Price: 59.95',
    'Variant: Small | Price: 59.95 | Availability: In stock',
    'Variant: Medium | Price: 59.95 | Availability: In stock',
    'Availability: In stock',
  ].join('\n');
  const pdpText = '[Dog Cooling Vest] Home Dogs Summer Cooling Dog Cooling Vest — Wet, Wring & Wear A$59.95 AUD Tax included. Shipping calculated at checkout. Size Small Medium Large Colour Mint Grey Order now Buy it now Wet it. Wring it. Walk cooler.';
  const policy = '[Shipping Policy] We offer free shipping Australia-wide on all orders. Orders are usually dispatched within 1-3 business days.';
  const knowledge = [policy, productRecord, pdpText].join('\n\n');

  it('answers vest price from a bare-price product record', () => {
    const answer = buildGroundedExtractiveAnswer('How much is the dog cooling vest?', knowledge);
    expect(answer).toContain('59.95');
    expect(answer).toMatch(/cooling vest/i);
    expect(answer).not.toMatch(/connect you|team reach out/i);
  });

  it('answers vest price from PDP text alone', () => {
    const answer = buildGroundedExtractiveAnswer('How much is the dog cooling vest?', pdpText);
    expect(answer).toContain('A$59.95');
  });

  it('still answers shipping from the policy page', () => {
    const answer = buildGroundedExtractiveAnswer('Do you ship to Australia and how much is shipping?', knowledge);
    expect(answer).toMatch(/free shipping Australia-wide/i);
  });

  it('still declines laptops despite priced chunks existing', () => {
    expect(buildGroundedExtractiveAnswer('How much is a laptop?', knowledge)).toBeNull();
    expect(buildGroundedExtractiveAnswer('Do you sell laptops?', knowledge)).toBeNull();
  });
});

import { resolveFollowUpQuery } from '../tenant-grounding';

describe('answer polish — clean single price, bundle, stale amount, context', () => {
  const knowledge = [
    'Product: Dog Cooling Vest + Water Bottle Bundle',
    'Price: 74.90',
    'Product: Dog Cooling Vest — Wet, Wring & Wear',
    'Price: 59.95',
    'Variant: Small | Price: 59.95 | Availability: In stock',
    'Variant: Medium | Price: 59.95 | Availability: In stock',
    '[Old page] The Dog Cooling Vest — Wet, Wring & Wear was A$59.90 last season.',
    'Product: Dog Cooling Vest 2-Pack',
    'Price: 99.95',
    'Product: Cat Window Hammock 2-Pack',
    'Price: 79.95',
  ].join('\n');

  it('single vest price first, clean one line, not bundle, not stale', () => {
    const a = buildGroundedExtractiveAnswer('How much is the dog cooling vest?', knowledge);
    expect(a).toContain('59.95');
    expect(a).not.toContain('74.90');
    expect(a).not.toContain('59.90');
    expect(a!.length).toBeLessThan(120);
  });

  it('2-pack follow-up borrows vest context, not cat hammock', () => {
    const q = resolveFollowUpQuery('How much is the 2-pack?', ['How much is the dog cooling vest?']);
    const a = buildGroundedExtractiveAnswer(q, knowledge);
    expect(a).toContain('99.95');
    expect(a).not.toContain('79.95');
  });

  it('explicit bundle question still answers bundle', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest bundle?', knowledge);
    expect(a).toContain('74.90');
  });
});

import { fallbackSuggestedOptions, isStoreProfile } from '../tenant-grounding';
describe('store chips on fallback', () => {
  it('myshopify tenant gets store chips, never SaaS', () => {
    const opts = fallbackSuggestedOptions({ domain: 'wagbreeze-au.myshopify.com', companyName: 'WagBreeze' });
    expect(opts).toContain('Check a price');
    expect(opts.join(' ')).not.toMatch(/demo|trial|features/i);
  });
  it('e-commerce type detected despite hyphen', () => {
    expect(isStoreProfile({ businessType: 'E-commerce' } as any)).toBe(true);
  });
});

describe('generic cost question — never an arbitrary amount', () => {
  const knowledge = [
    'Product: Dog Cooling Vest — Wet, Wring & Wear',
    'Price: 59.95',
    '[Plans] Starter is $29.00 per month.',
  ].join('\n');
  it('generic cost returns null, not $29', () => {
    expect(buildGroundedExtractiveAnswer('How much does it cost?', knowledge)).toBeNull();
    expect(buildGroundedExtractiveAnswer('What is the price?', knowledge)).toBeNull();
  });
  it('named vest still answers', () => {
    expect(buildGroundedExtractiveAnswer('How much is the dog cooling vest?', knowledge)).toContain('59.95');
  });
});

describe('live retest PR25 — shipping both facts, no echo, Roman Urdu', () => {
  const knowledge = [
    '[Shipping FAQ] Q: Do you ship to Australia and how much is shipping?',
    '[Shipping] Estimated delivery is 7-17 days after dispatch.',
    '[Shipping Policy] We offer free shipping Australia-wide on all orders, no shipping charge at checkout. Orders are usually dispatched within 1-3 business days.',
    'Product: Dog Cooling Vest',
    'Price: AUD 59.95',
  ].join('\n');
  it('shipping answer carries free shipping and timeframe, no question echo', () => {
    const answer = buildGroundedExtractiveAnswer('Do you ship to Australia and how much is shipping?', knowledge) || '';
    expect(answer).toMatch(/free shipping/i);
    expect(answer).toMatch(/7-17 days|1-3 business days/);
    expect(answer).not.toMatch(/Do you ship to Australia and how much/i);
  });
  it('Roman Urdu price answer replies in Roman Urdu', () => {
    const answer = buildGroundedExtractiveAnswer('vest ki price kitni hai', knowledge, 'roman-urdu') || '';
    expect(answer).toContain('59.95');
    expect(answer).toMatch(/ki price .* hai/);
  });
});

describe('vest 2-pack vs vest bundle', () => {
  const knowledge = [
    'Product: Cooling Vest + Cooling Bandana Bundle',
    'Price: 74.90',
    'Product: Dog Cooling Vest 2-Pack',
    'Price: 99.95',
    'Product: Dog Cooling Vest — Wet, Wring & Wear',
    'Price: 59.95',
  ].join('\n');
  it('2-pack question answers 99.95, not bundle', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest 2-pack?', knowledge);
    expect(a).toContain('99.95');
    expect(a).not.toContain('74.90');
  });
  it('bundle question still answers bundle', () => {
    expect(buildGroundedExtractiveAnswer('How much is the cooling vest bundle?', knowledge)).toContain('74.90');
  });
});

import { isForeignContact, isStockQuestion, sanitizeComposedAnswer } from '../tenant-grounding';

describe('batch A sanitizer + foreign contact guard', () => {
  const kb = [
    '[BrightSmile Dental] Email hello@brightsmiledental.com.',
    '[Contact — WagBreeze Australia] Instagram @wagbreeze.au.',
    '[Shipping — WagBreeze Australia] Free shipping Australia-wide.',
    '[XL Pet Cooling Mat — WagBreeze Australia] Price: 64.95 | Availability: In stock',
  ].join('\n');
  it('foreign email detected, tenant handle trusted', () => {
    expect(isForeignContact('hello@brightsmiledental.com', kb)).toBe(true);
    expect(isForeignContact('@wagbreeze.au', kb)).toBe(false);
  });
  it('sanitizer strips stock/legal/foreign sentences, keeps grounded rest', () => {
    const reply = 'The mat is A$64.95. It is in stock. We may update this Privacy Policy under applicable law. Email hello@brightsmiledental.com.';
    expect(sanitizeComposedAnswer(reply, kb)).toBe('The mat is A$64.95.');
  });
  it('stock question detection excludes shipping availability', () => {
    expect(isStockQuestion('Is the XL mat available right now?')).toBe(true);
    expect(isStockQuestion('Is express shipping available?')).toBe(false);
  });
});
