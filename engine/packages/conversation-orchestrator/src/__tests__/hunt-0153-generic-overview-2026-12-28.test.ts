import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 0153 (2026-12-28): generic overview asks — the first thing
 * a visitor types ("What do you do?", "Show me what you have",
 * "Tell me about your store", "What can I buy here?", RU "Aap kya
 * bechte hain?") — canned-declined on every non-SaaS vertical
 * (and SaaS for show/tell shapes) although each tenant's own
 * catalogue/services/features are listed in its KB, while the
 * noun shapes ("What products do you sell?", "What services do
 * you offer?") answered from the same KB. A generic overview ask
 * is a typed intent class: answer from THIS tenant's listed
 * records/features, per vertical, never a canned decline, never
 * another tenant's items. Named-topic asks ("tell me about your
 * return policy", "tell me about the summer dress") and
 * compounds keep their own flows.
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
    tenantId: 'hunt0153', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

const CANNED = /don't have that in the details listed here|ye tafseel mere paas yahan listed nahi hai|temporarily unavailable/i;

describe('0153 generic overview: listed offering, never canned decline', () => {
  it('what-do-you-do / show-me / tell-me-about across verticals', async () => {
    const cases: [string, string, RegExp][] = [
      ['pet', 'What do you do?', /Dog Cooling Vest|listed product/i],
      ['fashion', 'What do you do?', /Summer Dress|listed product/i],
      ['electronics', 'Show me what you have', /Wireless Headphones/],
      ['furniture', 'What have you got?', /Oak Dining Table/],
      ['dentist', 'What do you do?', /Dental Cleaning/],
      ['consultant', 'Show me what you have', /Business Strategy Consultation/],
      ['restaurant', 'What is this place?', /Chicken Biryani/],
      ['consultant', 'Describe your business', /Business Strategy Consultation/],
      ['pet', 'Tell me about your store', /Dog Cooling Vest/],
      ['dentist', 'Tell me about your clinic', /Dental Cleaning/],
      ['restaurant', 'Tell me about your restaurant', /Chicken Biryani/],
      ['saas', 'Show me what you have', /lead capture|analytics|AI sales agent/i],
      ['saas', 'Tell me about your company', /lead capture|analytics|AI sales agent/i],
      ['saas', 'What have you got?', /lead capture|analytics|AI sales agent/i],
      ['electronics', 'What else do you have?', /Wireless Headphones/],
      ['dentist', 'What treatments do you do?', /Dental Cleaning/],
    ];
    for (const [k, q, want] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(want);
      expect(r.text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('what-can-I-buy/order/book-here lists the offering, no "A here" decline', async () => {
    const cases: [string, string, RegExp][] = [
      ['fashion', 'What can I buy here?', /Summer Dress/],
      ['pet', 'What can I buy here?', /Dog Cooling Vest/],
      ['electronics', 'What can I buy here?', /Wireless Headphones/],
      ['restaurant', 'What can I order here?', /Chicken Biryani/],
      ['dentist', 'What can I book here?', /Dental Cleaning/],
    ];
    for (const [k, q, want] of cases) {
      const r = await ask(T[k], q);
      expect(r.text, `${k}: ${q}`).toMatch(want);
      expect(r.text, `${k}: ${q}`).not.toMatch(/A here is not listed/i);
      expect(r.text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('Roman Urdu overview asks answer from the same KB', async () => {
    const pet = await ask(T.pet, 'Aap kya bechte hain?');
    expect(pet.text).toMatch(/Dog Cooling Vest/);
    expect(pet.text).not.toMatch(CANNED);
    const shop = await ask(T.pet, 'Apni shop ke baray mein batao');
    expect(shop.text).toMatch(/Dog Cooling Vest/);
    expect(shop.text).not.toMatch(CANNED);
    const clinic = await ask(T.dentist, 'Apni clinic ke baray mein bata dein');
    expect(clinic.text).toMatch(/Dental Cleaning/);
    expect(clinic.text).not.toMatch(CANNED);
  }, 90000);

  it('no cross-tenant leakage in overview answers', async () => {
    const fashion = await ask(T.fashion, 'Show me what you have');
    expect(fashion.text).not.toMatch(/59\.95|Dental Cleaning|Biryani/);
    const dentist = await ask(T.dentist, 'Show me what you have');
    expect(dentist.text).not.toMatch(/79\.95|Summer Dress|59\.95/);
  }, 90000);
});

describe('0153 guards: named topic / compound / OOS keep their flows', () => {
  it('named-topic and named-product asks are not overview lists', async () => {
    const policy = await ask(T.fashion, 'Tell me about your return policy');
    expect(policy.text).toMatch(/30 days/);
    const dress = await ask(T.fashion, 'Tell me about the summer dress');
    expect(dress.text).toMatch(/79\.95/);
    expect(dress.text).not.toMatch(/in the catalogue/i);
    const returns = await ask(T.pet, 'What do you do for returns?');
    expect(returns.text).not.toMatch(/in the catalogue/i);
  }, 90000);

  it('compound price ask and OOS decline unchanged', async () => {
    const compound = await ask(T.saas, 'What do you do and how much is the Pro plan?');
    expect(compound.text).toMatch(/49/);
    const weather = await ask(T.pet, 'What is the weather like in Sydney today?');
    expect(weather.text).toMatch(/not listed|won't guess|don't have/i);
    const cake = await ask(T.fashion, 'Can I buy a wedding cake from you?');
    expect(cake.text).toMatch(/not listed/i);
    expect(cake.text).not.toMatch(/of course/i);
  }, 90000);
});
