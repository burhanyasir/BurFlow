import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0553 (05:53 PKT 2026-12-26 live probe + VM visual, PR #230):
 *  #2 HOME wrong-premise "bilkul free hai hamesha ke liye
 *     unlimited chats" -> English canned deflection, premise
 *     never corrected.
 *  #5 WAG vest+XL mat two-product total -> vest never bound,
 *     total A$124.90 never given, shipping self-contradiction
 *     (ELEC/REST totals worked same run).
 *  #21 DENT senior-citizen discount -> old-pet suitability
 *     (cross-vertical leak), discount never addressed.
 *  #24 CONS "strategy consultation nahi chahiye, koi aur
 *     service" -> negated Strategy US$150 pushed back.
 *  VM HOME sequence: after pricing chip, "Pro plan mein
 *     Starter se zyada kya milta hai?" -> Starter vs Free,
 *     Pro never mentioned (history poisons named-pair bind).
 * Typed class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, cancel anytime.',
].join('\n\n');
// Scanner shape: long marketing titles + harness sibling.
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
].join('\n\n');
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat.',
].join('\n\n');
const DENT_DISCOUNT_KB = DENT_KB + '\n\n[Discounts] Senior citizens receive a 10% discount on dental checkups.';
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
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
const FASH_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const FASH: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
function ask(message: string, kb: string, profile: any, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|team reach out|someone from our team/i;
const CORRECTION = /sahi nahi|yeh sahi nahi|not (correct|true|accurate)|isn'?t (correct|true)|nahi hai|nahin hai/i;

describe('brain0553 #2 wrong-premise correction from listed facts', () => {
  it('exact HOME: free-forever-unlimited corrected with plan limits', async () => {
    const out = await ask('suna hai BurFlow bilkul free hai hamesha ke liye unlimited chats ke saath, ye sahi hai kya?', HOME_KB, HOME);
    console.log('W1 =>', out.responseText);
    expect(out.responseText).toMatch(CORRECTION);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/\$0|\$29|Starter/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant HOME: is it free forever with unlimited chats?', async () => {
    const out = await ask('I heard BurFlow is completely free forever with unlimited chats, is that true?', HOME_KB, HOME);
    console.log('W2 =>', out.responseText);
    expect(out.responseText).toMatch(CORRECTION);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic ELEC lifetime warranty premise corrected to listed 2-year', async () => {
    const out = await ask('suna hai headphones par lifetime warranty milti hai, ye sahi hai kya?', ELEC_KB, ELEC);
    console.log('W3 =>', out.responseText);
    expect(out.responseText).toMatch(/2-year|2 saal|2 years/i);
    expect(out.responseText).toMatch(CORRECTION);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard true premise: Free plan $0 hai na, 100 conversations?', async () => {
    const out = await ask('Free plan $0 hai na, 100 conversations ke saath?', HOME_KB, HOME);
    console.log('W4 =>', out.responseText);
    expect(out.responseText).toMatch(/\$0|100/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard plain pricing ask unchanged', async () => {
    const out = await ask('BurFlow ki pricing kya hai?', HOME_KB, HOME);
    console.log('W5 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0553 #5 two-product total binds both items (scanner KB)', () => {
  it('exact WAG: vest + XL mat total A$124.90, free shipping once', async () => {
    const out = await ask('ek cooling vest aur ek XL cooling mat dono lun to shipping ke saath total kitna bane ga?', WAG_KB, WAG);
    console.log('T1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).not.toMatch(/shamil hai ya nahi[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant WAG: one vest and one XL mat, total with shipping?', async () => {
    const out = await ask('if I buy one cooling vest and one XL cooling mat, what is the total with shipping?', WAG_KB, WAG);
    console.log('T2 =>', out.responseText);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic FASH two-product total over free-shipping threshold', async () => {
    const out = await ask('ek denim jacket aur ek linen shirt dono lun to shipping ke saath total kitna bane ga?', FASH_KB, FASH);
    console.log('T3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).toMatch(/119\.90/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard single price ask WAG vest unchanged', async () => {
    const out = await ask('cooling vest ki price kya hai?', WAG_KB, WAG);
    console.log('T4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0553 #21 senior discount is discount facet, never pet suitability', () => {
  it('exact DENT: discount not-listed + £45 anchor, no pet', async () => {
    const out = await ask('senior citizens ko dental checkup par discount milta hai kya?', DENT_KB, DENT);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(/pet|boodhe/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant DENT: senior discount on a checkup?', async () => {
    const out = await ask('do senior citizens get a discount on a dental checkup?', DENT_KB, DENT);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/pet/i);
  });
  it('listed senior discount quoted: 10%', async () => {
    const out = await ask('senior citizens ko dental checkup par discount milta hai kya?', DENT_DISCOUNT_KB, DENT);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/10\s?%/);
    expect(out.responseText).not.toMatch(/pet|boodhe/i);
  });
  it('generic CONS senior discount not-listed, no pet leak', async () => {
    const out = await ask('senior citizens ko strategy consultation par discount milta hai kya?', CONS_KB, CONS);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/pet|boodhe/i);
  });
  it('guard genuine senior-pet suitability on WAG still pet answer', async () => {
    const out = await ask('boodhe dog ke liye XL cooling mat theek rahe ga kya?', WAG_KB, WAG);
    console.log('D5 =>', out.responseText);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0553 #24 negated service excluded, others offered', () => {
  it('exact CONS: strategy excluded, other services with prices', async () => {
    const out = await ask('mujhe strategy consultation nahi chahiye, koi aur service hai to us ki price batao', CONS_KB, CONS);
    console.log('N1 =>', out.responseText);
    expect(out.responseText).toMatch(/Discovery Call|Marketing Audit/i);
    expect(out.responseText).toMatch(/499|US\$0|\$0/);
    expect(out.responseText).not.toMatch(/Strategy Consultation ki (listed )?price US\$150/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant CONS: I do not want strategy, what else?', async () => {
    const out = await ask('I do not want the strategy consultation, what other services do you have and their prices?', CONS_KB, CONS);
    console.log('N2 =>', out.responseText);
    expect(out.responseText).toMatch(/Discovery Call|Marketing Audit/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic DENT negation: checkup nahi, koi aur service?', async () => {
    const out = await ask('mujhe dental checkup nahi chahiye, koi aur service hai to us ki price batao', DENT_KB, DENT);
    console.log('N3 =>', out.responseText);
    expect(out.responseText).toMatch(/Teeth Cleaning/i);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard non-negated service price ask unchanged', async () => {
    const out = await ask('strategy consultation ki price kya hai?', CONS_KB, CONS);
    console.log('N4 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0553 VM named-pair compare binds named plans despite history', () => {
  const pricingTurn = [{ message: 'View pricing', response: 'Plans: Free $0/month (100 conversations), Starter $29/month (3,000 conversations), Pro $49/month (10,000 conversations), Advanced $99/month (25,000 conversations).', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }];
  it('exact sequence: after pricing chip, Pro vs Starter', async () => {
    const out = await ask('Pro plan mein Starter se zyada kya milta hai?', HOME_KB, HOME, pricingTurn);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/49|10,?000/);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/29|3,?000/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('standalone named pair Pro vs Starter', async () => {
    const out = await ask('Pro plan mein Starter se zyada kya milta hai?', HOME_KB, HOME);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/49|10,?000/);
    expect(out.responseText).toMatch(/Starter/);
  });
  it('EN named pair after history: Advanced vs Pro', async () => {
    const out = await ask('what do I get in the Advanced plan compared to Pro?', HOME_KB, HOME, pricingTurn);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/99|25,?000/);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/49|10,?000/);
  });
});
