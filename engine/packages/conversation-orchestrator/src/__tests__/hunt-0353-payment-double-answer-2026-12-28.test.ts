import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 0353 (2026-12-28): payment-method asks double-answered.
 * The primary payment handler answered correctly (listed
 * options quoted, or honest not-listed), then the service-scope
 * coverage guard treated the payment facet as an unlisted
 * service and appended a contradictory tail — "payment methods
 * is not in the listed details here… Listed features here
 * are: …" (SaaS, pet, restaurant, dentist, fashion; EN typed,
 * Roman Urdu card ask) — or a duplicate confirmation ("Yes —
 * paypal is listed here: …" under the same listed options), or
 * a useless steer ("Listed services here are: Products.").
 * "Do you accept credit cards?" even declined outright although
 * Visa/Mastercard were listed. Payment is a typed facet with
 * its own handler, never a service-scope ask: when every scope
 * word is payment-facet and the answer already addresses
 * payment, the guard is covered; as backstop its segment quotes
 * the listed payment line (card/method synonyms) instead of
 * denying beside it. Unlisted instruments stay honest, listed
 * methods quote exactly, real service-scope asks keep the steer.
 */
const T: any = {
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed monthly, no setup fee, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. [Payments] We accept Visa, Mastercard and PayPal. Book a demo.' },
  saas2: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Starter $29/month, Pro $49/month. [Features] AI sales agent for websites, lead capture, analytics dashboard. Payment methods accepted: Visa and Mastercard.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  petpay: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept Visa, Mastercard and PayPal at checkout.' },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.' },
  dentist: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available. We accept Visa and Mastercard.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0353', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const TAIL = /is not in the listed details here|Listed (features|services) here are|listed (features|services) ye hain|Yes — (paypal|payment methods) is listed here|temporarily unavailable/i;
const count = (s: string, sub: string) => s.split(sub).length - 1;

describe('0353 payment asks: one answer, no scope tail', () => {
  it('listed methods quote exactly once, no contradictory tail (SaaS/pet/dentist, EN+RU)', async () => {
    const saas = await ask(T.saas, 'What payment methods do you accept?');
    expect(saas).toContain('Visa, Mastercard and PayPal');
    expect(count(saas, 'We accept Visa')).toBe(1);
    expect(saas).not.toMatch(TAIL);
    const paypal = await ask(T.saas, 'Do you accept PayPal?');
    expect(paypal).toContain('PayPal');
    expect(count(paypal, 'We accept Visa')).toBe(1);
    expect(paypal).not.toMatch(TAIL);
    const cards = await ask(T.saas, 'Do you accept credit cards?');
    expect(cards).toContain('Visa');
    expect(cards).not.toMatch(/cannot promise/i);
    expect(cards).not.toMatch(TAIL);
    const ru = await ask(T.saas, 'Card se payment kar sakte hain?');
    expect(ru).not.toMatch(TAIL);
    const petpay = await ask(T.petpay, 'What payment methods do you accept?');
    expect(petpay).toContain('Visa, Mastercard and PayPal');
    expect(count(petpay, 'We accept Visa')).toBe(1);
    expect(petpay).not.toMatch(TAIL);
    const dentist = await ask(T.dentist, 'What payment methods do you accept?');
    expect(dentist).toContain('Visa and Mastercard');
    expect(dentist).not.toMatch(TAIL);
    const saas2 = await ask(T.saas2, 'What payment methods do you accept?');
    expect(saas2).toContain('Visa and Mastercard');
    expect(count(saas2, 'Payment methods accepted')).toBe(1);
    expect(saas2).not.toMatch(TAIL);
  }, 90000);

  it('unlisted payment stays honest once, no steer tail (pet/restaurant/fashion/dentist/SaaS)', async () => {
    const cases: [string, string][] = [
      ['pet', 'What payment methods do you accept?'],
      ['pet', 'Do you accept PayPal?'],
      ['restaurant', 'What payment methods do you accept?'],
      ['restaurant', 'Do you accept cash?'],
      ['fashion', 'What payment methods do you accept?'],
      ['dentist', 'Do you accept PayPal?'],
      ['saas', 'Do you accept Bitcoin?'],
      ['pet', 'Card se payment kar sakte hain?'],
    ];
    for (const [k, q] of cases) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(/not listed|listed nahi/i);
      expect(text, `${k}: ${q} tail`).not.toMatch(TAIL);
    }
    const saas2 = await ask(T.saas2, 'Do you accept PayPal?');
    expect(saas2).toMatch(/not listed/i);
    expect(saas2).toContain('Visa and Mastercard');
    expect(saas2).not.toMatch(TAIL);
  }, 90000);
});

describe('0353 guards: chip/RU clean shapes and real service scope unchanged', () => {
  it('chip + Roman Urdu payment asks stay single-answer', async () => {
    const chip = await ask(T.saas, 'Payment methods');
    expect(chip).toContain('Visa, Mastercard and PayPal');
    expect(chip).not.toMatch(TAIL);
    const ru = await ask(T.pet, 'Payment methods kya hain?');
    expect(ru).toMatch(/listed nahi/i);
    expect(ru).not.toMatch(TAIL);
  }, 90000);

  it('real service-scope ask keeps honest + listed-features steer, no section bleed', async () => {
    const tax = await ask(T.saas, 'Do you do tax filing?');
    expect(tax).toMatch(/tax filing is not in the listed details/i);
    expect(tax).toMatch(/Listed features here are: AI sales agent/);
    expect(tax).not.toContain('[Payments]');
    expect(tax).not.toMatch(/temporarily unavailable/i);
  }, 90000);
});
