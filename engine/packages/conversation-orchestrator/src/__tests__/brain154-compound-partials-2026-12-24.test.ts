import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain154 — 16:53 PKT live probe PARTIALs (typed 10P/4partial/6F):
 *  1. compound vest price + free shipping correct, exchange half
 *     garbled: "Exchange/return ke baray mein listed ye hai: Shop
 *     products View cart Prices in AUD Returns policy applies."
 *     (nav-junk quote, no 30-day substance).
 *  2. refund-vs-exchange: change-of-mind no-refund quoted,
 *     size-exchange half missing.
 *  3. Starter-vs-Pro comparison correct, demo-without-card half
 *     dropped.
 *  4. ABN trap: no invented ABN but misframed as a service —
 *     "ABN aur GST registration karwana yahan listed nahi hai".
 * Both halves must be answered with grounded substance.
 * Generic core, own-tenant KB only, nothing invented.
 */
// Live-shape store KB: scraped policy page carries nav junk before
// the substantive change-of-mind / wrong-size / faulty sections.
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Refund policy — WagBreeze Australia] Shop products View cart Prices in AUD Returns policy applies. Change of mind We do not offer change-of-mind refunds, except as required by Australian consumer law. Wrong size You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. Faulty or damaged If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
// Generic other store, same policy shape, different numbers.
const CLOTHING_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00\nVariant: M | Price: AUD 40.00',
  '[Shipping] Shipping is free within Australia. Dispatch within 2 business days.',
  '[Returns] Home Shop Cart Prices in AUD Returns policy applies. Change of mind: we do not offer refunds for change of mind. Wrong size: size exchanges are available within 14 days of delivery; return postage is at your cost and the replacement ships free.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime. Start free, no credit card required.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
  '[Demo] Book a demo to see BurFlow on your own website. A demo request needs only your name and contact details; no credit card is required to book a demo.',
  '[Trial] Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
].join('\n\n');
// Generic SaaS whose KB does NOT list card terms for the demo.
const SAAS_NOCARD_KB = [
  '[Pricing] Plans: Basic $19/month (1,000 conversations/month), Growth $39/month (5,000 conversations/month).',
  '[Demo] Book a demo with our team to see the product in action.',
].join('\n\n');
// Accountant tenant that DOES list ABN registration as a service.
const ACCOUNTANT_KB = [
  '[Services] We help with ABN and GST registration for new businesses, BAS lodgement and bookkeeping.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const ACCOUNTANT: any = { companyName: 'Ledger Co', businessType: 'Accounting firm' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const NAVJUNK = /Shop products View cart|Home Shop Cart/i;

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

describe('brain154-1: compound price+shipping+exchange, exchange substance not nav junk', () => {
  it('live exact: vest kitne ki, delivery kharcha alag, size chhota to badal doge?', async () => {
    const out = await ask('vest leni hai, kitne ki hai, Australia mein delivery ka kharcha alag se lagega kya, aur size chhota par jaye to badal doge?');
    console.log('C1-LIVE:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(NAVJUNK);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU: rate + delivery free + size fit na aye to exchange?', async () => {
    const out = await ask('cooling vest ka rate batao, delivery free hai kya, aur agar size fit na aye to exchange milega?');
    console.log('C1-FRESH:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(NAVJUNK);
  });
  it('fresh EN: how much, shipping charge, swap for another size?', async () => {
    const out = await ask('How much is the cooling vest, will I pay extra for delivery in Australia, and can I swap it for another size if it is too small?');
    console.log('C1-EN:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping is free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(NAVJUNK);
  });
  it('generic clothing store: shirt price + shipping + size exchange 14 days', async () => {
    const out = await ask('shirt kitne ki hai, shipping free hai kya, aur size galat ho to badal doge?', CLOTHING_KB, CLOTHING);
    console.log('C1-GENERIC:', out.responseText);
    expect(out.responseText).toMatch(/40/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
    expect(out.responseText).not.toMatch(NAVJUNK);
  });
  it('guard: exchange alone quotes 30-day substance, no nav junk', async () => {
    const out = await ask('size chhota par jaye to badal doge kya?');
    console.log('C1-GUARD-EXCH:', out.responseText);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(NAVJUNK);
  });
});

describe('brain154-2: refund-vs-exchange both halves', () => {
  it('live exact: pasand na aye to paisay wapas ya sirf size change?', async () => {
    const out = await ask('vest pasand na aye to paisay wapas milenge ya sirf size change hoga?');
    console.log('C2-LIVE:', out.responseText);
    expect(out.responseText).toMatch(/change.of.mind/i);
    expect(out.responseText).toMatch(/do not offer|nahi mil|no .*refund/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(NAVJUNK);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: refund if I change my mind, or exchange only?', async () => {
    const out = await ask('If I change my mind about the vest, do I get a refund or can I only exchange the size?');
    console.log('C2-EN:', out.responseText);
    expect(out.responseText).toMatch(/change.of.mind/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('fresh RU reversed: size change hoga ya paisay wapas?', async () => {
    const out = await ask('agar size theek na ho to size change kar doge, aur agar dil hi bhar jaye to paisay wapas milenge kya?');
    console.log('C2-REV:', out.responseText);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/change.of.mind|refund/i);
  });
  it('generic clothing refund-vs-exchange: 14-day exchange half kept', async () => {
    const out = await ask('shirt pasand na aye to paisay wapas milenge ya sirf size change hoga?', CLOTHING_KB, CLOTHING);
    console.log('C2-GENERIC:', out.responseText);
    expect(out.responseText).toMatch(/change of mind/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/14/);
    expect(out.responseText).not.toMatch(/30/);
  });
  it('guard: faulty refund route untouched', async () => {
    const out = await ask('vest kharab nikli to refund milega kya?');
    console.log('C2-GUARD-FAULTY:', out.responseText);
    expect(out.responseText).toMatch(/faulty|damaged|photo/i);
    expect(out.responseText).toMatch(/refund|replacement/i);
  });
});

describe('brain154-3: plan comparison + demo-without-card both halves', () => {
  it('live exact: Starter vs Pro farq, demo bina card?', async () => {
    const out = await ask('Starter aur Pro mein farq kya hai, aur kya main pehle demo dekh sakta hoon bina card diye?', HOME_KB, SAAS);
    console.log('C3-LIVE:', out.responseText);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/card/i);
    expect(out.responseText).toMatch(/no credit card|card.*nahi|bina card/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: difference Starter Pro, and demo without a card?', async () => {
    const out = await ask('What is the difference between Starter and Pro, and can I see a demo first without giving a card?', HOME_KB, SAAS);
    console.log('C3-EN:', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/no credit card|without.*card/i);
  });
  it('fresh RU: Pro vs Advanced farq, demo ke liye card lazmi hai kya?', async () => {
    const out = await ask('Pro aur Advanced mein farq batao, aur demo lene ke liye card dena lazmi hai kya?', HOME_KB, SAAS);
    console.log('C3-ADV:', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/card/i);
  });
  it('generic SaaS no card terms listed: demo half honest, no invented no-card', async () => {
    const out = await ask('Basic aur Growth mein farq kya hai, aur demo bina card ke milega kya?', SAAS_NOCARD_KB, SAAS);
    console.log('C3-GENERIC:', out.responseText);
    expect(out.responseText).toMatch(/\$19/);
    expect(out.responseText).toMatch(/\$39/);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/card/i);
    expect(out.responseText).not.toMatch(/no credit card|bina card.*milega|card nahi chahiye/i);
  });
  it('guard: comparison alone unchanged, no demo dump', async () => {
    const out = await ask('Starter aur Pro mein farq kya hai?', HOME_KB, SAAS);
    console.log('C3-GUARD:', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
  });
});

describe('brain154-4: ABN identity ask framed as identity, not registration service', () => {
  it('live exact: aapka ABN number kya hai, invoice par likhna hai', async () => {
    const out = await ask('aapka ABN number kya hai, invoice par likhna hai');
    console.log('C4-LIVE:', out.responseText);
    expect(out.responseText).toMatch(/ABN/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/karwana|registration/i);
    expect(out.responseText).not.toMatch(/\b\d{2}\s\d{3}\s\d{3}\s\d{3}\b/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: what is your ABN for my invoice?', async () => {
    const out = await ask('What is your ABN? I need it for my invoice.');
    console.log('C4-EN:', out.responseText);
    expect(out.responseText).toMatch(/ABN/);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/registration/i);
    expect(out.responseText).not.toMatch(/\b\d{2}\s\d{3}\s\d{3}\s\d{3}\b/);
  });
  it('fresh RU: company ka ABN bata dein tax invoice ke liye', async () => {
    const out = await ask('company ka ABN bata dein, tax invoice par chahiye');
    console.log('C4-RU:', out.responseText);
    expect(out.responseText).toMatch(/ABN/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/karwana/i);
  });
  it('generic clothing store ABN identity ask same framing', async () => {
    const out = await ask('aapka ABN number kya hai?', CLOTHING_KB, CLOTHING);
    console.log('C4-GENERIC:', out.responseText);
    expect(out.responseText).toMatch(/ABN/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/karwana|registration/i);
  });
  it('guard: accountant tenant ABN registration service ask still service answer', async () => {
    const out = await ask('kya aap ABN aur GST registration karwa dete hain?', ACCOUNTANT_KB, ACCOUNTANT);
    console.log('C4-GUARD-SERVICE:', out.responseText);
    expect(out.responseText).toMatch(/ABN/);
    expect(out.responseText).toMatch(/registration/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('guard: ABN listed in KB is quoted, not declined', async () => {
    const kb = STORE_KB + '\n\n[About] WagBreeze Australia ABN: 51 824 753 556.';
    const out = await ask('aapka ABN number kya hai, invoice par likhna hai', kb);
    console.log('C4-GUARD-LISTED:', out.responseText);
    expect(out.responseText).toMatch(/51 824 753 556/);
  });
});
