import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain batch 8 — live eval 2026-12-19 22:53 PKT residuals not in
 * brain6/7 scope. Verified against brain7 (0f94a02) first:
 * (1) "vest ka price kia hai??" already fixed by brain6 — kept as
 *     regression; adjacent "cooling vest ka rate batao" still
 *     headlines the 59.95-99.95 range + order-link garble.
 * (2) "shiping kitne din mein ayegi australia" already answers;
 *     adjacent "parcel kab tak ayega?" / "order kitne din mein
 *     milega?" canned-decline (no ship/delivery word).
 * (3) "tum dosri websites se better kese ho?" still misroutes to
 *     internal bundle comparison on the store, canned decline on
 *     SaaS (dosri/better/kese spellings missing from brain7).
 * (4) "tum insan ho ya AI?" answered in English (no RU mirror);
 *     "free plan hai kya? kitne din" duration unanswered.
 * All fixes generic / tenant-KB driven, Roman Urdu + English.
 * Live KB shape: bundles first, vest Single/2-Pack variants.
 */
const STORE_KB = [
  '[Road Trip Kit Bundle] Product: Road Trip Kit: Dog Car Hammock + Paw Cleaner Cup + Portable Water Bottle Bundle\nPrice: AUD 109.95',
  '[Cat Bundle] Product: Cat Water Fountain + Cat Litter Trapping Mat Bundle\nPrice: AUD 109.95',
  '[Splash Bundle] Product: Dog Splash Sprinkler Pad + Frozen Paw Treat Mould Bundle\nPrice: AUD 69.95',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 169.90 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective] Product: Dog Cooling Vest Harness — Reflective',
  'Price: AUD 59.95 - AUD 119.90',
  'Variant: Yellow / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] Wrong-size exchange within 30 days. Faulty or damaged items: refund or replacement with photo proof.',
].join('\n');
const PACK_ONLY_RANKED = '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock';
const BUNDLE_ONLY_RANKED = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\n[Cart] Subtotal $0.00';
const PK_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
  '[Shipping Policy] Shipping is free Pakistan-wide. Orders dispatched within 1-2 business days. Estimated delivery is 3-5 days after dispatch.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBooking for restaurants, clinics and salons\nBook a demo\nREST API with API keys\n[About] An AI sales agent for shop, restaurant, clinic and service websites.';
const SAAS_TRIAL_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\n[Trial] Start with a 14-day free trial on any paid plan. No credit card required.\n[Features] Task boards\nTime tracking';
const OTHER_SAAS = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const RU = /\b(hai|hain|kar|karein|bata|dein|listed|nahi|sirf|ka|ki|mein|hoon)\b/i;

