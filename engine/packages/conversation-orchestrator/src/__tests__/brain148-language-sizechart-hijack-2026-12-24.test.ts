import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain148 — the two pre-existing fails left by Brain147, both
 * completer hijacks of a correct deterministic answer:
 *  1. brain11: store tenant "do you speak Urdu?" — the agent's
 *     own language capability (English + Roman Urdu, Urdu
 *     script understood) was replaced by a vague "whether the
 *     agent fully supports Urdu is not listed here" dodge.
 *     Capability is core-wide knowable, not a tenant KB fact;
 *     Brain164 update: Spanish/French are widget locales (26) and supported; non-locale languages stay unpromised.
 *  2. brain14: listed size chart + "15kg, vest ka konsa size
 *     order karun, price kia hogi?" — "konsa" was read as a
 *     product-comparison cue and the size-M + single-price
 *     answer was replaced by a vest-vs-bundle price comparison
 *     the visitor never asked for. A which-size ask is an
 *     attribute choice, never a product comparison; a real
 *     two-product comparison still compares.
 */
const VEST = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: L / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XL / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const SHIPPING = '[Shipping Policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
const CHART = '[Size Guide] Size S fits weight 5-10 kg chest 35-45 cm\nSize M fits weight 10-20 kg chest 45-60 cm\nSize L fits weight 20-35 kg chest 60-80 cm';
const STORE_KB = [BUNDLE, VEST, MAT, SHIPPING].join('\n\n');
const STORE_CHART_KB = `${STORE_KB}\n\n${CHART}`;
const SAAS_KB = [
  '[Pricing — BurFlow] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month. Start free, no credit card required.',
  '[Features — BurFlow] Lead capture, analytics dashboard, booking, REST API.',
].join('\n\n');
const SHIRT_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 49.95\nVariant: S / Single | Price: AUD 49.95\nVariant: M / Single | Price: AUD 49.95\nVariant: L / Single | Price: AUD 49.95',
  '[Cotton Shirt + Trouser Bundle] Product: Cotton Shirt + Trouser Bundle\nPrice: AUD 89.95\nVariant: Default | Price: AUD 89.95',
  '[Size Guide] Size S fits weight 50-60 kg chest 88-96 cm\nSize M fits weight 60-75 kg chest 96-104 cm\nSize L fits weight 75-90 kg chest 104-112 cm',
].join('\n\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const STORE: any = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce', domain: 'wagbreeze-au.myshopify.com', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', businessType: 'SaaS', domain: 'bur-flow.vercel.app', description: 'BurFlow — AI sales agent for websites.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };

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

