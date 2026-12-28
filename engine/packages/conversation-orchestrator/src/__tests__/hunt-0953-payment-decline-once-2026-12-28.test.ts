import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 0953 (2026-12-28): payment honest-decline stated twice.
 * Hunt-0353/0753/0832 residual (a): on a tenant whose KB lists
 * no payment method at all (WagBreeze-shaped pet fixture: vest
 * AUD 59.95, free shipping, no payment line), "Card se payment
 * kar sakte hain?" answered "Payment methods yahan listed nahi
 * hain, is liye main andaza nahi lagaunga. Card se payment
 * yahan listed nahi hai, is liye main card ka wada nahi kar
 * sakta. …" — the generic lead and the named-method bit are
 * the same decline said twice. Same class EN, and for a named
 * provider (PayPal) / bank transfer with nothing listed.
 * Fix class: when a specific named method is asked and no
 * method is listed, the specific honest decline stands alone
 * (plus checkout/team steer); the generic lead is only for a
 * generic payment-methods ask. Distinct named methods (COD +
 * card, provider + card) each keep their own named decline,
 * listed methods still affirm/quote from KB, and a listed
 * other method still rides beside the card decline.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  petpay: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept Visa, Mastercard and PayPal at checkout.' },
  petpaypal: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept PayPal at checkout.' },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
  dentist: { profile: { companyName: 'BrightSmile', businessType: 'dentist' },
    kb: '[Services] Service: Teeth Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0953', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const declines = (s: string) => (s.match(/listed nahi|not listed/gi) || []).length;
const CANNED = /temporarily unavailable/i;

describe('0953 named payment method, nothing listed: decline once', () => {
  it('pet RU card ask: card decline once, no generic lead, steer kept', async () => {
    const text = await ask(T.pet, 'Card se payment kar sakte hain?');
    console.log(`PROBE pet RU card => ${text}`);
    expect(text).toMatch(/Card se payment yahan listed nahi hai/);
    expect(text).not.toMatch(/Payment methods yahan listed nahi/);
    expect(declines(text)).toBe(1);
    expect(text).toMatch(/Checkout par|team se connect/);
    expect(text).not.toMatch(CANNED);
  }, 90000);

  it('EN card / provider / bank asks across verticals: specific decline once', async () => {
    const cases: [string, string, RegExp][] = [
      ['restaurant', 'Do you accept card?', /Card payment is not listed here/],
      ['fashion', 'Do you accept PayPal?', /PayPal.*not listed/i],
      ['dentist', 'Can I pay by bank transfer?', /Bank Transfer is not listed here/i],
      ['pet', 'PayPal se payment kar sakte hain?', /PayPal se payment yahan listed nahi hai/i],
    ];
    for (const [k, q, want] of cases) {
      const text = await ask(T[k], q);
      console.log(`PROBE ${k} ${q} => ${text}`);
      expect(text, `${k}: ${q}`).toMatch(want);
      expect(text, `${k}: ${q} generic lead`).not.toMatch(/Payment methods (yahan listed nahi|are not listed)/);
      expect(declines(text), `${k}: ${q} decline count`).toBe(1);
      expect(text, `${k}: ${q} dangling also`).not.toMatch(/^(Bank transfer (bhi|is not listed here either))/);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);
});

describe('0953 guards: generic / distinct / listed shapes unchanged', () => {
  it('generic payment-methods ask keeps the generic decline, once', async () => {
    const en = await ask(T.pet, 'What payment methods do you accept?');
    expect(en).toMatch(/Payment methods are not listed/);
    expect(declines(en)).toBe(1);
    const ru = await ask(T.pet, 'Payment methods kya hain?');
    expect(ru).toMatch(/Payment methods yahan listed nahi hain/);
    expect(declines(ru)).toBe(1);
  }, 90000);

  it('distinct named methods each keep their own decline, no generic lead', async () => {
    const codCard = await ask(T.pet, 'Cash on delivery available hai ya card hi chalega?');
    console.log(`PROBE cod+card => ${codCard}`);
    expect(codCard).toMatch(/Cash on delivery yahan listed nahi hai/);
    expect(codCard).toMatch(/Card se payment yahan listed nahi hai/);
    expect(codCard).not.toMatch(/Payment methods yahan listed nahi/);
    expect(declines(codCard)).toBe(2);
  }, 90000);

  it('listed card affirms from KB; listed other method rides beside card decline', async () => {
    const listed = await ask(T.petpay, 'Card se payment kar sakte hain?');
    expect(listed).toContain('Visa, Mastercard and PayPal');
    expect(declines(listed)).toBe(0);
    const partial = await ask(T.petpaypal, 'Card se payment kar sakte hain?');
    console.log(`PROBE paypal-listed card ask => ${partial}`);
    expect(partial).toMatch(/Card se payment yahan listed nahi hai/);
    expect(partial).toContain('PayPal');
    expect(declines(partial)).toBe(1);
  }, 90000);
});