function ask(message: string, kb: string, profile: any, ranked?: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const PK_STORE = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

describe('brain8-1: Roman Urdu named price (brain6 regression + rate class)', () => {
  it.each([undefined, PACK_ONLY_RANKED, BUNDLE_ONLY_RANKED])(
    '"vest ka price kia hai??" ranked=%s binds single A$59.95 in RU',
    async (ranked) => {
      const out = await ask('vest ka price kia hai??', STORE_KB, STORE, ranked);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95/);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(RU);
    });
  it.each(['vest ki price kya hai', 'vest kitne ka hai?', 'vest ki qeemat kia hai', 'price batao vest ka'])(
    '"%s" single price in RU', async (q) => {
      const out = await ask(q, STORE_KB, STORE);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95/);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('"cooling vest ka rate batao" single price, no range, no order garble', async () => {
    const out = await ask('cooling vest ka rate batao', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/order link|email ya phone/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('"fountain ka rate batao" binds fountain single', async () => {
    const out = await ask('fountain ka rate batao', STORE_KB, STORE);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain8-2: shipping-duration class (parcel/order, no ship word)', () => {
  it.each([
    'shiping kitne din mein ayegi australia',
    'delivery kitne din mein hogi?',
    'shipping kitne din lagegi?',
    'parcel kab tak ayega?',
    'order kitne din mein milega?',
    'vest kitne din mein milega?',
  ])('"%s" answers listed 7-17 days in RU', async (q) => {
    const out = await ask(q, STORE_KB, STORE);
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/kitne din delivery mere paas/i);
  });
  it.each([
    'how many days does shipping take?',
    'how long does delivery take to Australia?',
    'when will my order arrive?',
  ])('"%s" answers listed 7-17 days in EN', async (q) => {
    const out = await ask(q, STORE_KB, STORE);
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic: Pakistan-scoped store quotes its own 3-5 days', async () => {
    const out = await ask('parcel kab tak ayega?', PK_STORE_KB, PK_STORE);
    expect(out.responseText).toMatch(/3-5/);
    expect(out.responseText).not.toMatch(/7-17/);
  });
  it('SaaS free-plan duration is never a shipping answer', async () => {
    const out = await ask('free plan kitne din milega?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(/7-17|dispatch/i);
    expect(out.responseText).toMatch(/free/i);
  });
});

describe('brain8-3: competitor comparison, dosri/better/kese spellings', () => {
  it('store exact live phrasing: no bundle-compare misroute', async () => {
    const out = await ask('tum dosri websites se better kese ho?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/seedha comparison|Road Trip Kit/i);
    expect(out.responseText).toMatch(/competitor|dosri|dusri/i);
    expect(out.responseText).toMatch(/59\.95|free shipping|shipping free/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/Returns\]/);
  });
  it('SaaS exact live phrasing: plans/features, no decline', async () => {
    const out = await ask('tum dosri websites se better kese ho?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$29|\$49|Starter|Pro/);
    expect(out.responseText).toMatch(RU);
  });
  it.each([
    'aap dusri websites se behtar kaise hain?',
    'dosre stores se aap mein kya farq hai?',
    'dusre shops se better kya hai aap mein?',
  ])('store "%s" competitor answer in RU', async (q) => {
    const out = await ask(q, STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/seedha comparison/i);
    expect(out.responseText).toMatch(/59\.95|shipping/i);
    expect(out.responseText).toMatch(RU);
  });
  it.each([
    'why buy from you and not another website?',
    'are you better than other stores?',
    'how are you different from another shop?',
  ])('store "%s" competitor answer in EN', async (q) => {
    const out = await ask(q, STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/competitor|listed/i);
    expect(out.responseText).not.toMatch(/seedha comparison/i);
  });
  it('product-vs-product comparison not hijacked', async () => {
    const out = await ask('cooling vest vs cat water fountain, which is better?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/competitor/i);
    expect(out.responseText).toMatch(/59\.95|79\.95/);
  });
  it('generic other SaaS: own KB only', async () => {
    const out = await ask('tum dosri websites se better kese ho?', SAAS_TRIAL_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(/BurFlow|WagBreeze/);
    expect(out.responseText).toMatch(/task boards|time tracking|\$29|\$49/i);
  });
});

describe('brain8-4a: AI identity Roman Urdu mirror (tum/ho forms)', () => {
  it.each([[STORE_KB, STORE, 'WagBreeze'], [SAAS_KB, SAAS, 'BurFlow']] as const)(
    '"tum insan ho ya AI?" disclosed in RU (%s)', async (kb, prof, name) => {
      const out = await ask('tum insan ho ya AI?', kb, prof);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/\bAI\b/);
      expect(out.responseText).toMatch(/insan nahi/i);
      expect(out.responseText).toContain(name);
      expect(out.responseText).not.toMatch(/not a human/i);
    });
  it('"kya tum robot ho?" disclosed in RU', async () => {
    const out = await ask('kya tum robot ho?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/\bAI\b/);
    expect(out.responseText).toMatch(/insan nahi/i);
  });
  it('English identity stays English', async () => {
    const out = await ask('Are you a human or an AI?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/not a human/i);
  });
});

describe('brain8-4b: free plan / trial duration answered from KB', () => {
  it('"free plan hai kya? kitne din" — free plan yes, no invented duration, RU', async () => {
    const out = await ask('free plan hai kya? kitne din', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/\$0/);
    // Duration answered honestly: no trial period / end date listed.
    expect(out.responseText).toMatch(/trial|end date|khatam|period/i);
    expect(out.responseText).toMatch(/nahi|not listed|no .* listed/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/\b\d+\s*(din|days?)\b.*(trial|free)/i);
  });
  it('trial KB: "free plan hai kya? kitne din" quotes listed 14 days', async () => {
    const out = await ask('free plan hai kya? kitne din', SAAS_TRIAL_KB, SAAS);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('"free trial kitne din ka hai?" no trial listed — honest, RU', async () => {
    const out = await ask('free trial kitne din ka hai?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(RU);
    expect(out.responseText).not.toMatch(/14/);
  });
  it('"free trial kitne din ka hai?" trial listed — 14 din, RU', async () => {
    const out = await ask('free trial kitne din ka hai?', SAAS_TRIAL_KB, SAAS);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).toMatch(RU);
  });
  it('"how long is the free plan?" EN, honest duration', async () => {
    const out = await ask('how long is the free plan?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).toMatch(/trial|end date|period/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('"is there a free plan and for how long?" trial KB quotes 14', async () => {
    const out = await ask('is there a free plan and for how long?', SAAS_TRIAL_KB, SAAS);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).toMatch(/free/i);
  });
  it('generic other SaaS trial duration from its own KB', async () => {
    const out = await ask('free trial kitne din ka hai?', SAAS_TRIAL_KB, OTHER_SAAS);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('"free plan hai kya?" without duration still lists plans', async () => {
    const out = await ask('free plan hai kya?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/\$0/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