describe('brain148-1: Urdu capability answered, not dodged (brain11)', () => {
  it('store EN: "do you speak Urdu?" -> Roman Urdu / Urdu script capability', async () => {
    const out = await ask('do you speak Urdu?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Roman Urdu|Urdu script/i);
    expect(out.responseText).not.toMatch(/fully supports Urdu|will not invent a language list|not listed here/i);
    // No tenant catalogue leak into a capability answer.
    expect(out.responseText).not.toMatch(/59\.95|cooling vest/i);
  });
  it('store RU: "kya aap Urdu bol sakte hain?" -> capability in Roman Urdu', async () => {
    const out = await ask('kya aap Urdu bol sakte hain?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Roman Urdu/);
    expect(out.responseText).not.toMatch(/listed nahi hai|invent nahi karunga/i);
  });
  it('SaaS: "mere customers Urdu bolte hain, agent Urdu samjhega?"', async () => {
    const out = await ask('mere customers Urdu bolte hain, agent Urdu samjhega?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Roman Urdu/);
    expect(out.responseText).not.toMatch(/\$29|\$49|listed nahi hai/i);
  });
  it('homepage EN: "do you speak Urdu?" -> capability, no pricing dump', async () => {
    const out = await ask('do you speak Urdu?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/Roman Urdu|Urdu script/i);
    expect(out.responseText).not.toMatch(/\$29|\$49|fully supports Urdu/i);
  });
  it('locale language supported: Spanish on store (Brain164)', async () => {
    const out = await ask('do you speak Spanish?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Spanish/);
    expect(out.responseText).toMatch(/yes|supported/i);
    expect(out.responseText).toMatch(/English/);
  });
  it('locale language supported: French on homepage (Brain164)', async () => {
    const out = await ask('do you support French?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/French/);
    expect(out.responseText).toMatch(/yes|supported/i);
  });
  it('non-locale language still not promised: Japanese', async () => {
    const out = await ask('do you support Japanese?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/Japanese/);
    expect(out.responseText).toMatch(/can't promise|not among|not promised/i);
  });
  it('supported neighbour still answered: Arabic on store', async () => {
    const out = await ask('do you speak Arabic?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Arabic/);
    expect(out.responseText).toMatch(/yes|works/i);
  });
  it('manual language ask is not hijacked into agent capability', async () => {
    const out = await ask('what language is the product manual in?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/I can chat in English and Roman Urdu/i);
  });
  it('label language ask naming Urdu is not hijacked into agent capability', async () => {
    const out = await ask('is the vest label in Urdu language?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/I can chat in English and Roman Urdu|Urdu works here/i);
  });
});

describe('brain148-2: which-size ask is not a product comparison (brain14)', () => {
  it('RU chart: 15kg vest konsa size + price -> size M, single price, no bundle comparison', async () => {
    const out = await ask('mera dog 15kg hai, vest ka konsa size order karun aur price kia hogi us size ki?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90/);
    expect(out.responseText).not.toMatch(/muqabla|bandana/i);
  });
  it('EN chart: 15kg which vest size + cost -> size M, single price', async () => {
    const out = await ask('My dog is 15kg, which vest size should I order and what will that size cost?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90|comparison/i);
  });
  it('RU chart, behtar wording: "15kg ke liye konsa size behtar hai?" -> size M', async () => {
    const out = await ask('mera dog 15kg hai, vest ka konsa size behtar hai?', STORE_CHART_KB, STORE);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).not.toMatch(/muqabla|bandana|74\.90/i);
  });
  it('chest-only chart match: chest 50cm konsa size -> size M', async () => {
    const out = await ask('dog ka chest 50cm hai, vest ka konsa size order karun?', STORE_CHART_KB, STORE);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).not.toMatch(/muqabla|bandana/i);
  });
  it('no chart stays honest: 20kg konsa size -> chest ask, no invented size', async () => {
    const out = await ask('mera dog 20kg hai, vest ka konsa size order karun aur price kia hogi us size ki?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/muqabla|bandana|99\.95/i);
  });
  it('other vertical: shirt chart 70kg konsa size + price -> size M, shirt price, no bundle', async () => {
    const out = await ask('mera weight 70kg hai, shirt ka konsa size order karun aur price kia hogi us size ki?', SHIRT_KB, CLOTHING);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).not.toMatch(/89\.95|muqabla|trouser/i);
  });
  it('real comparison still compares: vest aur mat konsa sasta hai?', async () => {
    const out = await ask('cooling vest aur cooling mat mein konsa sasta hai?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/sasta|cheaper/i);
  });
  it('real comparison EN: vest vs mat, which one is cheaper?', async () => {
    const out = await ask('cooling vest vs cooling mat, which one is cheaper?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/cheaper/i);
  });
  it('plan comparison neighbour: konsa plan behtar hai, Starter ya Pro?', async () => {
    const out = await ask('konsa plan behtar hai, Starter ya Pro?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/Pro/);
  });
  it('price+dimensions neighbour still answers: mat price aur size, bare dog', async () => {
    const out = await ask('cooling mat ka price aur size batao, bare dog ke liye hai?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('homepage tenant: size ask does not leak store facts', async () => {
    const out = await ask('mera dog 15kg hai, vest ka konsa size order karun?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(/59\.95|WagBreeze|bandana/i);
  });
});
