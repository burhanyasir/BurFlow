import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1753 (2026-12-27, live PR #238): (1) typed '3 cooling vest
 * lun to total kitna hoga?' on WagBreeze dumped the Vest+Bandana
 * bundle record (A$74.90, "What's included: 1 x vest and 1 x
 * bandana 2-pack") with NO total. Correct 3 = 2-pack+single =
 * A$159.90. Class: a quantity-total ask for a named product binds
 * that product's own single/pack records; a bundle containing it
 * plus another item never substitutes for the total. (2) homepage
 * annual ask answers exact $278/$470/$950 saving $70/$118/$238
 * but appends contradictory 'Team se confirm kar dein — main team
 * se connect kar dunga.' tail. Exact listed answer gets no
 * uncertainty/handoff tail; unlisted stays honest.
 */
// Live-shaped: single card, 2-pack card, vest+bandana bundle card,
// bandana own card, harness sibling, shipping.
const WAG_BUNDLE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M | Price: AUD 59.95 | Availability: In stock\nChristmas Sale ends 31 Dec 2026.',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest + Bandana Bundle] Product: Dog Cooling Vest + Dog Cooling Bandana Bundle\nChristmas Sale: A$74.90 (A$84.90 bought separately)\nWhat\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock',
  '[Dog Cooling Bandana 2-Pack] Product: Dog Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: M | Price: AUD 24.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
// Generic tenant: socks single+3-pack+mug bundle, candle single.
const GEN_BUNDLE_KB = [
  '[Test General Store] Test General Store. Free shipping.',
  '[Cotton Socks] Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock',
  '[Cotton Socks 3-Pack] Product: Cotton Socks 3-Pack\nPrice: USD 24.00\nVariant: Default | Price: USD 24.00 | Availability: In stock',
  '[Cotton Socks + Ceramic Mug Bundle] Product: Cotton Socks + Ceramic Mug Bundle\nSale: $19.95 ($25.00 bought separately)\nWhat\'s included: 1 x Cotton Socks and 1 x Ceramic Mug.\nPrice: USD 19.95\nVariant: Default | Price: USD 19.95 | Availability: In stock',
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 15.00\nVariant: Default | Price: USD 15.00 | Availability: In stock',
  '[Shipping policy] Shipping is free. Delivery takes 3-5 business days.',
].join('\n\n');
// Live Whop-scrape shape: prices only inside Description sale
// lines, no typed Price: lines; bundle record present.
const WAG_DESC_KB = [
  '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest\nDescription: Christmas Sale: A$59.95, free shipping Australia-wide. Wet, wring and wear.',
  '[Dog Cooling Vest 2-Pack — WagBreeze Australia] Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.',
  "[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: 74.90",
  '[Shipping Policy — WagBreeze Australia] Shipping is free Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
].join('\n');
const HOME = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Billing] Annual billing (save 20%): Starter $278, Pro $470, Advanced $950 per year.',
].join('\n\n');
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const GEN: any = { companyName: 'Test General Store', businessType: 'retail', industry: 'Retail store' };
const HOME_PROFILE: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt1753 quantity total never binds a bundle record', () => {
  it('exact live RU ask: 3 cooling vest = 159.90, no bundle dump', async () => {
    const out = await ask('3 cooling vest lun to total kitna hoga?', WAG_BUNDLE_KB, WAG);
    console.log('Q1 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/74\.90|84\.90/);
    expect(out.responseText).not.toMatch(NO_BAD);
  });
  it('EN: how much for 3 cooling vests = 159.90', async () => {
    const out = await ask('How much for 3 cooling vests in total?', WAG_BUNDLE_KB, WAG);
    console.log('Q2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('2 vests = 99.95 2-pack beside bundle record', async () => {
    const out = await ask('2 cooling vest lun to total kitna hoga?', WAG_BUNDLE_KB, WAG);
    console.log('Q3 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/74\.90|119\.90/);
  });
  it('4 vests = 199.90 beside bundle record', async () => {
    const out = await ask('4 cooling vest lun to total kitna hoga?', WAG_BUNDLE_KB, WAG);
    console.log('Q4 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('chip-equivalent price ask: vest price 59.95, not bundle 74.90', async () => {
    const out = await ask('What is the price of the Dog Cooling Vest?', WAG_BUNDLE_KB, WAG);
    console.log('Q5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('bundle ask itself still answers bundle price (guard)', async () => {
    const out = await ask('Dog Cooling Vest + Bandana bundle ki price kya hai?', WAG_BUNDLE_KB, WAG);
    console.log('Q6 =>', out.responseText);
    expect(out.responseText).toMatch(/74\.90/);
  });
  it('generic tenant: 4 socks = 3-pack+single 34.00, no bundle dump', async () => {
    const out = await ask('How much for 4 cotton socks in total?', GEN_BUNDLE_KB, GEN);
    console.log('Q7 =>', out.responseText);
    expect(out.responseText).toMatch(/34\.00/);
    expect(out.responseText).not.toMatch(/19\.95/);
  });
  it('desc-only live shape: 3 vests = 159.90 pack+single, no bundle, no tail', async () => {
    const out = await ask('3 cooling vest lun to total kitna hoga?', WAG_DESC_KB, WAG);
    console.log('Q9 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/74\.90|179\.85/);
    expect(out.responseText).not.toMatch(/confirm kar dein|connect kar dunga/i);
  });
  it('desc-only EN: 2 vests = 99.95', async () => {
    const out = await ask('How much for 2 cooling vests in total?', WAG_DESC_KB, WAG);
    console.log('Q10 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/74\.90|119\.90/);
    expect(out.responseText).not.toMatch(/confirm with the team|connect you/i);
  });
  it('generic tenant RU: 2 mug = 30.00', async () => {
    const out = await ask('2 ceramic mug lun to total kitna hoga?', GEN_BUNDLE_KB, GEN);
    console.log('Q8 =>', out.responseText);
    expect(out.responseText).toMatch(/30\.00/);
    expect(out.responseText).not.toMatch(/19\.95/);
  });
});

describe('hunt1753 annual exact answer carries no handoff tail', () => {
  it('exact live RU ask: exact figures, no confirm/connect tail', async () => {
    const out = await ask('annual billing par kitni bachat hogi?', HOME, HOME_PROFILE);
    console.log('A1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$950/);
    expect(out.responseText).toMatch(/\$70\b/);
    expect(out.responseText).toMatch(/\$118\b/);
    expect(out.responseText).toMatch(/\$238\b/);
    expect(out.responseText).not.toMatch(/confirm kar dein|connect kar dunga|listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(NO_BAD);
  });
  it('EN annual saving: exact, no handoff tail', async () => {
    const out = await ask('How much do I save with annual billing compared to monthly?', HOME, HOME_PROFILE);
    console.log('A2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$278/);
    expect(out.responseText).not.toMatch(/confirm with the team|connect you|not listed/i);
  });
  it('guard unlisted annual: honest decline kept', async () => {
    const kb = [
      '[ChatPilot] ChatPilot — AI support agent for online stores.',
      '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month). Billed monthly, cancel anytime.',
    ].join('\n\n');
    const out = await ask('annual billing par kitni bachat hogi?', kb, { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' });
    console.log('A3 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/\$278|\$70\b/);
  });
});
