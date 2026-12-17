import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  fallbackSuggestedOptions,
  optionAllowedForCapability,
  resolveCapabilityProfile,
} from '../tenant-grounding';
import { dynamicChips } from '../advanced-sales';

// Batch 1 vertical capability profiles: every vertical classifies
// from its explicit type and from knowledge alone, false friends do
// not reclassify, and chips/starters/CTAs stay inside the vertical.

const VERTICAL_CASES: Array<{
  vertical: string; type: string; knowledge: string;
  chipMust: RegExp; chipMustNot: RegExp; question: string;
}> = [
  {
    vertical: 'pet', type: 'Pet store',
    knowledge: 'Dog harness A$39.95. Cat fountain A$59.95. Add to cart. Free shipping over A$60. Size chart and chest measurement guide. Returns within 30 days.',
    chipMust: /size|shipping/i, chipMustNot: /trial|demo|reservation|viewing|counselling/i, question: 'How much is the dog harness?'
  },
  {
    vertical: 'beauty', type: 'E-commerce beauty store',
    knowledge: 'Vitamin C serum A$64. Cat-eye eyeliner A$24 in three shades. Add to cart. Shipping A$9.95. Returns within 14 days.',
    chipMust: /shade|skin|ingredients/i, chipMustNot: /pet|trial|demo|reservation|viewing/i, question: 'How much is the vitamin C serum?'
  },
  {
    vertical: 'home', type: 'Home goods store',
    knowledge: 'Pet-friendly sofa A$899. Linen cushion A$35. Furniture delivery and assembly in 5-10 days. Returns within 60 days.',
    chipMust: /dimensions|delivery|assembly/i, chipMustNot: /pet|trial|demo|reservation|counselling/i, question: 'How much is the sofa?'
  },
  {
    vertical: 'saas', type: 'SaaS software',
    knowledge: 'Starter plan US$19 per month per user. Free trial for 14 days. Book a demo. Dashboard and integrations included.',
    chipMust: /pricing plans|demo|start free/i, chipMustNot: /shipping|returns|best sellers|order this/i, question: 'How much is the Starter plan?'
  },
  {
    vertical: 'restaurant', type: 'Restaurant',
    knowledge: 'Our menu: hot dog A$12, chicken biryani A$22. Make a reservation. Delivery takes 45-60 minutes. Open 11am to 10pm.',
    chipMust: /menu|reservation/i, chipMustNot: /pet|trial|demo|shipping|returns|best sellers/i, question: 'How much is the chicken biryani?'
  },
  {
    vertical: 'clinic', type: 'Dental clinic',
    knowledge: 'Dental cleaning A$95. Teeth whitening A$249. Book an appointment. Doctor and patients welcome. Open Monday to Friday.',
    chipMust: /appointment|services/i, chipMustNot: /shipping|returns|best sellers|trial|demo|order/i, question: 'How much is dental cleaning?'
  },
  {
    vertical: 'real-estate', type: 'Real estate',
    knowledge: 'Two bedroom apartment for rent at A$2,400 per month. Three bedroom house listing A$850,000. Schedule a viewing with our realtor.',
    chipMust: /listings|viewing/i, chipMustNot: /shipping|returns|trial|demo|best sellers/i, question: 'How much is the apartment rent per month?'
  },
  {
    vertical: 'education', type: 'Education',
    knowledge: 'Web design course tuition A$899. Admission open, enrol today. Book counselling. Classes for students on campus.',
    chipMust: /courses|counselling/i, chipMustNot: /shipping|returns|trial|demo|best sellers|order/i, question: 'How much is the web design course tuition?'
  },
  {
    vertical: 'services', type: 'Repair services',
    knowledge: 'Plumbing repair callout A$120 and electrician callout A$150. Our services include cleaning service. Get a quote or book an appointment.',
    chipMust: /appointment|quote|services/i, chipMustNot: /shipping|returns|trial|demo|best sellers/i, question: 'How much is a plumbing repair callout?'
  },
  {
    vertical: 'ecommerce', type: 'E-commerce',
    knowledge: 'Wireless headphones A$129. Add to cart and shop now. Free shipping over A$100. Returns within 30 days.',
    chipMust: /best sellers|shipping/i, chipMustNot: /pet|trial|demo|reservation|viewing|counselling/i, question: 'How much are the wireless headphones?'
  },
];

