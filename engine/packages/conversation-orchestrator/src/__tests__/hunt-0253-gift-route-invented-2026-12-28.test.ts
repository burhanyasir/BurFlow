import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 0253 (2026-12-28): gift-card / voucher and gift-packing
 * declines invented a "listed gift route" — "Sending a product
 * straight to the recipient's address is the listed gift route"
 * — on tenants whose KB lists no shipping scope at all
 * (restaurant, dentist, fashion with threshold-only shipping),
 * EN and Roman Urdu. The sibling gift-wrap and direct
 * gift-shipping branches already claim the recipient-address
 * route only when a shipping scope is actually listed; these
 * two branches claimed it unconditionally. Fix: same typed
 * scope gate — route claimed (with its scope) only when
 * shipping scope is listed, otherwise honest not-listed +
 * team confirm / listed-options offer, no invented route.
 * Listed gift cards still quote their listed line.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  fashion: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.' },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.' },
  dentist: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available.' },
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed monthly, no setup fee, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. Book a demo.' },
  giftlisted: { profile: { companyName: 'Velora Fashion', businessType: 'fashion store' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nGift cards are available in EUR 25, EUR 50 and EUR 100 denominations.' },
  giftneg: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nWe do not offer gift cards.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt0253', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const INVENTED_ROUTE = /listed gift route|recipient's address is the listed|lene wale ke address par bhejna listed|listed route is to enter|Jo listed route hai/i;
const CANNED = /temporarily unavailable/i;

describe('0253 gift card/voucher: no invented listed gift route', () => {
  it('no shipping scope listed: honest not-listed, no recipient route claim (EN+RU, chip+typed)', async () => {
    const cases: [string, string][] = [
      ['restaurant', 'Do you sell gift cards?'],
      ['restaurant', 'Can I buy a gift card?'],
      ['restaurant', 'Gift cards'],
      ['restaurant', 'Gift card milta hai?'],
      ['dentist', 'Do you sell gift cards?'],
      ['fashion', 'Do you have gift vouchers?'],
      ['fashion', 'Voucher hai koi gift ke liye?'],
      ['giftneg', 'Do you sell gift cards?'],
    ];
    for (const [k, q] of cases) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(/not listed|listed nahi/i);
      expect(text, `${k}: ${q} invented route`).not.toMatch(INVENTED_ROUTE);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('gift packing, no scope: packing honesty without invented route', async () => {
    const cases: [string, string][] = [
      ['restaurant', 'Do you do special gift packing?'],
      ['fashion', 'Do you offer gift packing for the summer dress?'],
      ['dentist', 'Gift packing available hai?'],
    ];
    for (const [k, q] of cases) {
      const text = await ask(T[k], q);
      expect(text, `${k}: ${q}`).toMatch(/not listed|listed nahi/i);
      expect(text, `${k}: ${q} invented route`).not.toMatch(INVENTED_ROUTE);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);
});

describe('0253 guards: listed scope / listed card / SaaS keep passing', () => {
  it('shipping scope listed: route claimed with its scope, card still not-listed', async () => {
    const card = await ask(T.pet, 'Do you sell gift cards?');
    expect(card).toMatch(/not listed/i);
    expect(card).toMatch(/Australia/);
    const chip = await ask(T.pet, 'Gift cards');
    expect(chip).toMatch(/not listed/i);
    expect(chip).toMatch(/Australia/);
    const packing = await ask(T.pet, 'Vest gift karna hai, special packing hogi?');
    expect(packing).toMatch(/listed nahi/i);
    expect(packing).toMatch(/Australia/);
    expect(packing).toMatch(/59\.95/);
  }, 90000);

  it('listed gift card quotes its listed line; SaaS decline unchanged; direct gift shipping with scope unchanged', async () => {
    const listed = await ask(T.giftlisted, 'Do you sell gift cards?');
    expect(listed).toMatch(/EUR 25/);
    expect(listed).not.toMatch(/not listed/i);
    const saas = await ask(T.saas, 'Do you sell gift cards?');
    expect(saas).toMatch(/don't have gift cards listed|not listed/i);
    expect(saas).not.toMatch(INVENTED_ROUTE);
    const direct = await ask(T.pet, 'Can you send the cooling vest as a gift to my sister in Perth?');
    expect(direct).toMatch(/Perth|Australia/);
    expect(direct).not.toMatch(CANNED);
  }, 90000);
});
