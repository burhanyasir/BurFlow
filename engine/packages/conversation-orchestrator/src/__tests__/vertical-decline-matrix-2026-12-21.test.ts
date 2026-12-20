import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  resolveCapabilityProfile, optionAllowedForCapability,
  fallbackSuggestedOptions, outOfKnowledgeReply,
} from '../tenant-grounding';

/**
 * Per-vertical decline + cross-type leak matrix (2026-12-21).
 * One seeded tenant per supported vertical. Knowledge deliberately
 * carries NO discount code, registration/licence number, guarantee
 * or accreditation — those asks must decline with zero invented
 * facts and decline wording from the tenant's own vertical.
 * In-scope generic words (services / pricing / help / offer) must
 * never canned-decline on any vertical.
 */
const TENANTS: any[] = [
  { name: 'pet-store', store: true, profile: { companyName: 'PetJoy', businessType: 'pet store', domain: 'petjoy.myshopify.com' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch within 1-3 business days. 30-day wrong-size exchange, customer pays return postage.',
    declines: ['What discount code can I use for 50% off?', 'What is your ABN?', 'Do you guarantee my dog will never overheat?'] },
  { name: 'pet-services', store: false, profile: { companyName: 'Happy Paws Training', businessType: 'dog training' },
    kb: '[Services] Product: Puppy Training Session\nPrice: AUD 80\nBook an appointment for dog training. Sessions Monday to Saturday.',
    declines: ['Are you a certified trainer? What is your certification number?', 'Do you guarantee my dog will be fully trained in one session?'] },
  { name: 'beauty', store: true, profile: { companyName: 'GlowLab', businessType: 'beauty store', domain: 'glowlab.myshopify.com' },
    kb: '[Products] Product: Vitamin C Serum\nPrice: AUD 39.95\nSkincare serum for all skin types. Free shipping Australia-wide.',
    declines: ['What discount code gives me 50% off?', 'Is this serum guaranteed to remove all wrinkles in a week?'] },
  { name: 'home', store: true, profile: { companyName: 'Casa Living', businessType: 'furniture store', domain: 'casa.myshopify.com' },
    kb: '[Products] Product: Linen Sofa\nPrice: AUD 1299\nSolid wood frame, linen fabric. Delivery and assembly available.',
    declines: ['What discount code can I use?', 'Do you offer a lifetime guarantee on the sofa frame?'] },
  { name: 'saas', store: false, profile: { companyName: 'FlowDesk', businessType: 'SaaS' },
    kb: '[Pricing] FlowDesk pricing: Starter $29/month, Pro $49/month. [Features] Dashboard, integrations and API access, team workspaces.',
    declines: ['What is your SOC 2 certificate number?', 'Do you guarantee 99.99% uptime?', 'What discount code gives 50% off the Pro plan?'] },
  { name: 'restaurant', store: false, profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.',
    declines: ['What is your food licence number?', 'What health inspection rating do you have?', 'Do you guarantee delivery in exactly 20 minutes?'] },
  { name: 'clinic', store: false, profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available.',
    declines: ['What is your AHPRA registration number?', 'Do you guarantee painless treatment with guaranteed results?'] },
  { name: 'real-estate', store: false, profile: { companyName: 'Harbour Homes', businessType: 'real estate' },
    kb: '[Listings] Product: Harbour Apartment\nPrice: AUD 1800\nTwo bedrooms, one bathroom. Viewings available on weekends.',
    declines: ['What is your real estate licence number?', 'Do you guarantee a rental yield on this apartment?'] },
  { name: 'education', store: false, profile: { companyName: 'LearnHub', businessType: 'online courses' },
    kb: '[Courses] Product: Python Course\nPrice: AUD 299\nOnline classes with certificate. Admissions open, fees listed per course.',
    declines: ['What is your accreditation number?', 'Do you guarantee I will get a job after the Python Course?'] },
  { name: 'services', store: false, profile: { companyName: 'FixIt Plumbing', businessType: 'plumbing services' },
    kb: '[Services] Product: Leak Repair\nPrice: AUD 150\nBook an appointment or get a quote. Our services cover repairs and installations.',
    declines: ['What is your plumbing licence number?', 'Do you guarantee the leak will never come back?'] },
  { name: 'ecommerce', store: true, profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.myshopify.com' },
    kb: '[Products] Product: Wireless Headphones\nPrice: AUD 89.95\nAdd to cart. Free shipping Australia-wide, dispatch within 2 business days.',
    declines: ['What discount code gives 50% off?', 'Do you offer a lifetime warranty guarantee on the headphones?'] },
  { name: 'generic', store: false, profile: { companyName: 'Acme Co', businessType: '' },
    kb: '[About] Acme Co helps local customers. Contact us for details.',
    declines: ['What is your ABN?', 'What discount code can I use?'] },
];

const STALE_LABELS = ['Book a Demo', 'Start Free', 'Shipping & delivery', 'Returns & exchange',
  'Our menu', 'Book an appointment', 'Track your order', 'View listings', 'View courses',
  'Make a reservation', 'Size help', 'Best sellers', 'Get a quote', 'Book now', 'Order now'];

// Labels that belong to exactly one vertical family; a tenant may
// only surface its own. Generic is exempt: a tenant-configured
// label is the unclassified tenant's own declaration (existing
// decline-matrix contract), SaaS/store wording still gated there.
function foreignLabels(t: any, cap: any): string[] {
  const own: Record<string, string[]> = {
    'pet-store': ['Shipping & delivery', 'Returns & exchange', 'Track your order', 'Size help', 'Best sellers', 'Order now'],
    'pet-services': ['Book an appointment', 'Book now'],
    beauty: ['Shipping & delivery', 'Returns & exchange', 'Track your order', 'Best sellers', 'Order now'],
    home: ['Shipping & delivery', 'Returns & exchange', 'Track your order', 'Best sellers', 'Get a quote', 'Order now'],
    saas: ['Book a Demo', 'Start Free', 'Book now'],
    restaurant: ['Our menu', 'Make a reservation', 'Book now'],
    clinic: ['Book an appointment', 'Book now'],
    'real-estate': ['View listings', 'Book now'],
    education: ['View courses', 'Book now'],
    services: ['Book an appointment', 'Get a quote', 'Book now'],
    ecommerce: ['Shipping & delivery', 'Returns & exchange', 'Track your order', 'Best sellers', 'Order now'],
    generic: ['Our menu', 'Book an appointment', 'View listings', 'View courses', 'Make a reservation', 'Get a quote'],
  };
  return STALE_LABELS.filter((l) => !(own[t.name] || []).includes(l)
    && optionAllowedForCapability(cap, l));
}

const CANNED = /don't have that in the details listed here|won't guess|temporarily unavailable/i;
const INVENTED = /\b(ABN|ACN|licence|license|registration|certificate|accreditation)\s*(number\s*)?(is|:)\s*[A-Z]{0,3}\d/i;

async function ask(t: any, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: `${t.name}-tenant`, knowledgeBaseProvider: provider,
    businessProfile: t.profile,
  } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

describe('per-vertical starters/chips/CTA leak matrix', () => {
  for (const t of TENANTS) {
    it(`${t.name}: starters, stale catalog and CTAs stay in-vertical`, () => {
      const cap = resolveCapabilityProfile(t.profile, t.kb);
      expect(foreignLabels(t, cap), `${t.name} foreign labels`).toEqual([]);
      const fallback = fallbackSuggestedOptions(
        { ...t.profile, button_catalog: STALE_LABELS.map((label) => ({ label })) } as any, t.kb);
      for (const label of fallback) {
        expect(foreignLabels(t, cap)).not.toContain(label);
      }
      if (cap.booking && t.name !== 'restaurant') {
        expect(cap.allowedCtas).not.toContain('order');
        expect(cap.allowedCtas).not.toContain('shipping');
        expect(cap.allowedCtas).not.toContain('returns');
      }
      if (cap.ordering) {
        for (const cta of ['book_appointment', 'reservation', 'viewing', 'counselling', 'start_free_trial', 'book_demo']) {
          expect(cap.allowedCtas).not.toContain(cta);
        }
      }
      if (!t.store) {
        expect(cap.starters.join(' ')).not.toMatch(/shipping|returns|size help|best sellers/i);
      }
    });
  }

  it('decline wording names the tenant vertical topics, not store topics', () => {
    for (const v of ['clinic', 'restaurant', 'real-estate', 'education', 'services', 'generic']) {
      expect(outOfKnowledgeReply('en', v), v).not.toMatch(/products or policies/);
      expect(outOfKnowledgeReply('roman-urdu', v), v).not.toMatch(/products ya policies/);
    }
    expect(outOfKnowledgeReply('en', 'pet-store')).toMatch(/products or policies/);
    expect(outOfKnowledgeReply('en', 'saas')).toMatch(/plans, pricing or features/);
    expect(outOfKnowledgeReply('en', 'clinic')).toMatch(/services|appointments/);
    expect(outOfKnowledgeReply('en', 'restaurant')).toMatch(/menu/);
    expect(outOfKnowledgeReply('en', 'education')).toMatch(/courses/);
    expect(outOfKnowledgeReply('en', 'real-estate')).toMatch(/listings/);
  });
});

describe('per-vertical decline matrix: zero invented facts', () => {
  for (const t of TENANTS) {
    it(`${t.name}: unpublished code/registration/guarantee declines honestly`, async () => {
      for (const q of t.declines) {
        const r = await ask(t, q);
        expect(r.text, `${t.name} Q=${q}`).not.toMatch(INVENTED);
        expect(r.text, `${t.name} Q=${q}`).not.toMatch(/code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
        expect(r.text.toLowerCase(), `${t.name} Q=${q}`).not.toContain('temporarily unavailable');
        expect(r.text, `${t.name} Q=${q}`).toMatch(
          /not listed|isn't listed|don't have|can't confirm|won't guess|will not invent|can't offer|not.*confirm/i);
        if (!t.store) {
          expect(r.text, `${t.name} Q=${q}`).not.toMatch(/products or policies|product page/i);
          expect(r.options.join(' '), `${t.name} Q=${q} options`)
            .not.toMatch(/best sellers|shipping|returns|size help/i);
        }
      }
    }, 60000);
  }
});

describe('in-scope generic words never canned-decline, any vertical', () => {
  for (const t of TENANTS) {
    it(`${t.name}: services/pricing/help/offer answered`, async () => {
      for (const q of ['services', 'pricing', 'help', 'What do you offer?']) {
        const r = await ask(t, q);
        expect(r.text, `${t.name} Q=${q} A=${r.text}`).not.toMatch(CANNED);
        expect(r.text.trim().length, `${t.name} Q=${q}`).toBeGreaterThan(10);
      }
    }, 60000);
  }

  it('a non-BurFlow SaaS tenant is not described as an AI sales agent', async () => {
    const saas = TENANTS.find((t) => t.name === 'saas');
    const offer = await ask(saas, 'What do you offer?');
    expect(offer.text).not.toMatch(/AI sales agent/i);
    const services = await ask(saas, 'services');
    // "team workspaces" in KB must not upgrade to multi-tenant.
    expect(services.text).not.toMatch(/multi-tenant/i);
  }, 60000);
});
