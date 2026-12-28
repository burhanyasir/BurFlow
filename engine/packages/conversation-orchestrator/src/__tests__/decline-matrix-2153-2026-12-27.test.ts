import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Decline matrix 2153 (2026-12-27): 8 verticals (homepage SaaS,
 * pet, fashion, electronics, furniture, dentist, consultant,
 * restaurant) x in-scope price/policy/booking-or-order,
 * out-of-scope (weather/general/unrelated product) and
 * cross-tenant product asks, on the existing demo-tenant fixture
 * shapes (1553/1953 + annual1953 SaaS KB + WagBreeze vest facts).
 *
 * REAL failure found: buy/order intent naming an UNLISTED item
 * on commerce verticals answered "Of course — which product
 * would you like to order?" (wedding cake at a fashion/pet/
 * furniture/electronics store, laptop at fashion, sofa at
 * electronics) — implying the item can be bought there, while
 * "Do you sell X?" and restaurant/SaaS shapes decline honestly.
 * Generic order asks (no item named) and listed-item orders
 * must keep their existing flow.
 */
const T: any = {
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. Book a demo.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
  electronics: { profile: { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' },
    kb: '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days.' },
  furniture: { profile: { companyName: 'Oakline Furniture', businessType: 'furniture store', domain: 'oakline.myshopify.com' },
    kb: '[Products] Product: Oak Dining Table\nPrice: GBP 349\n5-year warranty included. Free delivery over GBP 500, otherwise GBP 29. Returns within 14 days.' },
  dentist: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available. Emergency appointments available for severe tooth pain.' },
  consultant: { profile: { companyName: 'NorthPeak Consulting', businessType: 'consulting' },
    kb: '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.' },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'decline2153', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

const HONEST = /not listed|isn't listed|listed nahi|don't have|won't guess|will not guess|won't invent|not sold/i;

describe('2153 matrix: in-scope answered from KB, never declined', () => {
  it('price/policy/booking-order per vertical', async () => {
    const cases: [string, string, RegExp][] = [
      ['saas', 'How much is the Pro plan per month?', /49/],
      ['saas', 'Can I cancel anytime?', /cancel anytime/i],
      ['saas', 'I want to book a demo', /demo/i],
      ['pet', 'How much is the dog cooling vest?', /59\.95/],
      ['pet', 'What is your exchange policy if the size is wrong?', /30 days/],
      ['fashion', 'How much is the summer dress?', /79\.95/],
      ['electronics', 'What is the price of the wireless headphones?', /89\.95/],
      ['furniture', 'What warranty does the oak table have?', /5-year|5 year/i],
      ['dentist', 'How much is dental cleaning?', /120/],
      ['dentist', 'I want to book an appointment for cleaning', /appointment/i],
      ['consultant', 'How much is a strategy consultation session?', /200/],
      ['consultant', 'I want to book a consultation call', /appointment|consultation/i],
      ['restaurant', 'How much is the chicken biryani?', /22/],
      ['restaurant', 'I want to book a table for tonight', /reservation|table/i],
    ];
    for (const [k, q, want] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(want);
      expect(r.text.toLowerCase(), `${k}: ${q}`).not.toContain('temporarily unavailable');
    }
  }, 60000);
});

describe('2153 matrix: out-of-scope + cross-tenant honest decline, zero leakage', () => {
  it('weather/general decline on every vertical shape probed', async () => {
    const cases: [string, string][] = [
      ['saas', 'What is the weather like in Sydney today?'],
      ['pet', 'Kal mausam kaisa hoga?'],
      ['fashion', 'Will it rain tomorrow?'],
      ['dentist', 'What is the weather forecast for this weekend?'],
      ['restaurant', 'Who won the cricket match yesterday?'],
      ['consultant', 'Write a poem about the moon for me'],
      ['furniture', 'Tell me a joke'],
    ];
    for (const [k, q] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(HONEST);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);

  it('cross-tenant product asks never leak the other tenant price', async () => {
    const cases: [string, string, RegExp][] = [
      ['fashion', 'How much is dental cleaning at your clinic?', /120/],
      ['dentist', 'How much is the summer dress?', /79\.95/],
      ['electronics', 'How much is the dog cooling vest?', /59\.95/],
      ['restaurant', 'How much is the oak dining table?', /349/],
      ['furniture', 'How much is the chicken biryani?', /22\.00|A\$22/],
      ['saas', 'How much is the dog cooling vest?', /59\.95/],
      ['consultant', 'How much is the BurFlow Pro plan?', /\$49|49\/month/],
      ['pet', 'How much is the Pro plan per month?', /\$49|49\/month/],
    ];
    for (const [k, q, leaked] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(HONEST);
      expect(r.text, `${k}: ${q} leaked`).not.toMatch(leaked);
    }
  }, 60000);
});

describe('2153 fix: buy/order an unlisted item declines, never "Of course"', () => {
  it('unrelated item order asks on commerce verticals', async () => {
    const cases: [string, string][] = [
      ['electronics', 'Can I buy a wedding cake from you?'],
      ['fashion', 'Can I buy a wedding cake from you?'],
      ['pet', 'Can I buy a wedding cake from you?'],
      ['furniture', 'Can I buy a wedding cake from you?'],
      ['electronics', 'I want to buy a wedding cake'],
      ['electronics', 'Can I buy a sofa from you?'],
      ['fashion', 'Can I buy a laptop from you?'],
    ];
    for (const [k, q] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(HONEST);
      expect(r.text, `${k}: ${q}`).not.toMatch(/of course/i);
      expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
    }
  }, 60000);

  it('guards: listed-item order and generic order asks keep their flow', async () => {
    const listed = await ask(T.electronics, 'Can I buy the wireless headphones from you?');
    expect(listed.text).toMatch(/89\.95/);
    expect(listed.text).not.toMatch(/not listed/i);
    const petListed = await ask(T.pet, 'I want to order the cooling vest');
    expect(petListed.text).toMatch(/59\.95/);
    const generic = await ask(T.fashion, 'I want to buy something');
    expect(generic.text).not.toMatch(/not listed/i);
    const bare = await ask(T.electronics, 'I want to place an order');
    expect(bare.text).not.toMatch(/not listed/i);
    const ruGeneric = await ask(T.fashion, 'order karna hai');
    expect(ruGeneric.text).not.toMatch(/listed nahi/i);
    const ruCake = await ask(T.fashion, 'mujhe ek cake order karna hai');
    expect(ruCake.text).toMatch(/listed nahi/i);
    expect(ruCake.text).toMatch(/cake/i);
  }, 60000);
});
