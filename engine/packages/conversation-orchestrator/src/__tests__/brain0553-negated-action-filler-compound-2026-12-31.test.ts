import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { parseNegatedIntent } from '../advanced-sales';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Hunt 05:53 PKT 2026-12-31 (live aa53923) partials:
 * 1. Negated intent ignored: CONS "mujhe abhi consultation book
 *    NAHI karni, sirf ye batao strategy session kitne ka hai"
 *    answered US$150 but still pushed "appointment book karna
 *    hai to naam aur time bhej dein". parseNegatedIntent's noun
 *    list missed bare book/consultation/order, so neither the
 *    residual routing nor the CTA suppression ever engaged.
 * 2. Arithmetic compound: ELEC "17 aur 25 ka total kya hota
 *    hai? Waise headphones ki price bhi bata do" answered 42
 *    but declined "waise headphones bhi ki price listed nahi"
 *    although Wireless Headphones USD 89.99 is listed. Two
 *    causes: discourse fillers (waise/bhi) became subject words
 *    and tripped the majority-overlap guard, and record-shaped
 *    KB (title line, then "Price:" line) never paired subject
 *    with amount in the compound completion.
 */
const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call.',
  '[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const ELEC = '[Products] Product: Wireless Headphones\nPrice: USD 89.99\n[Products] Product: Bluetooth Speaker\nPrice: USD 49.99\nFree shipping on orders over USD 50.';
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[Features] Visitor behaviour tracking, lead capture, booking, dashboard analytics.',
].join('\n');

const CTA = /book karna hai to|naam aur time bhej|send your name|request note kar|demo book kar|shall i book|order karna hai to/i;

async function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: profile } as any);
  return out.responseText as string;
}
const cons = (m: string) => ask(m, CONS, { companyName: 'NorthPeak', businessType: 'consulting' });
const elec = (m: string) => ask(m, ELEC, { companyName: 'GadgetHub', businessType: 'ecommerce' });
const home = (m: string) => ask(m, HOME, { companyName: 'BurFlow', businessType: 'saas' });

describe('0553-1: explicit negation suppresses booking/order/demo CTA', () => {
  it('exact live CONS: price answered, no booking push', async () => {
    const out = await cons('mujhe abhi consultation book NAHI karni, sirf ye batao strategy session kitne ka hai');
    expect(out).toMatch(/150/);
    expect(out).not.toMatch(CTA);
  });
  it('negated order RU: price only, no order push', async () => {
    const out = await elec('mujhe abhi order nahi karna, sirf headphones ki price bata do');
    expect(out).toMatch(/89\.99/);
    expect(out).not.toMatch(CTA);
  });
  it('negated demo RU: plan price only, no demo push', async () => {
    const out = await home('demo book nahi karna, sirf pro plan ki price bata do');
    expect(out).toMatch(/\$49/);
    expect(out).not.toMatch(CTA);
  });
  it('negated booking EN: price only', async () => {
    const out = await cons("Please don't book a consultation, just tell me the strategy session price");
    expect(out).toMatch(/150/);
    expect(out).not.toMatch(CTA);
  });
  it('negated order EN: price only', async () => {
    const out = await elec("I don't want to order anything, just tell me the headphones price");
    expect(out).toMatch(/89\.99/);
    expect(out).not.toMatch(CTA);
  });
  it('positive booking still offers the booking step', async () => {
    const out = await cons('strategy session kitne ka hai, consultation book karna hai');
    expect(out).toMatch(/150/);
    expect(out).toMatch(/book karna hai to naam aur time/);
  });
  it('status reports are not negated intent (order not arrived / booking failing)', () => {
    expect(parseNegatedIntent('mera order nahi aaya, delivery kab hogi?').negated).toBe(false);
    expect(parseNegatedIntent('booking nahi ho rahi, help karo').negated).toBe(false);
    expect(parseNegatedIntent('mujhe abhi consultation book NAHI karni, sirf price batao').negated).toBe(true);
    expect(parseNegatedIntent('mujhe abhi consultation book NAHI karni, sirf price batao').residual)
      .toBe('sirf price batao');
  });
});

describe('0553-2: filler words do not corrupt compound product binding', () => {
  it('exact live ELEC: total 42 and listed headphones price', async () => {
    const out = await elec('17 aur 25 ka total kya hota hai? Waise headphones ki price bhi bata do');
    expect(out).toMatch(/42/);
    expect(out).toMatch(/89\.99/);
    expect(out).not.toMatch(/listed nahi/i);
  });
  it('arithmetic + other product, acha/bhi filler: speaker price bound', async () => {
    const out = await elec('9 aur 6 ka total kya hota hai? Acha speaker ki price bhi bata do');
    expect(out).toMatch(/15/);
    expect(out).toMatch(/49\.99/);
    expect(out).not.toMatch(/listed nahi/i);
  });
  it('filler variants at completion level: btw / zara / yaar', () => {
    for (const msg of [
      '17 aur 25 ka total kya hota hai? Btw headphones ki price bhi bata do',
      '17 aur 25 ka total kya hota hai? Zara headphones ki price bata dein',
      '17 aur 25 ka total kya hota hai? Yaar headphones ki price bhi bata do',
    ]) {
      const out = completeCompoundAnswer(msg, '17 aur 25 ka total 42 hota hai.', ELEC, 'roman-urdu');
      expect(out.text).toMatch(/89\.99/);
      expect(out.text).not.toMatch(/listed nahi/i);
    }
  });
  it('record-shaped service KB pairs title line with Price line', () => {
    const out = completeCompoundAnswer(
      '17 aur 25 ka total kya hota hai? Waise strategy consultation ki price bhi bata do',
      '17 aur 25 ka total 42 hota hai.', CONS, 'roman-urdu');
    expect(out.text).toMatch(/150/);
    expect(out.text).not.toMatch(/listed nahi/i);
  });
  it('unlisted product beside arithmetic still declines honestly, no sibling bind', async () => {
    const out = await elec('17 aur 25 ka total kya hota hai? Waise earbuds ki price bhi bata do');
    expect(out).toMatch(/42/);
    expect(out).toMatch(/listed nahi/i);
    expect(out).not.toMatch(/89\.99|49\.99/);
  });
});
