import { describe, it, expect } from 'vitest';
import { buildQuantityAnswer, extractProductCards, parseShippingScope } from '../advanced-sales';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

// Core-per-vertical (Burhan order 2026-12-18): quantity, shipping
// scope and language fixes must be generic core, not WagBreeze
// hacks. Same code paths, six business types, chip-text and
// free-text phrasings, cross-vertical leak checks.

const VERTICALS = [
  {
    name: 'SaaS', type: 'SaaS', company: 'FlowDesk',
    kb: '[Plans] Product: Pro Plan\nPrice: 49\n[Plans] Product: Starter Plan\nPrice: 29\nFree shipping in Pakistan on hardware orders. Dispatch within 2 business days.',
    item: 'Pro Plan', single: '49', qtyAsk: 'two Pro Plans total?', qtyTotal: '98',
    chipAsk: 'How much is the Pro Plan?',
  },
  {
    name: 'clinic', type: 'Clinic', company: 'BrightCare Dental',
    kb: '[Services] Product: Dental Cleaning\nPrice: 120\n[Services] Product: Teeth Whitening\nPrice: 250\nAppointments available Monday to Saturday.',
    item: 'Dental Cleaning', single: '120', qtyAsk: 'two dental cleanings total?', qtyTotal: '240',
    chipAsk: 'How much is dental cleaning?',
  },
  {
    name: 'restaurant', type: 'Restaurant', company: 'Spice Route',
    kb: '[Menu] Product: Chicken Biryani\nPrice: 22\n[Menu] Product: Beef Burger\nPrice: 15\nFree delivery in Dubai on all orders. Delivery within 45 minutes.',
    item: 'Chicken Biryani', single: '22', qtyAsk: 'two chicken biryanis total?', qtyTotal: '44',
    chipAsk: 'How much is the chicken biryani?',
  },
  {
    name: 'education', type: 'Education', company: 'LearnHub',
    kb: '[Courses] Product: Python Course\nPrice: 299\n[Courses] Product: React Course\nPrice: 349\nOnline classes with certificate.',
    item: 'Python Course', single: '299', qtyAsk: 'two Python Courses total?', qtyTotal: '598',
    chipAsk: 'How much is the Python Course?',
  },
  {
    name: 'real estate', type: 'Real Estate', company: 'Harbour Homes',
    kb: '[Listings] Product: Harbour Apartment\nPrice: 1800\n[Listings] Product: City Studio\nPrice: 1200\nViewings available on weekends.',
    item: 'Harbour Apartment', single: '1800', qtyAsk: 'two Harbour Apartments total?', qtyTotal: '3600',
    chipAsk: 'How much is the Harbour Apartment?',
  },
  {
    name: 'pet store', type: 'E-commerce', company: 'PetJoy',
    kb: '[Products] Product: Dog Cooling Vest\nPrice: 59.95\nVariant: Single | Price: 59.95\nVariant: 2-Pack | Price: 99.95\nFree shipping Australia-wide. Dispatch within 1-3 business days.',
    item: 'Dog Cooling Vest', single: '59.95', qtyAsk: 'two vests total?', qtyTotal: '99.95',
    chipAsk: 'How much is the cooling vest?',
  },
];

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(v: typeof VERTICALS[number], message: string) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: `${v.name}-tenant`, knowledgeBaseProvider: provider(v.kb),
    businessProfile: { companyName: v.company, businessType: v.type },
  } as any);
  return out.responseText as string;
}

describe('core per-vertical: quantity + price, chip and free-text', () => {
  for (const v of VERTICALS) {
    it(`${v.name}: quantity total from its own KB`, () => {
      const cards = extractProductCards(v.kb, 8);
      const a = buildQuantityAnswer(v.qtyAsk, cards, 'en', []);
      expect(a, `${v.name} cards=${JSON.stringify(cards)}`).toBeTruthy();
      expect(a).toContain(v.qtyTotal);
    });
    it(`${v.name}: chip-text price ask answers from its own KB`, async () => {
      const a = await ask(v, v.chipAsk);
      expect(a).toContain(v.single);
      expect(a.toLowerCase()).not.toContain('temporarily unavailable');
    });
    it(`${v.name}: free-text quantity ask answers, no unavailable`, async () => {
      const a = await ask(v, v.qtyAsk);
      expect(a).toContain(v.qtyTotal);
      expect(a.toLowerCase()).not.toContain('temporarily unavailable');
    });
  }
});

describe('core shipping scope: parsed from tenant KB, no hardcoded country', () => {
  it('parseShippingScope reads any region', () => {
    expect(parseShippingScope('Free shipping Australia-wide.')).toBe('Australia');
    expect(parseShippingScope('Free shipping in Pakistan on all orders.')).toBe('Pakistan');
    expect(parseShippingScope('Free delivery across the UAE.')).toBe('UAE');
    expect(parseShippingScope('We deliver in London.')).toBe('London');
  });
  it('Pakistan-scoped store: Karachi in scope, Sydney declined', () => {
    const kb = '[Shipping] Free shipping in Pakistan on all orders. Dispatch within 2 business days. Delivery is 3-5 days after dispatch.';
    const karachi = buildGroundedExtractiveAnswer('Do you deliver to Karachi?', kb)!;
    expect(karachi).not.toMatch(/can't promise|not listed/i);
    const sydney = buildGroundedExtractiveAnswer('Do you deliver to Sydney?', kb)!;
    expect(sydney).toMatch(/Pakistan only/i);
    expect(sydney).toMatch(/Sydney/);
  });
  it('UAE-scoped store: Dubai in scope, Karachi declined (Roman Urdu)', () => {
    const kb = '[Shipping] Free delivery in Dubai on all orders. Delivery within 45 minutes.';
    const dubai = buildGroundedExtractiveAnswer('Dubai tak delivery hai?', kb, 'roman-urdu')!;
    expect(dubai).not.toMatch(/listed nahi/i);
    const karachi = buildGroundedExtractiveAnswer('Karachi tak delivery hai?', kb, 'roman-urdu')!;
    expect(karachi).toMatch(/sirf Dubai/i);
  });
  it('Australia-scoped store still declines Karachi, accepts Sydney', () => {
    const kb = '[Shipping] Free shipping Australia-wide. Dispatch within 1-3 business days.';
    expect(buildGroundedExtractiveAnswer('Karachi tak delivery hai?', kb, 'roman-urdu'))
      .toMatch(/sirf Australia/i);
    expect(buildGroundedExtractiveAnswer('Sydney tak delivery hai?', kb, 'roman-urdu'))
      .not.toMatch(/listed nahi/i);
  });
});

describe('core cross-vertical leak check', () => {
  it('clinic KB never quotes pet-store vest price', async () => {
    const clinic = VERTICALS[1];
    const a = await ask(clinic, 'two vests total?');
    expect(a).not.toContain('99.95');
    expect(a).not.toContain('59.95');
  });
  it('SaaS KB never quotes clinic cleaning price', async () => {
    const saas = VERTICALS[0];
    const a = await ask(saas, 'two dental cleanings total?');
    expect(a).not.toContain('240');
  });
  it('restaurant KB never quotes SaaS plan price', async () => {
    const rest = VERTICALS[2];
    const a = await ask(rest, 'two Pro Plans total?');
    expect(a).not.toContain('98');
  });
});
