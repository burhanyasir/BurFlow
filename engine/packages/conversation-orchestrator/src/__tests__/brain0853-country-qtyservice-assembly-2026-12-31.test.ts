import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 08:53 PKT 2026-12-31 live fails (PR #260 aa53923):
 * (1) WAG: visitor in New Zealand asks delivery+shipping; reply
 *     only quoted Australia free shipping, never addressed NZ.
 *     A named delivery country different from the tenant's listed
 *     shipping country must be answered honestly (not listed /
 *     cannot confirm), listed country only as context.
 * (2) CONS: "3 strategy sessions ... total kitna" full decline,
 *     though 1xUS$150 and 2x=US$300 work. Quantity x listed
 *     service price must total for any N, with equation.
 * (3) FURN: sofa assembly ask -> forced sofa+assembly total
 *     £848, then contradictory "assembly ... listed nahi" and
 *     products listed as services. Assembly GBP 49 IS a listed
 *     service in the demo KB (assembly policy record).
 */
const WAG = [
  'Product: Shop the Cooling Vest\nPrice: AUD 59.95\nDetails: Cooling vest for dogs. Check the size guide on the product page for the best fit.',
  '[Shipping] Free shipping Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
  '[Exchange policy] If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');
const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call.',
  '[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consulting' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain0853 named delivery country vs listed shipping country', () => {
  it('exact live shape: New Zealand named, not listed, AU only as context', async () => {
    const o = await ask('mein New Zealand mein hun, cooling vest wahan deliver ho jayega aur shipping kitni hogi?', WAG, WAG_P);
    console.log('NZ =>', o.responseText);
    expect(o.responseText).toMatch(/New Zealand/i);
    expect(o.responseText).toMatch(/listed nahi|confirm nahi|not listed|cannot confirm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('neighbour: Canada named', async () => {
    const o = await ask('I am in Canada, can you deliver the cooling vest here and what is shipping?', WAG, WAG_P);
    console.log('CANADA =>', o.responseText);
    expect(o.responseText).toMatch(/Canada/i);
    expect(o.responseText).toMatch(/not listed|cannot confirm|listed nahi/i);
  });
  it('neighbour: UAE / Dubai Roman Urdu', async () => {
    const o = await ask('mein UAE mein hun, vest Dubai deliver ho jayega kya, shipping kitni hogi?', WAG, WAG_P);
    console.log('UAE =>', o.responseText);
    expect(o.responseText).toMatch(/UAE|Dubai/i);
    expect(o.responseText).toMatch(/listed nahi|confirm nahi|not listed/i);
  });
  it('guard: Australia ask still answers free shipping, no not-listed decline', async () => {
    const o = await ask('mein Australia mein hun, cooling vest ki shipping kitni hogi?', WAG, WAG_P);
    console.log('AU =>', o.responseText);
    expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).not.toMatch(/Australia[^.]*listed nahi/i);
  });
  it('guard: plain shipping ask unchanged', async () => {
    const o = await ask('shipping kitni hai aur delivery kitne din mein hogi?', WAG, WAG_P);
    console.log('SHIP PLAIN =>', o.responseText);
    expect(o.responseText).toMatch(/free/i);
    expect(o.responseText).toMatch(/7-17/);
  });
});

describe('brain0853 quantity x listed service price total', () => {
  it('exact live shape: 3 strategy sessions = US$450 with equation', async () => {
    const o = await ask('mujhe 3 strategy sessions book karne hain, total kitna hoga?', CONS, CONS_P);
    console.log('3 SESSIONS =>', o.responseText);
    expect(o.responseText).toContain('450');
    expect(o.responseText).toContain('150');
    expect(o.responseText).not.toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('neighbour: 4 sessions = US$600', async () => {
    const o = await ask('mujhe 4 strategy sessions book karne hain, total kitna hoga?', CONS, CONS_P);
    console.log('4 SESSIONS =>', o.responseText);
    expect(o.responseText).toContain('600');
    expect(o.responseText).not.toMatch(/listed nahi/i);
  });
  it('neighbour EN: five sessions spelled out = US$750', async () => {
    const o = await ask('I want to book five strategy sessions, what is the total?', CONS, CONS_P);
    console.log('5 SESSIONS =>', o.responseText);
    expect(o.responseText).toContain('750');
  });
  it('guard: 2 sessions still US$300, 1 session US$150', async () => {
    const two = await ask('mujhe 2 strategy sessions book karne hain, total kitna hoga?', CONS, CONS_P);
    console.log('2 SESSIONS =>', two.responseText);
    expect(two.responseText).toContain('300');
    const one = await ask('strategy session ki price kitni hai?', CONS, CONS_P);
    expect(one.responseText).toContain('150');
  });
});

describe('brain0853 assembly service charge, no contradiction', () => {
  it('exact live shape: assembly £49 clean, no forced total, no listed-nahi contradiction', async () => {
    const o = await ask('sofa ki assembly aap kar dete ho ya mujhe karni hogi, charges kitne hain?', FURN, FURN_P);
    console.log('SOFA ASSEMBLY =>', o.responseText);
    expect(o.responseText).toContain('49');
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).not.toMatch(/848/);
    expect(o.responseText).not.toMatch(/assembly[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('neighbour: oak table assembly charge', async () => {
    const o = await ask('oak dining table ki assembly aap kar dete ho ya mujhe karni hogi, charges kitne hain?', FURN, FURN_P);
    console.log('OAK ASSEMBLY =>', o.responseText);
    expect(o.responseText).toContain('49');
    expect(o.responseText).not.toMatch(/398|assembly[^.]*listed nahi/i);
  });
  it('neighbour EN: do you assemble the sofa, what does it cost', async () => {
    const o = await ask('Do you assemble the sofa for me or do I have to do it myself, and what are the charges?', FURN, FURN_P);
    console.log('SOFA ASSEMBLY EN =>', o.responseText);
    expect(o.responseText).toContain('49');
    expect(o.responseText).not.toMatch(/848|not listed|not in the listed|listed services here are: Fabric/i);
  });
  it('guard: explicit total with assembly still totals', async () => {
    const o = await ask('sofa assembly samet total kitna parega?', FURN, FURN_P);
    console.log('SOFA+ASSEMBLY TOTAL =>', o.responseText);
    expect(o.responseText).toContain('848');
  });
  it('guard: services list does not list products as services', async () => {
    const o = await ask('aap ki services kya kya hain?', FURN, FURN_P);
    console.log('SERVICES =>', o.responseText);
    expect(o.responseText).not.toMatch(/services[^.]*Fabric Sofa/i);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toContain('49');
  });
});
