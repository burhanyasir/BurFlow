import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { replaceUngroundedPlatformSpeech } from '../tenant-grounding';

/**
 * Brain12 — live fuzz fails on b921bd9 (2026-12-20 07:53 eval):
 *  1. "cooling vest aur cooling mat mein se konsa better hai? dono
 *     ka farq batao" -> no comparison, bundle pushed at A$84.95
 *     (vest compare-at misbound; bundle is A$74.90), mat absent.
 *  2. "mujhe cooling vest nahi chahiye, sirf cooling mat ka price
 *     aur size batao" -> negation ignored, vest sizing script, no
 *     mat price/size.
 *  3. "koi discount code hai? WELCOME10 chalega?" -> canned decline;
 *     code must not be invented/confirmed, but real sale / 2-pack
 *     saving in KB should be offered as guidance.
 * Generic / KB-driven, decline last, nothing invented.
 */
const VEST = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: L / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XL / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const BANDANA = '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95';
const SALE = '[Christmas Sale — WagBreeze Australia] Christmas Sale is on now. Sale prices are listed on each product page.';
const SHIPPING = '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
// Ranked pool live plausibly carries bundle+vest only; dump is full.
const RANKED = [BUNDLE, VEST].join('\n\n');
const DUMP = [BUNDLE, VEST, MAT, BANDANA, SALE, SHIPPING].join('\n\n');
const PROFILE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

const GENERIC_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nVariant: M / Single | Price: PKR 2999\nVariant: L / Single | Price: PKR 2999',
  '[Chiffon Dupatta] Product: Chiffon Dupatta\nPrice: PKR 1499\nVariant: Default | Price: PKR 1499',
  '[Kurta + Dupatta Bundle] Product: Kurta + Dupatta Bundle\nPrice: PKR 3999\nVariant: Default | Price: PKR 3999',
  '[Shipping Policy] Shipping is free Pakistan-wide.',
].join('\n\n');
const GENERIC_PROFILE: any = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

function ask(message: string, opts: { ranked?: string; dump?: string; profile?: any } = {}) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => opts.ranked ?? RANKED,
    getBusinessKnowledge: () => opts.dump ?? DUMP,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? PROFILE,
  } as any) as Promise<any>;
}

describe('brain12-1: two-product comparison binds both named products', () => {
  it('live RU: vest aur mat konsa better, farq batao', async () => {
    const out = await ask('cooling vest aur cooling mat mein se konsa better hai? dono ka farq batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    // Bundle never pushed for a vest-vs-mat ask, compare-at never
    // quoted as a product price.
    expect(out.responseText).not.toMatch(/bundle/i);
    expect(out.responseText).not.toMatch(/84\.95/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('English parity: which is better, the cooling vest or the cooling mat?', async () => {
    const out = await ask('which is better, the cooling vest or the cooling mat? what is the difference?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/bundle/i);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
  it('generic tenant: kurta aur dupatta mein konsa better hai?', async () => {
    const out = await ask('cotton kurta aur chiffon dupatta mein se konsa better hai? dono ka farq batao',
      { ranked: GENERIC_KB, dump: GENERIC_KB, profile: GENERIC_PROFILE });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/kurta/i);
    expect(out.responseText).toMatch(/dupatta/i);
    expect(out.responseText).toMatch(/2,?999/);
    expect(out.responseText).toMatch(/1,?499/);
    expect(out.responseText).not.toMatch(/bundle/i);
  });
});

describe('brain12-2: negated product does not drive the answer', () => {
  it('live RU: vest nahi chahiye, sirf mat ka price aur size', async () => {
    const out = await ask('mujhe cooling vest nahi chahiye, sirf cooling mat ka price aur size batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).toMatch(/64\.95/);
    // Size honesty for the mat (XL in its listed title / no chart),
    // never the vest chest-sizing script or vest price.
    expect(out.responseText).toMatch(/XL|size/i);
    expect(out.responseText).not.toMatch(/chest/i);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/bundle/i);
  });
  it('English parity: I do not want the cooling vest, just the cooling mat price and size', async () => {
    const out = await ask('I do not want the cooling vest, just tell me the cooling mat price and size');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/chest/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('generic tenant negation: kurta nahi chahiye, dupatta ka price batao', async () => {
    const out = await ask('mujhe cotton kurta nahi chahiye, sirf chiffon dupatta ka price batao',
      { ranked: GENERIC_KB, dump: GENERIC_KB, profile: GENERIC_PROFILE });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dupatta/i);
    expect(out.responseText).toMatch(/1,?499/);
    expect(out.responseText).not.toMatch(/2,?999/);
  });
});

describe('brain12-3: discount code honest guidance, no invented code', () => {
  it('live RU: koi discount code hai? WELCOME10 chalega?', async () => {
    const out = await ask('koi discount code hai? WELCOME10 chalega?');
    expect(out.responseText).not.toMatch(CANNED);
    // The visitor-supplied code is never confirmed as working/listed.
    expect(out.responseText).not.toMatch(/WELCOME10[^.]{0,40}(chalega|works|listed hai|valid)/i);
    expect(out.responseText).toMatch(/code[^.]{0,60}(nahi|not)|nahi[^.]{0,40}code/i);
    // Real saving in KB is offered instead (sale / 2-pack).
    expect(out.responseText).toMatch(/sale|2-pack|bachat/i);
  });
  it('English parity: do you have a discount code? does WELCOME10 work?', async () => {
    const out = await ask('do you have a discount code? does WELCOME10 work?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/WELCOME10[^.]{0,40}(works|is listed|valid)/i);
    expect(out.responseText).toMatch(/sale|2-pack|saving/i);
  });
  it('a code actually listed in KB is quoted exactly', async () => {
    const kb = `${DUMP}\n\n[Offers] Use discount code PET10 at checkout for the listed offer.`;
    const out = await ask('koi discount code hai?', { ranked: kb, dump: kb });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/PET10/);
  });
});

describe('brain12 negative guards', () => {
  it('verifier still declines an invented code claim', () => {
    const reply = 'Use discount code FAKE90 at checkout.';
    expect(replaceUngroundedPlatformSpeech(reply, DUMP)).not.toBe(reply);
    const ru = 'Discount code FAKE90 listed hai, checkout par use karein.';
    expect(replaceUngroundedPlatformSpeech(ru, DUMP)).not.toBe(ru);
  });
  it('real multi-item total still totals both items', async () => {
    const out = await ask('1 cotton kurta aur 1 chiffon dupatta ka total kitna hoga?',
      { ranked: GENERIC_KB, dump: GENERIC_KB, profile: GENERIC_PROFILE });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/4,?498/);
  });
  it('explicit bundle comparison still shows the bundle at its own price', async () => {
    const out = await ask('cooling vest bundle aur cooling mat mein se konsa better hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/84\.95/);
  });
});
