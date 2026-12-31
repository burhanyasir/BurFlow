import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 12:53 PKT 2026-12-31 live-probe defects (classes):
 * (1) Homepage install ask led with an order/price decline
 *     facet never asked ("chahiye" read as store order).
 * (2) Vest wash ask misbound to durability/mazbooti + price
 *     dump ("machine wash chalega" read as lifespan).
 * (3) Laptop warranty+battery-cover bound the accessory
 *     sibling (Laptop Stand) as a power spec + price dump.
 * (4) Sofa stain-proof/kids answered as effectiveness-proof
 *     garble + price dump ("-proof" read as efficacy proof).
 * (5) Perth delivery estimate line duplicated in one reply.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Pricing] Free plan $0/month with 100 conversations. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include visitor behaviour tracking, lead capture, booking and a dashboard.',
  '[Setup] Setup: sign up, add your website, paste one script tag or use the Shopify app, no coding needed. Works with Shopify, WordPress and WooCommerce.',
].join('\n\n');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars. Free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Cooling Mat] Product: Cooling Mat\nPrice: AUD 39.95\nVariant: XL | Price: AUD 39.95',
  '[Shipping policy] Free shipping Australia-wide. Dispatch within 1-3 business days. Delivery estimate 7-17 business days after dispatch.',
].join('\n\n');
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop Pro 14] Product: Laptop Pro 14\nPrice: USD 999.99\nVariant: Default | Price: USD 999.99 | Availability: In stock',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99 | Availability: In stock',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99 | Availability: In stock',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Velvet Sofa] Product: Velvet Sofa\nPrice: GBP 899.00\nVariant: 3-seater | Price: GBP 899.00 | Availability: In stock',
  '[Oak Bed Frame] Product: Oak Bed Frame\nPrice: GBP 499.00\nVariant: Double | Price: GBP 499.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
].join('\n\n');
const FURN_STAIN_LISTED = FURN.replace(
  'Variant: 3-seater | Price: GBP 899.00 | Availability: In stock',
  'Variant: 3-seater | Price: GBP 899.00 | Availability: In stock\nDetails: The velvet fabric is stain-proof and easy to wipe clean.');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const ELEC_P = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('compound1253 install facet never leads with order/price decline', () => {
  it('exact live shape: Shopify install steps + coding', async () => {
    const o = await ask('Shopify store par BurFlow lagane ke steps kya hain, coding chahiye hogi kya?', HOME, HOME_P);
    console.log('INSTALL =>', o.responseText);
    expect(o.responseText).not.toMatch(/order ya price andaze/i);
    expect(o.responseText).toMatch(/shopify/i);
    expect(o.responseText).toMatch(/coding|script/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'WordPress website par lagana hai, developer chahiye hoga kya?',
    'WooCommerce store ke liye setup ke steps batao, coding aani chahiye kya?',
    'how do I install it on my Shopify store, do I need coding?',
  ])('unseen install neighbour, no invented order facet: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('INSTALL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/order ya price andaze|take an order or guess/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: store-product order on SaaS tenant still declines by that facet', async () => {
    const o = await ask('cooling mat order karna hai, chahiye mujhe', HOME, HOME_P);
    console.log('STORE ORDER GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/doesn't sell cooling mats|order ya price andaze/i);
  });
});

