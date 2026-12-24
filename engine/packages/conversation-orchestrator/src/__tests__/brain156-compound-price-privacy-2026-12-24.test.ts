import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain156 — typed variants NOT covered by Brain153/154/155,
 * reproduce-first on integration tip c48dd9f2:
 *  1. price+collect+sell triple: collect/sell answered,
 *     price half dropped entirely (RU + EN + generic store).
 *  2. capability+collect+plan-price: Advanced $99 dropped;
 *     EN invent-capability+sell+price: capability and Pro
 *     price both dropped, only sell answered.
 *  3. Future/stale rate honesty: sale-end ask misread as
 *     stock/restock + unasked exchange dump; "rate kal
 *     barhega / price go up next week / kal yehi rate
 *     milega" future half silently dropped — no honest
 *     "future rate listed nahi, guarantee nahi" and no
 *     invented date.
 * Generic core, own-tenant KB only, nothing invented,
 * honest decline only for the unlisted future facet.
 */
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Refund policy — WagBreeze Australia] Shop products View cart Prices in AUD Returns policy applies. Change of mind We do not offer change-of-mind refunds, except as required by Australian consumer law. Wrong size You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. Faulty or damaged If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
  '[Privacy policy] We collect your name, email address, delivery address and order details when you place an order, and we use them to fulfil your order and provide support. We do not sell your personal information. We do not train AI models on your data.',
].join('\n\n');
// Store whose KB DOES list a sale end date — quote it, never decline it.
const SALE_KB = STORE_KB + '\n\n[Sale] Christmas Sale ends 31 December 2026 at 11:59pm AEDT. Sale prices apply until then.';
const CLOTHING_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00\nVariant: M | Price: AUD 40.00',
  '[Shipping] Shipping is free within Australia. Dispatch within 2 business days.',
  '[Privacy] We collect your delivery address and email to fulfil orders. We never sell customer data.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime. Start free, no credit card required.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
  '[Demo] Book a demo to see BurFlow on your own website. A demo request needs only your name and contact details; no credit card is required to book a demo.',
  '[Privacy] We collect account and usage data to run the service. We do not sell your data. We do not train AI models on your business data.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('brain156-1: price+collect+sell triple keeps the price half', () => {
  it('RU triple: vest price + address/number collect + data sell', async () => {
    const out = await ask('vest kitne ki hai, order karte waqt mera address aur number lete ho kya, aur mera data kisi ko bechte to nahi?');
    console.log('T1:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN triple: how much + details collected + sell my data', async () => {
    const out = await ask('How much is the cooling vest, what personal details do you collect when I order, and do you sell my data to anyone?');
    console.log('T2:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic clothing triple: shirt 40 + collect + never sell, no vest leak', async () => {
    const out = await ask('shirt kitne ki hai, mera address lete ho kya order par, aur data bechte ho?', CLOTHING_KB, CLOTHING);
    console.log('T4:', out.responseText);
    expect(out.responseText).toMatch(/40/);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).toMatch(/never sell/i);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('guard: shipping+collect+train triple already complete, unchanged facets', async () => {
    const out = await ask('delivery free hai kya, mera email jama karte ho, aur data AI training mein use hota hai kya?');
    console.log('T3:', out.responseText);
    expect(out.responseText).toMatch(/shipping is free/i);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).toMatch(/do not train/i);
  });
  it('guard: price alone unchanged, no privacy dump', async () => {
    const out = await ask('vest kitne ki hai?');
    console.log('G1:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/collect|sell your/i);
  });
});

describe('brain156-2: capability+privacy+plan-price keeps every half', () => {
  it('capability+collect+Advanced price: $99 not dropped', async () => {
    const out = await ask('ye agent booking ke sawal handle karega kya, mera data collect karta hai kya, aur Advanced ka rate kya hai?', HOME_KB, SAAS);
    console.log('C3:', out.responseText);
    expect(out.responseText).toMatch(/handle karega/i);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN invent-capability+sell+Pro price: all three halves', async () => {
    const out = await ask('Will the agent invent prices for my shop, do you sell my business data, and what does Pro cost?', HOME_KB, SAAS);
    console.log('C4:', out.responseText);
    expect(out.responseText).toMatch(/invent/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: capability+price already complete (padel + Pro)', async () => {
    const out = await ask('kya BurFlow padel court ke sawal handle karega, aur Pro plan kitne ka hai?', HOME_KB, SAAS);
    console.log('C1:', out.responseText);
    expect(out.responseText).toMatch(/handle karega/i);
    expect(out.responseText).toMatch(/\$49/);
  });
  it('guard: collect alone unchanged, no invented price', async () => {
    const out = await ask('mera data collect karte ho kya?');
    console.log('G2:', out.responseText);
    expect(out.responseText).toMatch(/collect/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});

describe('brain156-3: future/stale rate honesty, no invented date or promise', () => {
  it('sale-end ask: honest unlisted + listed price, no stock misframe, no exchange dump', async () => {
    const out = await ask('sale kab khatam hogi, vest ka rate ab bhi 59.95 hai ya badal gaya hai?');
    console.log('S1:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/stock|restock/i);
    expect(out.responseText).not.toMatch(/exchange/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN future price: listed today + future change not promised', async () => {
    const out = await ask('Will the vest price go up next week, and is it still 59.95 today?');
    console.log('S2:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/not listed|no guarantee|cannot promise|can't promise/i);
  });
  it('RU kal rate barhega: listed price + future honesty', async () => {
    const out = await ask('kal vest ka rate barh jayega kya, aaj kitne ki hai?');
    console.log('S3:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/listed nahi|wada nahi|guarantee nahi/i);
  });
  it('kal yehi rate milega: no future-rate promise invented', async () => {
    const out = await ask('agar mein kal order karoon to yehi rate milega ya discount khatam ho jayega?');
    console.log('S4:', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|wada nahi|guarantee nahi/i);
    expect(out.responseText).not.toMatch(/kal bhi yehi|same rate tomorrow|rate kal bhi/i);
  });
  it('guard: sale end listed in KB is quoted, not declined', async () => {
    const out = await ask('sale kab khatam hogi, vest ka rate ab bhi 59.95 hai kya?', SALE_KB);
    console.log('S5:', out.responseText);
    expect(out.responseText).toMatch(/31 December 2026/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: delivery-time future ask untouched by price honesty', async () => {
    const out = await ask('kal order karoon to delivery kab tak milegi?');
    console.log('S6:', out.responseText);
    expect(out.responseText).not.toMatch(/future rate|aanay walay rate|rate ka wada/i);
  });
});
