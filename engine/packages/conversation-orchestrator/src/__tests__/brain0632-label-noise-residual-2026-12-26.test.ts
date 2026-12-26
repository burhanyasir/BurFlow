import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0632 (05:53 PKT 2026-12-26 live probe PARTIALs, PR #230):
 * label-noise / residual appends beside a correct typed answer.
 *  #1 HOME student discount: correct honest answer, then tail
 *     "percent ki price yahan listed nahi hai" + full price list.
 *  #13 ELEC headphones+cable total: exact total, but contradictory
 *     preamble "USB-C Cable ke sath shipping shamil hai ya nahi,
 *     ye yahan listed nahi hai — shipping alag se bhi listed
 *     nahi hai" before quoting shipping/free.
 *  #23 CONS cheapest service: correct cheapest + list, then
 *     "saath ki price yahan listed nahi hai. aap sab services
 *     ki tafseel yahan listed nahi hai".
 * Class: a residual/label fragment (function words: percent,
 * saath, aap...) is treated as an unanswered facet and appended
 * as "<fragment> ki price/tafseel yahan listed nahi hai" after a
 * complete answer. Typed fix, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, cancel anytime.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Review of operations, delivered in 14 days.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Ongoing monthly advisory.',
].join('\n\n');
const FASH_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
].join('\n\n');
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const FASH: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
function ask(message: string, kb: string, profile: any, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
// Label-noise: a function-word fragment dressed as an unlisted item/facet.
const NOISE = /(^|\.\s)(percent|saath|aap|kitne|kya|aur|bhi|ke|ki|ka|mein|par|to|hai|hoga|batao|bata dein)\b[^.]{0,60}(ki price|ki tafseel) yahan listed nahi/i;
const CANNED = /tafseel mere paas|temporarily unavailable/i;

describe('brain0632 label-noise residual appends', () => {
  it('#1 exact HOME student discount: honest, no percent label-noise tail', async () => {
    const out = await ask('main student hun, Pro plan par student discount milega kya, kitne percent?', HOME_KB, HOME);
    console.log('L1 =>', out.responseText);
    expect(out.responseText).toMatch(/student|startup/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/percent ki price/i);
    expect(out.responseText).not.toMatch(NOISE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('#13 exact ELEC total: exact total, no contradictory shipping preamble', async () => {
    const out = await ask('wireless headphones aur USB-C cable dono lun to shipping ke saath total kitna hoga?', ELEC_KB, ELEC);
    console.log('L2 =>', out.responseText);
    expect(out.responseText).toMatch(/102\.98/);
    expect(out.responseText).not.toMatch(/shipping shamil hai ya nahi/i);
    expect(out.responseText).not.toMatch(/shipping alag se bhi listed nahi/i);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('#23 exact CONS cheapest: correct cheapest, no saath/tafseel noise', async () => {
    const out = await ask('aap ki sab services mein sab se sasti service konsi hai, price ke saath batao', CONS_KB, CONS);
    console.log('L3 =>', out.responseText);
    expect(out.responseText).toMatch(/Strategy Consultation/);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/saath ki price/i);
    expect(out.responseText).not.toMatch(/sab services ki tafseel yahan listed nahi/i);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('variant FASH cheapest with price ke saath: no noise', async () => {
    const out = await ask('aap ki sab products mein sab se sasti cheez konsi hai, price ke saath batao', FASH_KB, FASH);
    console.log('L4 =>', out.responseText);
    expect(out.responseText).toMatch(/Linen Shirt/);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).not.toMatch(/saath ki price/i);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('variant DENT student discount kitne percent: honest, no percent noise', async () => {
    const out = await ask('main student hun, teeth cleaning par student discount milega kya, kitne percent?', DENT_KB, DENT);
    console.log('L5 =>', out.responseText);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).not.toMatch(/percent ki price/i);
    expect(out.responseText).not.toMatch(NOISE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN CONS cheapest with price: no noise', async () => {
    const out = await ask('which is your cheapest service, tell me with the price please', CONS_KB, CONS);
    console.log('L6 =>', out.responseText);
    expect(out.responseText).toMatch(/Strategy Consultation/);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('guard genuine unlisted item price still honest-named', async () => {
    const out = await ask('running shoes ki price kya hai?', FASH_KB, FASH);
    console.log('L7 =>', out.responseText);
    expect(out.responseText).toMatch(/shoes/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guard plain price ask unchanged', async () => {
    const out = await ask('Strategy Consultation ki price kya hai?', CONS_KB, CONS);
    console.log('L8 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('variant CONS sab se mehngi service, price ke saath: no noise', async () => {
    const out = await ask('aap ki sab services mein sab se mehngi service konsi hai, price ke saath batao', CONS_KB, CONS);
    console.log('L10 =>', out.responseText);
    expect(out.responseText).toMatch(/Monthly Advisory/);
    expect(out.responseText).toMatch(/1200/);
    expect(out.responseText).not.toMatch(NOISE);
    expect(out.responseText).not.toMatch(/saath ki price|sab services ki tafseel/i);
  });
  it('guard genuine spec attribute facet still answered beside price', async () => {
    const out = await ask('wireless headphones ki battery kitne ghante chalti hai aur price kya hai?', ELEC_KB, ELEC);
    console.log('L11 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).toMatch(/battery/i);
    expect(out.responseText).not.toMatch(NOISE);
  });
  it('guard genuine compound price+unlisted facet both answered', async () => {
    const out = await ask('teeth cleaning ki price kya hai aur kya student discount milta hai?', DENT_KB, DENT);
    console.log('L9 =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).not.toMatch(/percent ki price|saath ki price/i);
  });
});
