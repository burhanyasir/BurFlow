import { describe, it, expect } from 'vitest';
import { dynamicChips } from '../advanced-sales';
import { resolveCapabilityProfile } from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

// DEMO fixtures only (Burhan 2026-12-17 vertical demo eval): clearly
// labelled demo tenants, no real customer data. Each vertical must
// answer pricing + booking + best + vague from its own knowledge,
// decline unknown honestly, never reply empty, chips >=3, and never
// leak another vertical's wording.
export const DEMO_TENANTS = [
  {
    name: 'DEMO dentist', wantVertical: 'clinic',
    profile: { companyName: 'DEMO BrightSmile Dental', business_type: 'dental clinic', domain: 'demo-brightsmile.example' },
    kb: 'DEMO BrightSmile Dental clinic. Dental checkup $80. Dental cleaning $120. Teeth whitening $350. Dental implant consultation $60. Book an appointment Mon-Sat 9am-6pm. We accept dental insurance. Dentist and orthodontist on site.',
    pricingQ: 'How much is a dental cleaning?', pricingWant: /\$120|120/,
    bookingQ: 'I want to book an appointment', bookingWant: /appointment|name|when|time/i,
    forbid: /shipping|best sellers|start free|book a demo|pricing plans|menu|listings|courses/i,
  },
  {
    name: 'DEMO consultant', wantVertical: 'services',
    profile: { companyName: 'DEMO NorthPeak Consulting', business_type: 'consulting', domain: 'demo-northpeak.example' },
    kb: 'DEMO NorthPeak Consulting. Business strategy consultation $200 per session. Monthly advisory retainer $1500 per month. Book a consultation call with a consultant. Our services: strategy, operations and growth consulting for small businesses.',
    pricingQ: 'How much is a consultation session?', pricingWant: /\$200|200/,
    bookingQ: 'I want to book a consultation', bookingWant: /consultation|appointment|name|when|time/i,
    forbid: /shipping|best sellers|start free|pricing plans|menu|listings|courses|dog or a cat/i,
  },
  {
    name: 'DEMO SaaS', wantVertical: 'saas',
    profile: { companyName: 'DEMO BurFlow-like SaaS', business_type: 'saas', industry: 'SaaS', domain: 'demo-saas.example' },
    kb: 'DEMO SaaS platform. Pricing plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month. Dashboard, integrations and api. Book a demo or start free.',
    pricingQ: 'What are your pricing plans?', pricingWant: /\$49|49/,
    bookingQ: 'Can I book a demo?', bookingWant: /demo|name|when|time/i,
    forbid: /shipping|delivery|return policy|dog or a cat|appointment|menu|listings/i,
  },
  {
    name: 'DEMO ecommerce pet', wantVertical: 'pet',
    profile: { companyName: 'DEMO WagBreeze-like Pet Store', business_type: 'ecommerce', domain: 'demo-pet.myshopify.com' },
    kb: 'DEMO pet store. Dog cooling vest A$59.95. Dog cooling vest 2-pack A$99.95. Cat water fountain A$49.95. Add to cart, shop now. Free shipping Australia-wide, delivery 3-5 days. Returns and exchange within 30 days. Size chart available.',
    pricingQ: 'How much is the dog cooling vest?', pricingWant: /59\.95/,
    bookingQ: 'How do I order the cooling vest?', bookingWant: /order|cart|checkout|vest/i,
    forbid: /book a demo|start free|pricing plans|appointment|menu|listings|courses/i,
  },
  {
    name: 'DEMO restaurant', wantVertical: 'restaurant',
    profile: { companyName: 'DEMO Spice Route Restaurant', business_type: 'restaurant', domain: 'demo-spiceroute.example' },
    kb: 'DEMO Spice Route restaurant. Our menu: chicken biryani $22, beef burger $18, garden salad $14. Make a reservation or book a table. Opening hours 11am-11pm daily. Chef specials every weekend, takeaway available.',
    pricingQ: 'How much is the chicken biryani?', pricingWant: /\$22|22/,
    bookingQ: 'I want to make a reservation', bookingWant: /reservation|table|name|when|time|how many/i,
    forbid: /shipping|best sellers|start free|book a demo|pricing plans|listings|courses|dog or a cat/i,
  },
  {
    name: 'DEMO clinic', wantVertical: 'clinic',
    profile: { companyName: 'DEMO CityCare Clinic', business_type: 'clinic', domain: 'demo-citycare.example' },
    kb: 'DEMO CityCare medical clinic. General checkup $60. Physiotherapy session $90. Doctor consultation $75. Book an appointment Mon-Fri 8am-8pm. Healthcare treatment and diagnosis, insurance accepted.',
    pricingQ: 'How much is a general checkup?', pricingWant: /\$60|60/,
    bookingQ: 'I want to book an appointment', bookingWant: /appointment|name|when|time/i,
    forbid: /shipping|best sellers|start free|book a demo|pricing plans|menu|listings|courses/i,
  },
  {
    name: 'DEMO education', wantVertical: 'education',
    profile: { companyName: 'DEMO BrightPath Academy', business_type: 'education', domain: 'demo-brightpath.example' },
    kb: 'DEMO BrightPath Academy. English course fees $299. Maths course fees $249. Courses for students, classes Mon-Thu evenings. Book a counselling session for admission. Tuition and enrolment open.',
    pricingQ: 'What are the English course fees?', pricingWant: /\$299|299/,
    bookingQ: 'I want to book a counselling session', bookingWant: /counselling|session|name|when|time/i,
    forbid: /shipping|best sellers|start free|book a demo|pricing plans|menu|listings|dog or a cat/i,
  },
  {
    name: 'DEMO real estate', wantVertical: 'real-estate',
    profile: { companyName: 'DEMO Harbour Homes Realty', business_type: 'real estate', domain: 'demo-harbourhomes.example' },
    kb: 'DEMO Harbour Homes real estate. Listings: 2-bedroom apartment rent $1800 per month, 3-bedroom townhouse for sale $650000. Schedule a viewing. Areas covered: Sydney inner west. Property rentals and lease terms available.',
    pricingQ: 'What is the rent for the 2-bedroom apartment?', pricingWant: /1800|1,800/,
    bookingQ: 'I want to schedule a viewing', bookingWant: /viewing|name|when|time/i,
    forbid: /shipping|best sellers|start free|book a demo|pricing plans|menu|courses|dog or a cat/i,
  },
] as const;

