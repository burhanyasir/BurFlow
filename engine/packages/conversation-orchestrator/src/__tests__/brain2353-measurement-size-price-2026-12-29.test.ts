import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain2353 — measurement + which-size + price asks (brain148
 * residuals x2, genuine production defect, not a stale test):
 * "mera dog 15kg hai, vest ka konsa size order karun aur price
 * kia hogi us size ki?" dumped the whole size chart and then
 * falsely declined the price ("kia size ki price yahan listed
 * nahi hai") although the single price is listed; the EN twin
 * appended invented options ("Size Guide — A$74.90", the bundle
 * price bound to the chart record). Root class: digit-attached
 * units ("15kg", "70kg", "50cm") have no word boundary before
 * the unit, so every \b(kg|cm)\b measurement guard missed them
 * and the generic size-chart branch hijacked the ask before the
 * weight->chart mapping branch; "which vest size" also missed
 * the mapping branch's "which size" trigger. A stated
 * measurement that a listed chart maps must bind to that size
 * with the named product's single listed price — never a chart
 * dump plus a false price decline, never bundle/other prices.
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
const SHIRT_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 49.95\nVariant: S / Single | Price: AUD 49.95\nVariant: M / Single | Price: AUD 49.95\nVariant: L / Single | Price: AUD 49.95',
  '[Cotton Shirt + Trouser Bundle] Product: Cotton Shirt + Trouser Bundle\nPrice: AUD 89.95\nVariant: Default | Price: AUD 89.95',
  '[Size Guide] Size S fits weight 50-60 kg chest 88-96 cm\nSize M fits weight 60-75 kg chest 96-104 cm\nSize L fits weight 75-90 kg chest 104-112 cm',
].join('\n\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const FALSE_PRICE_DECLINE = /price yahan listed nahi hai|price is not listed here/i;
const STORE: any = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce', domain: 'wagbreeze-au.myshopify.com', description: 'WagBreeze Australia — pet summer essentials.' };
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

describe('brain2353: digit-attached measurement binds size + single price', () => {
  it('RU vest 15kg konsa size + price -> size M, 59.95, no bundle/false decline', async () => {
    const out = await ask('mera dog 15kg hai, vest ka konsa size order karun aur price kia hogi us size ki?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90|bandana/i);
    expect(out.responseText).not.toMatch(FALSE_PRICE_DECLINE);
  });
  it('EN vest 15kg which vest size + cost -> size M, 59.95, no invented Size Guide price', async () => {
    const out = await ask('My dog is 15kg, which vest size should I order and what will that size cost?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90|comparison/i);
    expect(out.responseText).not.toMatch(FALSE_PRICE_DECLINE);
  });
  it('RU shirt 70kg konsa size + price -> size M, 49.95, no bundle (other vertical)', async () => {
    const out = await ask('mera weight 70kg hai, shirt ka konsa size order karun aur price kia hogi us size ki?', SHIRT_KB, CLOTHING);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).not.toMatch(/89\.95|trouser/i);
    expect(out.responseText).not.toMatch(FALSE_PRICE_DECLINE);
  });
  it('EN shirt 70kg which shirt size + cost -> size M, 49.95 (other vertical)', async () => {
    const out = await ask('I weigh 70kg, which shirt size should I order and what will it cost?', SHIRT_KB, CLOTHING);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).not.toMatch(/89\.95|trouser/i);
    expect(out.responseText).not.toMatch(FALSE_PRICE_DECLINE);
  });
  it('spaced unit neighbour still binds: 15 kg RU', async () => {
    const out = await ask('mera dog 15 kg hai, vest ka konsa size order karun aur price kia hogi?', STORE_CHART_KB, STORE);
    expect(out.responseText).toMatch(/size M\b/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90/i);
  });
  it('measurement outside chart stays honest: 40kg -> no invented size, price still listed', async () => {
    const out = await ask('mera dog 40kg hai, vest ka konsa size order karun aur price kia hogi?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90|bandana/i);
    expect(out.responseText).not.toMatch(FALSE_PRICE_DECLINE);
  });
  it('guard no chart: 20kg konsa size + price -> chest ask, 59.95, no bundle', async () => {
    const out = await ask('mera dog 20kg hai, vest ka konsa size order karun aur price kia hogi us size ki?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/chest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95|74\.90|bandana/i);
  });
  it('guard no measurement: bare size ask still shows listed chart', async () => {
    const out = await ask('vest ka size kya hai?', STORE_CHART_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size (guide|chart)|Size M/i);
  });
  it('guard real comparison still compares: vest vs mat cheaper', async () => {
    const out = await ask('cooling vest vs cooling mat, which one is cheaper?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/cheaper/i);
  });
});
