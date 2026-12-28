import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 1153 BRAIN (2026-12-28): two named residuals from
 * hunt-1053.
 * 1. Invoice+method compound ask: whichever handler claimed
 *    the turn first (everyday invoice early-return, COD
 *    handler, paymentMethodReply invoiceAsk early-return)
 *    answered its own facet and dropped the other half —
 *    card/COD/provider/bank/phone beside invoice, or the
 *    invoice beside COD. Both halves must be answered from
 *    this tenant's own KB: listed line quoted, else a
 *    facet-named honest, never invented.
 * 2. EN compound payment answer appended an irrelevant
 *    service-scope tail ("paypal stripe is not in the
 *    listed details here… Listed services here are: Dog
 *    Cooling Vest.") because the scope guard's payment-facet
 *    vocabulary missed provider names (Stripe, Whop,
 *    Easypaisa, JazzCash, Afterpay, Klarna…). Payment is a
 *    typed facet with its own handler, never a service-scope
 *    ask; a real service half (tax filing) keeps its steer.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  petpay: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept Visa, Mastercard and PayPal at checkout.' },
  petstripe: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Payments are processed through Stripe at checkout.' },
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed through Whop, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. Book a demo.' },
  salon: { profile: { companyName: 'Glow Salon', businessType: 'salon' },
    kb: '[Services] Service: Haircut\nPrice: AUD 45\nService: Hair Colour\nPrice: AUD 90\nA tax invoice is provided after payment. We accept Visa and Mastercard. Book an appointment.' },
  dentist: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available. We accept Visa and Mastercard.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt1153', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const TAIL = /is not in the listed details here|Listed (features|services) here are|listed (features|services) ye hain|temporarily unavailable/i;

describe('1153 invoice+method compound: both halves answered', () => {
  it('method half beside invoice (pet RU card, pet EN Stripe, SaaS RU PayPal, dentist RU bank)', async () => {
    const pet = await ask(T.pet, 'Invoice milega kya, aur card se payment ho jayegi?');
    expect(pet).toMatch(/invoice/i);
    expect(pet).toMatch(/card[^.]*listed nahi|card se payment yahan listed nahi/i);
    expect(pet).not.toMatch(TAIL);

    const petpay = await ask(T.petpay, 'Will I get an invoice, and do you accept Stripe?');
    expect(petpay).toMatch(/invoice/i);
    expect(petpay).toMatch(/stripe[^.]*not listed/i);
    expect(petpay).not.toMatch(TAIL);

    const saas = await ask(T.saas, 'Payment ke baad invoice milega, aur PayPal se payment ho jayegi kya?');
    expect(saas).toMatch(/invoice/i);
    expect(saas).toMatch(/paypal[^.]*listed nahi/i);
    expect(saas).not.toMatch(TAIL);

    const dentist = await ask(T.dentist, 'Invoice milega kya aur bank transfer se payment kar sakte hain?');
    expect(dentist).toMatch(/invoice/i);
    expect(dentist).toMatch(/bank transfer[^.]*listed nahi/i);
    expect(dentist).not.toMatch(TAIL);
  }, 90000);

  it('invoice half beside COD, and COD+phone beside invoice (salon EN, pet RU)', async () => {
    const salon = await ask(T.salon, 'Do you provide a tax invoice after payment, and is cash on delivery available?');
    expect(salon).toMatch(/tax invoice is provided after payment/i);
    expect(salon).toMatch(/cash on delivery[^.]*not listed/i);
    expect(salon).not.toMatch(TAIL);
    expect(salon).not.toMatch(/Hair Colour is listed/i);

    const pet = await ask(T.pet, 'Cash on delivery available hai, invoice bhi milega kya aur apka phone number kia hai?');
    expect(pet).toMatch(/invoice/i);
    expect(pet).toMatch(/cash on delivery[^.]*listed nahi/i);
    expect(pet).toMatch(/phone number[^.]*listed nahi/i);
    expect(pet).not.toMatch(TAIL);
  }, 90000);
});

describe('1153 EN compound payment: no service-scope tail', () => {
  it('provider compounds answer payment only (pet/SaaS/dentist/salon)', async () => {
    const cases: [string, string][] = [
      ['petpay', 'Do you accept PayPal or Stripe?'],
      ['petstripe', 'Do you accept PayPal or Stripe?'],
      ['saas', 'Do you accept Stripe or Whop?'],
      ['dentist', 'Do you accept Easypaisa or JazzCash?'],
      ['salon', 'Do you accept Afterpay or Klarna?'],
      ['pet', 'Do you accept card or bank transfer?'],
    ];
    for (const [k, q] of cases) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(/payment|paypal|stripe|whop|easypaisa|afterpay|bank transfer/i);
      expect(text, `${k}: ${q} tail`).not.toMatch(TAIL);
    }
  }, 90000);
});

describe('1153 guards: single asks and real service scope unchanged', () => {
  it('single invoice asks stay single-answer; tax filing keeps its steer', async () => {
    const pet = await ask(T.pet, 'Invoice milega kya?');
    expect(pet).toMatch(/invoice/i);
    expect(pet).not.toMatch(TAIL);

    const salon = await ask(T.salon, 'Do you provide a tax invoice after payment?');
    expect(salon).toMatch(/tax invoice is provided after payment/i);
    expect(salon).not.toMatch(TAIL);

    const tax = await ask(T.saas, 'Do you accept PayPal and do you do tax filing?');
    expect(tax).toMatch(/paypal/i);
    expect(tax).toMatch(/tax filing is not in the listed details/i);
    expect(tax).toMatch(/Listed features here are: AI sales agent/);
  }, 90000);
});