function brainAsk(profile: any, kb: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
    tenantId: 'demo', knowledgeBaseProvider: provider, businessProfile: profile,
  } as any);
}

describe('DEMO per-vertical eval 1726', () => {
  for (const t of DEMO_TENANTS) {
    it(`${t.name}: pricing/booking/best/vague/unknown/chips`, async () => {
      const cap = resolveCapabilityProfile(t.profile as any, t.kb);
      const asks: Array<[string, string]> = [
        ['pricing', t.pricingQ],
        ['booking', t.bookingQ],
        ['best', 'What is your best product?'],
        ['vague', 'What do you recommend?'],
        ['unknown', 'Do you offer helicopter tours?'],
      ];
      const out: Record<string, string> = {};
      for (const [kind, q] of asks) {
        const r: any = await brainAsk(t.profile, t.kb, q);
        out[kind] = String(r.responseText || '');
        // eslint-disable-next-line no-console
        console.log(`\n[${t.name} vertical=${cap.vertical}] ${kind} Q: ${q}\n  A: ${out[kind]}\n  chips: ${(r.suggestedOptions || []).join(' | ')} :: ${(r.quickReplies || []).map((c: any) => c.label).join(' | ')}`);
        expect(out[kind].trim().length, `${kind} never empty`).toBeGreaterThan(10);
        expect(out[kind], `${kind} no cross-vertical leak`).not.toMatch(t.forbid);
      }
      expect(cap.vertical).toBe(t.wantVertical);
      expect(out.pricing).toMatch(t.pricingWant);
      expect(out.booking).toMatch(t.bookingWant);
      // Vague/best must clarify per vertical, never decline or
      // store-shop a restaurant/clinic visitor.
      expect(out.vague).not.toMatch(/don't have that|won't guess/i);
      expect(out.best).not.toMatch(/shopping for|any size/i);
      if (t.name === 'DEMO restaurant') expect(out.best).toMatch(/menu|dish/i);
      if (t.name === 'DEMO ecommerce pet') expect(out.vague).toMatch(/dog or a cat/i);
      expect(out.unknown).toMatch(/don't have|do not have|not.*listed|can't|cannot|no information|connect you|team/i);
      expect(out.unknown).not.toMatch(/helicopter tours? (are|is|cost)|\$\d/i);
      const chips = dynamicChips({ message: t.pricingQ, history: [], language: 'en', capability: cap as any });
      console.log(`[${t.name}] dynamicChips: ${chips.map((c) => c.label).join(' | ')}`);
      expect(chips.length).toBeGreaterThanOrEqual(3);
      expect(chips.map((c) => `${c.label} ${c.payload}`).join(' ')).not.toMatch(t.forbid);
      expect(cap.starters.length).toBeGreaterThanOrEqual(3);
    });
  }
});
