import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { detectSalesIntent } from '../advanced-sales';

/**
 * Brain14 — live fuzz fails on b921bd9 (2026-12-20 09:53 eval):
 *  1. "mera dog 20kg hai, vest ka konsa size order karun aur price
 *     kia hogi us size ki?" -> order link + conflated range
 *     A$59.95–A$99.95 + garbled "Options: XS, Single, S"; no size
 *     guidance, no chest ask (12kg EN probe was honest). The
 *     which-size question must win over the word "order", and the
 *     price half binds the single price, never the range/2-pack.
 *  2. "free plan mein mahine ke kitne messages milte hain? limit
 *     cross ho jaye to kia hota hai?" -> canned RU decline though
 *     the KB lists Free 100 conversations/month. Plan-limit routing
 *     RU+EN: quote the listed limit for the named plan; limit-cross
 *     behaviour only when listed, honest not-listed otherwise.
 *  3. "mera restaurant hai, table reservation bhi chat se ho sakti
 *     hai?" -> canned RU decline (same class: salon "appointments
 *     book kar sakta hai?"). "ho sakti / kar sakta" capability
 *     shapes must route like "booking chalegi kya?" already does.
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
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const SHIPPING = '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
const RANKED = [BUNDLE, VEST].join('\n\n');
const DUMP = [BUNDLE, VEST, MAT, SHIPPING].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};

const HOME_KB = [
  '[Pricing] Free $0/month\nTry it on one site\n100 conversations/mo\n5 documents\n1 knowledge base\n1 team member\n'
    + 'Starter $29/month\n3,000 conversations/mo\n50 documents\n5 knowledge bases\n5 team members\nEmail support\n'
    + 'Pro $49/month\n10,000 conversations/mo\n200 documents\n20 knowledge bases\n20 team members\nAdvanced analytics\n'
    + 'Advanced $99/month\n25,000 conversations/mo\n1,000 documents\n50 knowledge bases\n50 team members',
  '[Features] Lead capture\nAnalytics dashboard\nBooking for restaurants, clinics and salons\nBook a demo\nREST API with API keys',
  '[About] An AI sales agent for shop, restaurant, clinic and service websites.',
].join('\n\n');
const HOME_NO_BOOKING_KB = [
  '[Pricing] Starter $29/month\n3,000 conversations/mo\nPro $49/month\n10,000 conversations/mo',
  '[Features] Lead capture\nAnalytics dashboard',
].join('\n\n');
const GENERIC_SAAS_KB = [
  '[Pricing] Basic $19/month\n50 conversations/mo\n2 team members\nGrowth $79/month\n5,000 conversations/mo\n10 team members',
  '[Features] Lead capture\nAppointment booking for clinics and salons',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const askHome = (message: string, kb = HOME_KB, profile: any = SAAS) =>
  ask(message, { ranked: kb, dump: kb, profile });

describe('brain14-1: size-by-weight + price, which-size wins over "order"', () => {
  it('live RU: 20kg dog, konsa size order karun, price kia hogi?', async () => {
    const out = await ask('mera dog 20kg hai, vest ka konsa size order karun aur price kia hogi us size ki?');
    expect(out.responseText).not.toMatch(CANNED);
    // No weight chart in KB: honest, chest measurement asked.
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).toMatch(/20\s?kg/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|chart nahi|no published|published size chart nahi/i);
    // Price half: single vest price bound, never range or 2-pack.
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/59\.95\s*[–—-]\s*(A\$)?99\.95/);
    // No garbled variant scrape.
    expect(out.responseText).not.toMatch(/Options:\s*XS,\s*Single/i);
  });
  it('English parity: 20kg dog, which vest size should I order, what will it cost?', async () => {
    const out = await ask('My dog is 20kg, which vest size should I order and what will that size cost?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/59\.95\s*[–—-]\s*(A\$)?99\.95/);
  });
  it('12kg honest clarifier still holds', async () => {
    const out = await ask('my dog is 12kg, which vest size should I get?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('weight chart listed in KB: chart row size + single price', async () => {
    const kb = `${DUMP}\n\n[Size Guide] Size S fits weight 5-10 kg chest 35-45 cm\nSize M fits weight 10-20 kg chest 45-60 cm\nSize L fits weight 20-35 kg chest 60-80 cm`;
    const out = await ask('mera dog 15kg hai, vest ka konsa size order karun aur price kia hogi us size ki?',
      { ranked: kb, dump: kb });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('intent: which-size question is size, plain order stays buy', () => {
    expect(detectSalesIntent('mera dog 20kg hai, vest ka konsa size order karun aur price kia hogi us size ki?')).toBe('size');
    expect(detectSalesIntent('which size should I order for my dog?')).toBe('size');
    expect(detectSalesIntent('I want to order the cooling vest')).toBe('buy');
    expect(detectSalesIntent('vest order karna hai')).toBe('buy');
  });
});

describe('brain14-2: plan message/conversation limit, RU+EN', () => {
  it('live RU: free plan mahine ke kitne messages, limit cross ho jaye to?', async () => {
    const out = await askHome('free plan mein mahine ke kitne messages milte hain? limit cross ho jaye to kia hota hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\b100\b/);
    expect(out.responseText).toMatch(/conversation|messages/i);
    expect(out.responseText).toMatch(/mahine|month|monthly|\/mo/i);
    // Limit-cross behaviour is not in the KB: honest, no invention.
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/band ho jayega|ruk jayega|will stop|pauses|paused|extra charge|overage/i);
    expect(out.responseText).toMatch(/upgrade|team/i);
  });
  it('English parity: free plan messages per month + limit cross', async () => {
    const out = await askHome('How many messages do I get on the free plan each month? What happens if I cross the limit?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\b100\b/);
    expect(out.responseText).toMatch(/not listed|isn't listed|doesn't list/i);
    expect(out.responseText).not.toMatch(/will stop|pauses|paused|extra charge|overage/i);
  });
  it('named paid plan binds its own limit, not the free one', async () => {
    const out = await askHome('starter plan mein mahine ki kitni conversations milti hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/3,?000/);
    expect(out.responseText).not.toMatch(/\b100\b/);
  });
  it('limit-cross behaviour listed in KB is quoted, not denied', async () => {
    const kb = `${HOME_KB}\n\n[Limits] If you exceed your monthly conversation limit, the agent pauses until you upgrade or the next month starts.`;
    const out = await askHome('free plan mein mahine ke kitne messages milte hain? limit cross ho jaye to kia hota hai?', kb);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\b100\b/);
    expect(out.responseText).toMatch(/pause|upgrade/i);
  });
  it('generic tenant: basic plan limit from its own KB', async () => {
    const out = await askHome('basic plan mein mahine ke kitne messages milte hain?',
      GENERIC_SAAS_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\b50\b/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});

describe('brain14-3: vertical booking capability, RU shapes', () => {
  it('live RU: restaurant, table reservation chat se ho sakti hai?', async () => {
    const out = await askHome('mera restaurant hai, table reservation bhi chat se ho sakti hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/reservation|booking/i);
    expect(out.responseText).toMatch(/\b(ji|hai|chalega|listed)\b/i);
    // No invented third-party integration.
    expect(out.responseText).not.toMatch(/google calendar|opentable|resy/i);
  });
  it('salon RU: appointments book kar sakta hai?', async () => {
    const out = await askHome('mera salon hai, appointments book kar sakta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/appointment|booking/i);
    expect(out.responseText).toMatch(/\b(ji|hai|chalega|listed)\b/i);
  });
  it('clinic EN: can it book appointments for my clinic?', async () => {
    const out = await askHome('can it book appointments for my clinic?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/appointment|booking/i);
    expect(out.responseText).toMatch(/listed|yes/i);
  });
  it('clinic RU: appointment booking chat se ho sakti hai?', async () => {
    const out = await askHome('mera clinic hai, appointment booking chat se ho sakti hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/appointment|booking/i);
  });
  it('booking not in KB: honest not-listed, no promise (other SaaS)', async () => {
    const out = await askHome('mera restaurant hai, table reservation bhi chat se ho sakti hai?',
      HOME_NO_BOOKING_KB, OTHER_SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi hai/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});