describe('vertical capability profiles', () => {
  for (const c of VERTICAL_CASES) {
    it(`${c.vertical}: explicit type classifies and chips stay in vertical`, () => {
      const capability = resolveCapabilityProfile(
        { companyName: 'Example', businessType: c.type }, c.knowledge);
      expect(capability.vertical).toBe(c.vertical);
      expect(capability.trialDemo).toBe(c.vertical === 'saas');
      expect(capability.pet).toBe(c.vertical === 'pet');
      const chips = dynamicChips({
        message: 'How much does it cost?', history: [], language: 'en', capability,
      });
      const chipText = chips.map((chip) => `${chip.label} ${chip.payload}`).join(' ');
      expect(chipText).toMatch(c.chipMust);
      expect(chipText).not.toMatch(c.chipMustNot);
      const starters = fallbackSuggestedOptions(
        { companyName: 'Example', businessType: c.type }, c.knowledge).join(' ');
      expect(starters).not.toMatch(c.chipMustNot);
    });

    it(`${c.vertical}: knowledge alone classifies`, () => {
      const capability = resolveCapabilityProfile({ companyName: 'Example' }, c.knowledge);
      expect(capability.vertical).toBe(c.vertical);
    });
  }

  it('false friends never reclassify', () => {
    expect(resolveCapabilityProfile({}, 'Cat-eye eyeliner and mascara shades. Serum and skincare.').vertical)
      .toBe('beauty');
    expect(resolveCapabilityProfile({}, 'Hot dog and burger on our menu. Restaurant dining and chef specials.').vertical)
      .toBe('restaurant');
    expect(resolveCapabilityProfile({}, 'Pet-friendly sofa and rug. Furniture, cushion and lamp range.').vertical)
      .toBe('home');
    expect(resolveCapabilityProfile({}, 'Apartment for rent, two bedroom, A$2,400 per month. Landlord lease terms.').vertical)
      .toBe('real-estate');
    expect(resolveCapabilityProfile({}, 'Beauty subscription box with serum and lipstick shades every month.').vertical)
      .toBe('beauty');
    expect(resolveCapabilityProfile({}, 'Book a demo class for our coding course. Tuition and admission details.').vertical)
      .toBe('education');
  });

  it('explicit type is stable against knowledge from another vertical', () => {
    const capability = resolveCapabilityProfile(
      { businessType: 'Dental clinic' },
      'Dog harness and cat food. Add to cart. Free shipping. Free trial and pricing plans per user.');
    expect(capability.vertical).toBe('clinic');
    expect(capability.pet).toBe(false);
    expect(capability.trialDemo).toBe(false);
    expect(capability.shipping).toBe(false);
  });

  it('specific industry beats generic ecommerce default', () => {
    expect(resolveCapabilityProfile(
      { businessType: 'ecommerce', industry: 'SaaS' },
      'Free trial. Book a demo. Pricing plans per user.').vertical).toBe('saas');
    expect(resolveCapabilityProfile(
      { businessType: 'ecommerce', industry: 'Pet' },
      'Dog harness A$39.95. Add to cart.').vertical).toBe('pet');
  });

  it('stale platform labels in a tenant catalog are gated', () => {
    const clinic = fallbackSuggestedOptions({
      businessType: 'Dental clinic',
      cta: { label: 'Start Free Trial', link: '/signup' },
      button_catalog: [
        { label: 'Shipping & delivery' },
        { label: 'Book an appointment' },
      ],
    }).join(' ');
    expect(clinic).not.toMatch(/trial|shipping/i);
    expect(clinic).toMatch(/appointment/i);

    const school = fallbackSuggestedOptions({
      businessType: 'Education',
      button_catalog: [{ label: 'Book a Demo' }, { label: 'Book a demo class' }],
    }).join(' ');
    expect(school).not.toMatch(/Book a Demo(?! class)/);
    expect(school).toMatch(/demo class/i);
  });

  it('option gate keeps demo class and trial session out of SaaS wording', () => {
    const education = resolveCapabilityProfile({ businessType: 'Education' });
    expect(optionAllowedForCapability(education, 'Book a demo class')).toBe(true);
    expect(optionAllowedForCapability(education, 'Book a Demo')).toBe(false);
    const services = resolveCapabilityProfile({ businessType: 'Fitness' });
    expect(optionAllowedForCapability(services, 'Book a free trial session')).toBe(true);
    expect(optionAllowedForCapability(services, 'Start Free Trial')).toBe(false);
  });
});

async function ask(type: string, knowledge: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => knowledge,
    getBusinessKnowledge: () => knowledge,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: type, knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'Example', businessType: type },
  } as any);
}

describe('brain CTA and chip gating per vertical', () => {
  for (const c of VERTICAL_CASES) {
    it(`${c.vertical}: no cross-vertical CTA or chips`, async () => {
      const out: any = await ask(c.type, c.knowledge, c.question);
      const ctaText = `${out.cta?.primaryCTA || ''} ${out.cta?.label || ''} ${out.cta?.link || ''}`;
      if (c.vertical !== 'saas') {
        expect(ctaText).not.toMatch(/trial|demo|signup|pricing/i);
      }
      const chipText = (out.quickReplies || [])
        .map((qr: any) => `${qr.label} ${qr.payload}`).join(' ');
      expect(chipText).not.toMatch(c.chipMustNot);
      const options = (out.suggestedOptions || []).join(' ');
      expect(options).not.toMatch(c.chipMustNot);
    });
  }
});
