import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt 1053 (2026-12-28): compound payment ask facet drop.
 * Hunt-0953 fixed the duplicated generic decline for a single
 * named method; residual: a compound ask naming TWO methods
 * ("Card ya bank transfer se payment kar sakte hain?",
 * "PayPal ya card chalega?", two providers, wallet pays,
 * cash+card) may drop the second facet or duplicate a decline.
 * Every named facet must be answered exactly once: listed ->
 * affirm/quote from KB, unlisted -> its own honest decline,
 * never a generic lead on top, never silently dropped.
 * Shapes: pet KB with no payment listed, KBs listing exactly
 * one method (PayPal / Stripe / card / Whop), generic SaaS.
 */
const T: any = {
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
  petpaypal: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept PayPal at checkout.' },
  petstripe: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Payments are processed through Stripe at checkout.' },
  petcard: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept Visa and Mastercard at checkout.' },
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas' },
    kb: '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month. Start a free trial today.' },
  petapple: { profile: { companyName: 'WagBreeze', businessType: 'pet store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. We accept Apple Pay at checkout.' },
  saaswhop: { profile: { companyName: 'BurFlow', businessType: 'saas' },
    kb: '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month. Billing is handled through Whop. Start a free trial today.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'hunt1053', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

const declines = (s: string) => (s.match(/listed nahi|not listed/gi) || []).length;
const CANNED = /temporarily unavailable/i;
const GENERIC = /Payment methods (yahan listed nahi|are not listed)/;

describe('1053 compound payment asks, nothing listed: every facet once', () => {
  it('card+bank / provider+card / cod+provider compounds', async () => {
    const cases: [string, string, RegExp[]][] = [
      ['pet', 'Card ya bank transfer se payment kar sakte hain?',
        [/Card se payment yahan listed nahi hai/, /Bank transfer bhi yahan listed nahi hai/]],
      ['pet', 'PayPal ya card chalega?',
        [/PayPal se payment yahan listed nahi hai/, /Card se payment yahan listed nahi hai/]],
      ['pet', 'Can I pay by card or bank transfer?',
        [/Card payment is not listed here/, /Bank transfer is not listed here either/]],
      ['pet', 'Cash on delivery ya PayPal chalega?',
        [/Cash on delivery yahan listed nahi hai/, /PayPal se payment yahan listed nahi hai/]],
    ];
    for (const [k, q, wants] of cases) {
      const text = await ask(T[k], q);
      console.log(`PROBE ${k} ${q} => ${text}`);
      for (const w of wants) expect(text, `${k}: ${q}`).toMatch(w);
      expect(text, `${k}: ${q} generic`).not.toMatch(GENERIC);
      expect(declines(text), `${k}: ${q} decline count`).toBe(wants.length);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('two named providers: both facets declined by name', async () => {
    const cases: [string, string, RegExp[]][] = [
      ['pet', 'PayPal ya Stripe chalega?',
        [/PayPal se payment yahan listed nahi hai/, /Stripe se payment yahan listed nahi hai/]],
      ['pet', 'Easypaisa ya JazzCash se payment ho jayegi?',
        [/Easypaisa se payment yahan listed nahi hai/, /JazzCash se payment yahan listed nahi hai/]],
      ['saas', 'Stripe ya PayPal se payment hoti hai?',
        [/Stripe se payment yahan listed nahi hai/, /PayPal se payment yahan listed nahi hai/]],
      ['pet', 'Do you accept PayPal or Stripe?',
        [/Payment through PayPal is not listed here/, /Payment through Stripe is not listed here/]],
    ];
    for (const [k, q, wants] of cases) {
      const text = await ask(T[k], q);
      console.log(`PROBE ${k} ${q} => ${text}`);
      for (const w of wants) expect(text, `${k}: ${q}`).toMatch(w);
      expect(text, `${k}: ${q} generic`).not.toMatch(GENERIC);
      expect(declines(text), `${k}: ${q} decline count`).toBe(2);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('wallet pays and cash+card compounds keep both facets', async () => {
    const wallet = await ask(T.pet, 'Apple Pay ya Google Pay chalega?');
    console.log(`PROBE pet wallet => ${wallet}`);
    expect(wallet).toMatch(/Apple Pay[^.]*listed nahi/);
    expect(wallet).toMatch(/Google Pay[^.]*listed nahi/);
    expect(wallet).not.toMatch(GENERIC);
    expect(declines(wallet)).toBe(2);
    expect(wallet).not.toMatch(CANNED);

  }, 90000);

  it('cash+card compound keeps both facets', async () => {
    const cashCard = await ask(T.pet, 'Cash ya card chalega?');
    console.log(`PROBE pet cash+card => ${cashCard}`);
    expect(cashCard).toMatch(/Cash[^.]*listed nahi/);
    expect(cashCard).toMatch(/Card se payment yahan listed nahi hai/);
    expect(cashCard).not.toMatch(GENERIC);
    expect(declines(cashCard)).toBe(2);
    expect(cashCard).not.toMatch(CANNED);
  }, 90000);
});

describe('1053 compound asks, exactly one method listed', () => {
  it('listed facet affirms from KB, unlisted facet declines by name', async () => {
    const cases: [string, string, RegExp, RegExp, number?][] = [
      // Stripe listed, PayPal asked beside it: PayPal must decline.
      ['petstripe', 'PayPal ya Stripe chalega?', /PayPal se payment yahan listed nahi hai/, /Stripe/],
      // PayPal listed, Stripe asked beside it: Stripe must decline.
      ['petpaypal', 'PayPal ya Stripe chalega?', /Stripe se payment yahan listed nahi hai/, /PayPal/],
      // Whop billing listed on SaaS, Stripe asked beside it.
      ['saaswhop', 'Whop ya Stripe se payment hoti hai?', /Stripe se payment yahan listed nahi hai/, /Whop/],
      // Card listed, PayPal asked beside it.
      ['petcard', 'Card ya PayPal chalega?', /PayPal se payment yahan listed nahi hai/, /Visa/],
      // PayPal listed, card asked beside it.
      ['petpaypal', 'Card ya PayPal chalega?', /Card se payment yahan listed nahi hai/, /PayPal/],
      ['petapple', 'Apple Pay ya Google Pay chalega?', /Google Pay[^.]*listed nahi/, /Apple Pay/],
      // brain80 shape: PayPal+crypto beside listed Whop billing,
      // both unlisted facets decline, Whop line still quoted.
      ['saaswhop', 'PayPal ya crypto se payment ho jayegi?', /Crypto se payment yahan listed nahi hai/, /Whop/, 2],
    ];
    for (const [k, q, decline, listed, wantDeclines] of cases) {
      const text = await ask(T[k], q);
      console.log(`PROBE ${k} ${q} => ${text}`);
      expect(text, `${k}: ${q}`).toMatch(decline);
      expect(text, `${k}: ${q} listed`).toMatch(listed);
      expect(text, `${k}: ${q} generic`).not.toMatch(GENERIC);
      expect(declines(text), `${k}: ${q} decline count`).toBe(wantDeclines ?? 1);
      expect(text, `${k}: ${q} canned`).not.toMatch(CANNED);
    }
  }, 90000);

  it('guards: single named method still declines once, generic ask unchanged', async () => {
    const single = await ask(T.pet, 'PayPal chalega?');
    console.log(`PROBE pet single paypal => ${single}`);
    expect(single).toMatch(/paypal se payment yahan listed nahi hai/i);
    expect(declines(single)).toBe(1);
    const generic = await ask(T.pet, 'Payment methods kya hain?');
    expect(generic).toMatch(/Payment methods yahan listed nahi hain/);
    expect(declines(generic)).toBe(1);
    const listedBoth = await ask(T.petpaypal, 'PayPal se payment kar sakte hain?');
    expect(listedBoth).toContain('PayPal');
    expect(declines(listedBoth)).toBe(0);
  }, 90000);
});
