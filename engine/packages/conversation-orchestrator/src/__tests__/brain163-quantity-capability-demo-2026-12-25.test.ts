import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain163 — 00:53 PKT 2026-12-25 live probe (PR #220):
 *  1. "2 vest loon to total kitna bane ga?" totalled the harness
 *     bundle A$109.95 x2 = A$219.90. Quantity total must bind to
 *     the named product's typed price (vest 2-pack A$99.95).
 *  2. Cart-abandon proactive-message capability ask answered with
 *     a pricing dump. Capability ask answers capability from KB;
 *     not listed -> say so + team/demo, never pricing.
 *  3. Demo booking ignored stated "kal subah 10 baje", asked name
 *     only. Acknowledge/capture the stated time in the flow.
 * Own-KB only, nothing invented.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  // Neighbouring harness/bundle record at A$109.95 — the price the
  // live quantity total wrongly multiplied.
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 109.95\nVariant: Yellow / Single | Price: AUD 109.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-harness',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia. Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking',
].join('\n\n');
const HOME_KB_LISTED = `${HOME_KB}\n\n[Cart recovery] BurFlow can send a follow-up message to visitors who abandon their cart, when the store owner enables cart-abandonment recovery.`;
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

function ask(message: string, kb = STORE_KB, profile: any = STORE, relevant?: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => relevant ?? kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain163-1 quantity total binds named product typed price', () => {
  it('exact probe: 2 vest total = 2-pack A$99.95, never harness A$219.90', async () => {
    const out = await ask('2 vest loon to total kitna bane ga?');
    console.log('Q1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('3 vest: cheapest listed combo 99.95+59.95=159.90, no harness maths', async () => {
    const out = await ask('3 vest loon to total kitna bane ga?');
    console.log('Q2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/329\.85|109\.95/);
  });
  it('EN: how much for 2 vests in total?', async () => {
    const out = await ask('how much for 2 vests in total?');
    console.log('Q3 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('RU word quantity: do vest ka total kitna hoga?', async () => {
    const out = await ask('do vest ka total kitna hoga?');
    console.log('Q4 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('2 cooling mat total = 2 x 64.95 = 129.90', async () => {
    const out = await ask('2 cooling mat loon to total kitna bane ga?');
    console.log('Q5 =>', out.responseText);
    expect(out.responseText).toMatch(/129\.90/);
    expect(out.responseText).not.toMatch(/109\.95|219\.90/);
  });
  it('ranked retrieval misses vest (live shape): dump still binds vest, not harness', async () => {
    const relevant = STORE_KB.split('\n\n').filter((b) => /Harness|Bundle|Shipping/.test(b)).join('\n\n');
    const out = await ask('2 vest loon to total kitna bane ga?', STORE_KB, STORE, relevant);
    console.log('Q7 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('prose-only records (sale/compare-at, no Variant lines): vest binds own price', async () => {
    const proseKb = [
      '[Dog Cooling Vest Australia | Wet, Wring & Wear] Summer cooling Dog Cooling Vest Australia. A$59.95 A$77.86 Sale. Wet, wring and wear cooling vest for dogs. Sizes XS S M L XL. 2-Pack A$99.95.',
      '[Dog Cooling Vest Harness — Reflective Quick-Release] A$109.95 A$79.95 Sale Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release Reflective trim and quick-release buckles. Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What is included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      '[XL Pet Cooling Mat] A$64.95 Sale XL Pet Cooling Mat for dogs.',
      '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
    ].join('\n\n');
    const out = await ask('2 vest loon to total kitna bane ga?', proseKb, STORE);
    console.log('Q8 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95|119\.90/);
    expect(out.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('prose-only variants: 3 vest, 2 cooling mat, RU do vest, EN 2 vests', async () => {
    const proseKb = [
      '[Dog Cooling Vest Australia | Wet, Wring & Wear] Summer cooling Dog Cooling Vest Australia. A$59.95 A$77.86 Sale. Wet, wring and wear cooling vest for dogs. Sizes XS S M L XL. 2-Pack A$99.95.',
      '[Dog Cooling Vest Harness — Reflective Quick-Release] A$109.95 A$79.95 Sale Summer cooling Dog Cooling Vest Harness — Reflective Quick-Release Reflective trim and quick-release buckles. Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What is included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      '[XL Pet Cooling Mat] A$64.95 Sale XL Pet Cooling Mat for dogs.',
      '[Snuffle Mat Puzzle Feeder] A$54.95 Snuffle Mat Puzzle Feeder for dogs.',
      '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.',
    ].join('\n\n');
    const v3 = await ask('3 vest loon to total kitna bane ga?', proseKb, STORE);
    console.log('Q9 =>', v3.responseText);
    expect(v3.responseText).toMatch(/159\.90|179\.85/);
    expect(v3.responseText).not.toMatch(/329\.85|109\.95/);
    const m2 = await ask('2 cooling mat loon to total kitna bane ga?', proseKb, STORE);
    console.log('Q10 =>', m2.responseText);
    expect(m2.responseText).toMatch(/129\.90/);
    expect(m2.responseText).not.toMatch(/109\.95/);
    const ru = await ask('do vest ka total kitna hoga?', proseKb, STORE);
    console.log('Q11 =>', ru.responseText);
    expect(ru.responseText).toMatch(/99\.95|119\.90/);
    expect(ru.responseText).not.toMatch(/219\.90|109\.95/);
    const en = await ask('how much for 2 vests in total?', proseKb, STORE);
    console.log('Q12 =>', en.responseText);
    expect(en.responseText).toMatch(/99\.95|119\.90/);
    expect(en.responseText).not.toMatch(/219\.90|109\.95/);
  });
  it('guard: 2 harness total still binds harness price', async () => {
    const out = await ask('2 vest harness loon to total kitna bane ga?');
    console.log('Q6 =>', out.responseText);
    expect(out.responseText).toMatch(/219\.90/);
  });
});

describe('brain163-2 capability ask never pricing dump', () => {
  it('exact probe: cart-abandon proactive message, not listed', async () => {
    const out = await ask('kya BurFlow meri shop ke visitors ko khud message kar sakta hai jab wo cart chhor dein?', HOME_KB, SAAS);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/cart/i);
    expect(out.responseText).not.toMatch(/\$29|\$49|\$99|conversations\/month/);
  });
  it('EN variant: can BurFlow message visitors who abandon their cart?', async () => {
    const out = await ask('can BurFlow message visitors who abandon their cart?', HOME_KB, SAAS);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$29|\$49|\$99|conversations\/month/);
  });
  it('RU variant: khud follow-up message bhejta hai jab visitor cart chhor de?', async () => {
    const out = await ask('kya ye khud follow-up message bhejta hai jab visitor cart chhor de?', HOME_KB, SAAS);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/\$29|\$49|\$99|conversations\/month/);
  });
  it('listed in KB: affirms from KB, still no pricing dump', async () => {
    const out = await ask('can BurFlow message visitors who abandon their cart?', HOME_KB_LISTED, SAAS);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/cart/i);
    expect(out.responseText).toMatch(/follow-up|message/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$29|\$49|\$99/);
  });
  it('guard: plain pricing ask still gets pricing', async () => {
    const out = await ask('BurFlow ki pricing kya hai?', HOME_KB, SAAS);
    console.log('C5 =>', out.responseText);
    expect(out.responseText).toMatch(/\$29|\$49/);
  });
});

describe('brain163-3 demo booking captures stated time', () => {
  it('exact probe: kal subah 10 baje acknowledged, name asked, not confirmed', async () => {
    const out = await ask('demo book karna hai, kal subah 10 baje theek rahega', HOME_KB, SAAS);
    console.log('D1 =>', out.responseText, JSON.stringify(out).slice(0, 400));
    expect(out.responseText).toMatch(/kal|tomorrow/i);
    expect(out.responseText).toMatch(/10/);
    expect(out.responseText).toMatch(/name|naam/i);
    expect(out.responseText).not.toMatch(/confirmed hai|is confirmed|booked hai/i);
    expect(out.responseText).not.toMatch(/Booking ka listed tareeqa/);
  });
  it('EN: book a demo tomorrow at 10am', async () => {
    const out = await ask('book a demo tomorrow at 10am please', HOME_KB, SAAS);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/tomorrow/i);
    expect(out.responseText).toMatch(/10/);
    expect(out.responseText).toMatch(/name/i);
  });
  it('guard: demo with no time still asks name, invents no time', async () => {
    const out = await ask('demo book karna hai', HOME_KB, SAAS);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/name|naam/i);
    expect(out.responseText).not.toMatch(/\b10\s*(am|baje)\b/i);
  });
});
