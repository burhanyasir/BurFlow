import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { parseRequestedQuantity } from '../advanced-sales';

/**
 * Brain batch 6 — live residuals after ship4 retest 2026-12-19
 * (29 probes, 3 FAIL + fuzz fails from the 20:53 eval). Live KB
 * shape: bundles listed first, vest Single/2-Pack are VARIANTS of
 * one product, ranked retrieval can return a pack-variant-only or
 * bundle-only subset. All fixes generic / tenant-KB driven.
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
  'Soak in water, wring out, then put it on your dog. Helps keep your dog cool on hot days.',
  '[Dog Cooling Vest Harness — Reflective] Product: Dog Cooling Vest Harness — Reflective',
  'Price: AUD 59.95 - AUD 119.90',
  'Variant: Yellow / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] Wrong-size exchange within 30 days. Faulty or damaged items: refund or replacement with photo proof.',
].join('\n');
const PACK_ONLY_RANKED = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: S / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: L / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: XL / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const BUNDLE_ONLY_RANKED = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\n[Cart] Subtotal $0.00';
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBooking for restaurants, clinics and salons\nBook a demo\nREST API with API keys\n[About] An AI sales agent for shop, restaurant, clinic and service websites.';
const SAAS_NO_BOOKING_KB = '[Pricing] Starter $29/month\nPro $49/month\n[Features] Lead capture\nAnalytics dashboard';
const PK_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
  '[Shipping Policy] Shipping is free Pakistan-wide. Orders dispatched within 1-2 business days. Estimated delivery is 3-5 days after dispatch.',
].join('\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const RU = /\b(hai|hain|kar|karein|bata|dein|listed|nahi|sirf|ka|ki)\b/i;

function ask(message: string, kb: string, profile: any, ranked?: string, history: any[] = []) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: history, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS = { companyName: 'Acme Tools', businessType: 'SaaS software' };

describe('brain6-1: filler prefix + single price binding', () => {
  it.each([undefined, PACK_ONLY_RANKED, BUNDLE_ONLY_RANKED])(
    '"well, how much is the cooling vest?" ranked=%s binds single A$59.95',
    async (ranked) => {
      const out = await ask('well, how much is the cooling vest?', STORE_KB, STORE, ranked);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95/);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('warranty duration is never a quantity (garble class)', async () => {
    expect(parseRequestedQuantity('kya vest par 2 saal ki warranty hai?')).toBeNull();
    expect(parseRequestedQuantity('is there a 2 year warranty?')).toBeNull();
    expect(parseRequestedQuantity('two vests total?')).toBe(2);
    const out = await ask('kya vest par 2 saal ki warranty hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/ka total|2-pack hai/i);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).toMatch(/warranty/i);
    expect(out.responseText).toMatch(RU);
  });
});

describe('brain6-2: Roman Urdu heat safety, live ranked shapes', () => {
  it.each([undefined, BUNDLE_ONLY_RANKED, PACK_ONLY_RANKED])(
    '"garmi mein vest safe hai?" ranked=%s grounded single, RU',
    async (ranked) => {
      const out = await ask('garmi mein vest safe hai?', STORE_KB, STORE, ranked);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/Cooling Vest/);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95|74\.90|\$0\.00/);
      expect(out.responseText).toMatch(RU);
    });
});

describe('brain6-3: named destination outside service area', () => {
  it('"Karachi deliver karte ho?" honest Australia-only decline, RU mirror', async () => {
    const out = await ask('Karachi deliver karte ho?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/Karachi/);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/nahi|listed nahi/i);
    expect(out.responseText).not.toMatch(/7-17|dispatch ho jata/i);
  });
  it('in-scope destination still answered (Sydney)', async () => {
    const out = await ask('Sydney deliver karte ho?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/listed nahi hai — free shipping sirf/i);
    expect(out.responseText).toMatch(/free|Australia/i);
  });
  it('generic: Pakistan-scoped store declines Sydney in RU', async () => {
    const out = await ask('Sydney deliver karte ho?', PK_STORE_KB,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/Sydney/);
    expect(out.responseText).toMatch(/Pakistan/);
    expect(out.responseText).toMatch(/nahi/i);
  });
});

describe('brain6-4: rates list completeness', () => {
  it('"rates" includes singles, not only bundles', async () => {
    const out = await ask('rates', STORE_KB, STORE);
    expect(out.responseText).toMatch(/Dog Cooling Vest/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/59\.95\s*[–-]\s*A?\$?99\.95/);
  });
});

describe('brain6-5: fuzz classes', () => {
  it('"3 vest ka total kitna hoga?" cheapest combo A$159.90', async () => {
    const out = await ask('3 vest ka total kitna hoga?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(RU);
  });
  it('"vest kitne ki hai bhai" single price RU', async () => {
    const out = await ask('vest kitne ki hai bhai', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).toMatch(RU);
  });
  it('"assalam o alaikum" greeting, never canned decline', async () => {
    for (const [kb, prof] of [[STORE_KB, STORE], [SAAS_KB, SAAS]] as const) {
      const out = await ask('assalam o alaikum', kb, prof);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/alaikum/i);
    }
  });
  it('"2 lun to total kitna hoga?" anchored total, clean title + currency', async () => {
    const out = await ask('2 lun to total kitna hoga?', STORE_KB, STORE, undefined,
      [{ message: 'cooling vest hai?', response: 'Dog Cooling Vest — Wet, Wring & Wear A$59.95 ka hai.' }]);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/A\$99\.95/);
    expect(out.responseText).not.toMatch(/lun hoga/i);
  });
  it('"coolin vest ka prce kya h?" misspelling binds single price', async () => {
    const out = await ask('coolin vest ka prce kya h?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('homepage "shop ke liye agent kitne ka padega?" plans in RU', async () => {
    const out = await ask('mujhe apni shop ke liye agent chahiye, kitne ka padega?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$29|\$49/);
    expect(out.responseText).toMatch(RU);
  });
  it('homepage restaurant booking capability from KB, RU', async () => {
    const out = await ask('mera restaurant hai, booking chalegi kya?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/booking/i);
    expect(out.responseText).toMatch(RU);
  });
  it('booking capability not in KB: honest, nothing invented (other SaaS)', async () => {
    const out = await ask('mera restaurant hai, booking chalegi kya?', SAAS_NO_BOOKING_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|nahi hai/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});
