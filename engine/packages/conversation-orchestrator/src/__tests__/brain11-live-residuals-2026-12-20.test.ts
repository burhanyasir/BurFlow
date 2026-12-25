import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { languageSupportReply } from '../advanced-sales';

/**
 * Brain11 — live residuals on b921bd9 not fixed by Brain9/10
 * (2026-12-20): "what languages does it support?" canned decline,
 * PKR price card "Rs 2999.00" rejected by the grounding verifier
 * against KB "PKR 2999", typo "shiping kitne din mein ayegi
 * australia" decline, XXL size-existence never corrected,
 * competitor Roman Urdu misroute. Generic / capability-driven,
 * chip+typed parity, decline last, nothing invented.
 */
const STORE_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: L / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XL / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping Policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Payment — WagBreeze Australia] We accept Visa, Mastercard and PayPal at checkout.',
].join('\n\n');
const SAAS_KB = [
  '[Pricing — BurFlow] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month. Start free, no credit card required.',
  '[Features — BurFlow] Lead capture, analytics dashboard, booking, REST API.',
].join('\n\n');
const PKR_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nVariant: M / Single | Price: PKR 2999',
  '[Chiffon Dupatta] Product: Chiffon Dupatta\nPrice: PKR 1499\nVariant: Default | Price: PKR 1499',
  '[Shipping Policy] Shipping is free Pakistan-wide. We accept bank transfer and cash on delivery.',
].join('\n\n');
const INR_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: INR 1299\nVariant: M / Single | Price: INR 1299',
].join('\n\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce', domain: 'wagbreeze-au.myshopify.com', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS = { companyName: 'BurFlow', businessType: 'SaaS', domain: 'bur-flow.vercel.app', description: 'BurFlow — AI sales agent for websites.' };
const PKR_STORE = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain11-1: languages question answered from actual capability', () => {
  it('HOME "what languages does it support?" -> honest capability list, no decline', async () => {
    const out = await ask('what languages does it support?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/English/);
    expect(out.responseText).toMatch(/Roman Urdu/);
    expect(out.responseText).toMatch(/Urdu/);
  });
  it('Roman Urdu parity: "ye kin languages mein jawab de sakta hai?"', async () => {
    const out = await ask('ye kin languages mein jawab de sakta hai?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Roman Urdu/);
    expect(out.responseText).toMatch(/\b(hai|sakta|mein)\b/i);
  });
  it('store tenant: "do you speak Urdu?" answered, not declined', async () => {
    const out = await ask('do you speak Urdu?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Urdu/);
    expect(out.responseText).toMatch(/Roman Urdu|Urdu script/i);
  });
  // Brain164: Spanish is one of the widget's 26 locales now, so it
  // is supported; Japanese (not a locale) stays unpromised.
  it('locale language supported: Spanish; non-locale not promised: Japanese', async () => {
    const out = await ask('do you support Spanish?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Spanish/);
    expect(out.responseText).toMatch(/yes|supported/i);
    expect(out.responseText).toMatch(/English/);
    const jp = await ask('do you support Japanese?', SAAS_KB, SAAS);
    expect(jp.responseText).toMatch(/Japanese/);
    expect(jp.responseText).toMatch(/can't promise|not among/i);
  });
  it('manual/product language ask is not hijacked by agent capability', () => {
    const cap = { vertical: 'pet', ordering: true };
    expect(languageSupportReply('what language is the product manual in?', cap, 'en')).toBeNull();
    expect(languageSupportReply('is the vest label in English or Urdu?', cap, 'en')).toBeNull();
    expect(languageSupportReply('what languages does it support?', { vertical: 'saas', trialDemo: true }, 'en')).toMatch(/English/);
  });
});

describe('brain11-2: PKR prices ground against KB PKR amounts', () => {
  it('PKR store price ask answers PKR 2999, verifier does not decline it', async () => {
    const out = await ask('how much is the cotton kurta?', PKR_STORE_KB, PKR_STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/2,?999/);
    expect(out.responseText).toMatch(/PKR|Rs/);
  });
  it('Roman Urdu PKR price ask', async () => {
    const out = await ask('cotton kurta kitne ka hai?', PKR_STORE_KB, PKR_STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/2,?999/);
  });
  it('INR store still answers its own currency amount', async () => {
    const out = await ask('how much is the cotton kurta?', INR_STORE_KB, PKR_STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/1,?299/);
  });
});

describe('brain11-3: typo shipping-duration ask routes', () => {
  it('"shiping kitne din mein ayegi australia" -> listed delivery window, RU mirror', async () => {
    const out = await ask('shiping kitne din mein ayegi australia', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/7\s*[-–]\s*17|7-17/);
  });
  it('English typo parity: "how long does shiping take?"', async () => {
    const out = await ask('how long does shiping take?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/7\s*[-–]\s*17|7-17|1-3/);
  });
});

describe('brain11-4: unlisted size existence corrected from listed sizes', () => {
  it('"do you have XXL?" -> XXL not listed, listed range named', async () => {
    const out = await ask('do you have the cooling vest in XXL?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/XXL/);
    expect(out.responseText).toMatch(/not (a )?listed|isn't listed|not available in XXL|no XXL/i);
    expect(out.responseText).toMatch(/XS/);
    expect(out.responseText).toMatch(/XL/);
  });
  it('listed size ask is not corrected away: XL', async () => {
    const out = await ask('do you have the cooling vest in XL?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/XL is not|not listed/i);
  });
});

describe('brain11-5: competitor Roman Urdu not misrouted to bundle comparison', () => {
  it('"tum dosri websites se better kese ho?" store tenant', async () => {
    const out = await ask('tum dosri websites se better kese ho?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/109\.95|bundle/i);
    expect(out.responseText).toMatch(/competitor|dosri|doosri/i);
  });
  it('SaaS tenant competitor RU', async () => {
    const out = await ask('tum dosri websites se better kese ho?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/bundle/i);
  });
});