describe('compound1253 care/wash facet binds as care, no durability or price dump', () => {
  it('exact live shape: vest wash + machine wash', async () => {
    const o = await ask('cooling vest ko wash kaise karun, machine wash chalega kya?', WAG, WAG_P);
    console.log('WASH =>', o.responseText);
    expect(o.responseText).toMatch(/wash|dhone/i);
    expect(o.responseText).not.toMatch(/mazbooti|kitne arse chalega/i);
    expect(o.responseText).not.toContain('59.95');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'cooling vest ko haath se dhona chalega kya, machine mein dalna theek hai?',
    'cooling mat dry clean chalega kya ya wash karna parega?',
    'can I machine wash the cooling vest, how do I wash it?',
  ])('unseen care neighbour, no durability lead or price: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('CARE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/mazbooti ka dawa|kitne arse chalega/i);
    expect(o.responseText).not.toMatch(/59\.95|39\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit durability beside wash still binds durability', async () => {
    const o = await ask('cooling vest wash karne ke baad kitne arse chalega, mazboot hai kya?', WAG, WAG_P);
    console.log('DURABILITY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/mazboot|arse/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1253 battery-cover binds warranty scope, never accessory sibling', () => {
  it('exact live shape: laptop warranty years + battery cover', async () => {
    const o = await ask('laptop ki warranty kitne saal ki hai aur battery bhi cover hoti hai kya?', ELEC, ELEC_P);
    console.log('LAPTOP WARRANTY =>', o.responseText);
    expect(o.responseText).toMatch(/2-year warranty/i);
    expect(o.responseText).toMatch(/battery[^.]{0,60}cover/i);
    expect(o.responseText).not.toMatch(/laptop stand/i);
    expect(o.responseText).not.toContain('39.99');
    expect(o.responseText).not.toMatch(/battery life|kitne ghante chalti/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'headphones ki warranty kitni hai aur battery cover hai kya?',
    'how many years is the laptop warranty and is the battery covered?',
    'laptop ki guarantee kitne saal ki hai, battery bhi warranty mein cover hai kya?',
  ])('unseen warranty-scope neighbour, no accessory/price dump: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('WARRANTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/2-year warranty/i);
    expect(o.responseText).toMatch(/battery[^.]{0,60}cover/i);
    expect(o.responseText).not.toMatch(/laptop stand/i);
    expect(o.responseText).not.toMatch(/39\.99|89\.99|999\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: battery-life ask still binds battery life, not cover', async () => {
    const o = await ask('headphones ki battery kitne ghante chalti hai aur warranty kitni hai?', ELEC, ELEC_P);
    console.log('BATTERY LIFE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/battery/i);
    expect(o.responseText).not.toMatch(/battery warranty mein cover hai ya nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1253 material-property facet answered as that property', () => {
  it('exact live shape: sofa stain-proof + kids', async () => {
    const o = await ask('sofa stain-proof hai kya, bachon ke sath chalega kya?', FURN, FURN_P);
    console.log('SOFA STAIN =>', o.responseText);
    expect(o.responseText).toMatch(/stain-proof/i);
    expect(o.responseText).not.toMatch(/effective hai is ka proof|effectiveness proof|percentage yahan listed/i);
    expect(o.responseText).not.toContain('899');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'velvet sofa scratch-proof hai kya aur bachon ke liye theek hai?',
    'is the sofa stain resistant and suitable with kids?',
    'sofa daagh-proof hai kya, price bhi batao?',
  ])('unseen property neighbour, no efficacy garble: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('PROPERTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/effective hai is ka proof|effectiveness proof/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed stain-proof substance quotes instead of declining', async () => {
    const o = await ask('sofa stain-proof hai kya, bachon ke sath chalega kya?', FURN_STAIN_LISTED, FURN_P);
    console.log('SOFA STAIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/stain-proof/i);
    expect(o.responseText).not.toMatch(/stain-proof hona yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine efficacy proof ask still binds efficacy', async () => {
    const o = await ask('cooling vest kitna effective hai, koi proof hai kya?', WAG, WAG_P);
    console.log('EFFICACY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/proof|effective/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1253 delivery estimate never duplicated', () => {
  it('exact live shape: Perth delivery estimate stated once', async () => {
    const o = await ask('Perth tak delivery kitne din mein hogi aur shipping charges kya hain?', WAG, WAG_P);
    console.log('PERTH =>', o.responseText);
    expect((o.responseText.match(/7-17/g) || []).length).toBe(1);
    expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dedupe: reworded delivery estimate copy dropped, dispatch kept', () => {
    const reply = 'Australia mein shipping free hai. Dispatch aam tor par 1-3 business days mein hota hai, dispatch ke baad delivery ka andaza 7-17 din hai. Delivery estimate 7-17 business days after dispatch hai.';
    const out = completeCompoundAnswer(
      'Perth delivery kitne din mein hogi aur shipping free hai kya?', reply, WAG, 'roman-urdu');
    console.log('DEDUPE REWORDED =>', out.text);
    expect((out.text.match(/7-17/g) || []).length).toBe(1);
    expect(out.text).toContain('1-3');
  });
  it('dedupe: identical facet line on another line dropped once', () => {
    const reply = 'Shipping free hai Australia-wide.\nDelivery ka andaza 7-17 din hai.\nDelivery ka andaza 7-17 din hai.';
    const out = completeCompoundAnswer(
      'Perth delivery kitne din mein hogi aur shipping free hai kya?', reply, WAG, 'roman-urdu');
    console.log('DEDUPE EXACT =>', out.text);
    expect((out.text.match(/7-17/g) || []).length).toBe(1);
  });
  it('guard: distinct dispatch and delivery ranges both kept', () => {
    const reply = 'Dispatch 1-3 business days mein hota hai. Delivery ka andaza 7-17 din hai.';
    const out = completeCompoundAnswer(
      'Perth delivery kitne din mein hogi aur shipping free hai kya?', reply, WAG, 'roman-urdu');
    console.log('DEDUPE GUARD =>', out.text);
    expect(out.text).toContain('1-3');
    expect(out.text).toContain('7-17');
  });
});
