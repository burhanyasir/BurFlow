import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

/**
 * Compound 09:53 PKT 2026-12-31 (live aa53923) partials:
 * (1) ELEC "phone installment par mil sakta hai kya, monthly
 *     kitna parega?" -> honest installment decline THEN garble
 *     tail "monthly parega ki price yahan listed nahi hai."
 *     The monthly-amount clause is the installment facet's own
 *     half; period/function words (monthly/parega) are never a
 *     named thing whose price is declined.
 * (2) FURN "dining table ki dimensions kya hain aur kya woh
 *     stock mein hai abhi?" -> honest stock/dimensions THEN
 *     unrelated catalogue dump (Walnut Dining Table, Table
 *     Lamp, Dining Chair with prices) + repeated team offers.
 *     A facet-decline answer names at most the asked item and
 *     one clean next step, never sibling catalogue prices.
 * (3) FASH dress return quoted "galat size par delivery ke 30
 *     din ke andar exchange, return postage aap ko, replacement
 *     free" — the fashion demo KB lists only a size-exchange
 *     window (and a free EU return label in the fuller fixture),
 *     never customer-paid return postage / free replacement.
 *     Those terms were hardcoded in the generic core (one
 *     tenant's policy). Exchange terms must come from this
 *     tenant's own KB line; unlisted terms are never stated.
 */
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] Electronics store, prices in US dollars.',
  '[Smartphone X1] Product: Smartphone X1\nPrice: USD 499.00\nVariant: Default | Price: USD 499.00',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
  '[Warranty policy] 2-year warranty included.',
].join('\n\n');
const ELEC_INSTALLMENT_LISTED = [
  ELEC,
  '[Payment policy] Installments are available: pay in 12 monthly installments of USD 45.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 429.00\nVariant: 6-seater | Price: GBP 429.00 | Availability: In stock',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 45.00\nVariant: Default | Price: GBP 45.00 | Availability: In stock',
  '[Dining Chair] Product: Dining Chair\nPrice: GBP 79.00\nVariant: Single | Price: GBP 79.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
].join('\n\n');
const FURN_DIMS_LISTED = [
  FURN.replace('Variant: 6-seater | Price: GBP 349.00 | Availability: In stock',
    'Variant: 6-seater | Price: GBP 349.00 | Availability: In stock\nDetails: Dimensions are 180 x 90 x 75 cm.'),
].join('\n\n');
const FASH = [
  '[DEMO Modehaus Test Fashion Store] Fashion clothing, prices in euros, shipping within Europe.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 69.95\nVariant: M | Price: EUR 69.95 | Availability: In stock',
  '[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Delivery takes 3-5 business days within the European Union.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASH_14DAY = FASH.replace('within 30 days of delivery', 'within 14 days of delivery');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Returns policy] If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const FASH_P = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const ECHO_TAIL = /\b(monthly|mahina|parega|padega|qist|installment\w*|emi)\b[^.]*\bki price yahan listed nahi/i;

describe('compound0953 installment monthly amount never echoes as price facet', () => {
  it('exact live shape 1 end to end', async () => {
    const o = await ask('phone installment par mil sakta hai kya, monthly kitna parega?', ELEC, ELEC_P);
    console.log('INSTALLMENT E2E =>', o.responseText);
    expect(o.responseText).toMatch(/Qist|installment/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(ECHO_TAIL);
    expect(o.responseText).not.toMatch(/ki price yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    ['laptop qiston par mil sakta hai kya, mahina kitna parega?',
      'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'],
    ['can I pay for the phone in installments, how much monthly?',
      'Paying in installments is not listed here, so I cannot promise it.'],
    ['headphones EMI par milenge kya, har mahine kitna dena hoga?',
      'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta.'],
  ])('unseen monthly-amount neighbour: %s', (msg, ans) => {
    const lang = /can I/i.test(msg) ? 'en' : 'roman-urdu';
    const out = compoundTwoQuestionCompletion(msg, ELEC, lang as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    expect(text).not.toMatch(ECHO_TAIL);
    expect(text).not.toMatch(/ki price yahan listed nahi|price of (monthly|mahina)/i);
  });
  it('guard: explicit product price beside installment still binds', async () => {
    const o = await ask('smartphone ki price kya hai aur installment par monthly kitna parega?', ELEC, ELEC_P);
    console.log('PRICE+INSTALLMENT =>', o.responseText);
    expect(o.responseText).toContain('499');
    expect(o.responseText).not.toMatch(ECHO_TAIL);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed installment amount is quoted, never declined', async () => {
    const o = await ask('phone installment par mil sakta hai kya, monthly kitna parega?', ELEC_INSTALLMENT_LISTED, ELEC_P);
    console.log('INSTALLMENT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/12 monthly installments|USD 45|\$45/i);
    expect(o.responseText).not.toMatch(ECHO_TAIL);
  });
});

describe('compound0953 facet decline never dumps unrelated catalogue', () => {
  it('exact live shape 2 end to end: asked item only, one next step', async () => {
    const o = await ask('dining table ki dimensions kya hain aur kya woh stock mein hai abhi?', FURN, FURN_P);
    console.log('FURN E2E =>', o.responseText);
    expect(o.responseText).toMatch(/dimensions|stock/i);
    expect(o.responseText).not.toContain('Walnut');
    expect(o.responseText).not.toContain('Table Lamp');
    expect(o.responseText).not.toContain('Dining Chair');
    expect(o.responseText).not.toMatch(/429|45\.00|79\.00/);
    const teamOffers = o.responseText.match(/team se (confirm|connect)/gi) || [];
    expect(teamOffers.length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'oak dining table ka weight kitna hai aur stock mein hai kya?',
    'dining chair ki dimensions kya hain aur delivery kitne din mein hogi?',
    'table lamp ka size kya hai aur kya woh available hai abhi?',
  ])('unseen facet-decline neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('FURN NEIGHBOUR =>', msg, '=>', o.responseText);
    const dumped = ['Walnut Dining Table', 'Table Lamp', 'Dining Chair', 'Oak Dining Table']
      .filter((t) => o.responseText.includes(t)
        && !msg.toLowerCase().includes(t.split(' ').slice(-2).join(' ').toLowerCase())
        && !(t === 'Oak Dining Table' && /oak|dining table/i.test(msg))
        && !(t === 'Dining Chair' && /dining chair/i.test(msg))
        && !(t === 'Table Lamp' && /table lamp/i.test(msg)));
    expect(dumped).toEqual([]);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed dimensions are quoted for the asked item', async () => {
    const o = await ask('oak dining table ki dimensions kya hain aur kya woh stock mein hai abhi?', FURN_DIMS_LISTED, FURN_P);
    console.log('FURN DIMS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/180 x 90/);
    expect(o.responseText).not.toContain('Walnut');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit catalogue/price list ask still lists products', async () => {
    const o = await ask('aap ke paas dining tables mein kya kya hai, prices batao?', FURN, FURN_P);
    console.log('FURN LIST =>', o.responseText);
    expect(o.responseText).toMatch(/Oak Dining Table|Walnut Dining Table/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound0953 exchange terms come from own KB only', () => {
  it('exact live shape 3: fashion dress return, no invented postage terms', async () => {
    const o = await ask('dress pasand na aye tu return kitne din ke andar ho sakta hai, refund kitne din mein milega?', FASH, FASH_P);
    console.log('FASH RETURN =>', o.responseText);
    expect(o.responseText).toMatch(/pasand na aane|change of mind/i);
    expect(o.responseText).toMatch(/30 din|30 days/i);
    expect(o.responseText).not.toMatch(/return postage aap ko|you pay (the )?return postage/i);
    expect(o.responseText).not.toMatch(/replacement free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unseen neighbour: 14-day window quoted as 14, never 30', async () => {
    const o = await ask('dress pasand na aye tu return ho sakta hai kya?', FASH_14DAY, FASH_P);
    console.log('FASH 14DAY =>', o.responseText);
    expect(o.responseText).toMatch(/14 din|14 days/i);
    expect(o.responseText).not.toMatch(/30 din|30 days/i);
    expect(o.responseText).not.toMatch(/return postage aap ko|replacement free/i);
  });
  it('guard: tenant whose KB lists postage terms still hears them', async () => {
    const o = await ask('vest pasand na aye tu return ho sakta hai kya?', WAG, WAG_P);
    console.log('WAG RETURN =>', o.responseText);
    expect(o.responseText).toMatch(/30 din|30 days/i);
    expect(o.responseText).toMatch(/return postage/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wrong-item neighbour: no exchange terms invented on fashion KB', async () => {
    const o = await ask('galat cheez aa jaye to kya hoga, exchange ho jayega kya?', FASH, FASH_P);
    console.log('FASH WRONG ITEM =>', o.responseText);
    expect(o.responseText).not.toMatch(/return postage aap ko|replacement free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
