import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 13:53 PKT 2026-12-31 live partials (classes):
 * (1) Electronics trade-in+installments: duplicate trade-in
 *     decline blocks + stray bare "Listed price US$12.99 hai".
 * (2) Furniture third-floor/no-lift: access facet dropped,
 *     shipping GBP29 + days answered, garble "honge ki price
 *     listed nahi".
 * (3) Consultant retainer+lock-in: order reversed, facet-echo
 *     "monthly retainer ki price listed nahi".
 * Facet-echo garble ("X ki price listed nahi" where X is not
 * a product) is suppressed/rewritten generally.
 */
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop Pro 14] Product: Laptop Pro 14\nPrice: USD 999.99\nVariant: Default | Price: USD 999.99 | Availability: In stock',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Trade-in and finance] Trade-in credit is available for old laptops. Installments are available over 12 months.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Velvet Sofa] Product: Velvet Sofa\nPrice: GBP 899.00\nVariant: 3-seater | Price: GBP 899.00 | Availability: In stock',
  '[Oak Bed Frame] Product: Oak Bed Frame\nPrice: GBP 499.00\nVariant: Double | Price: GBP 499.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
].join('\n\n');
const FURN_ACCESS_LISTED = FURN.replace(
  'Delivery takes 7-10 working days.',
  'Delivery takes 7-10 working days. Delivery to upstairs floors via stairs is included, room of choice.');
const CONS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a written action plan.',
  '[Monthly Advisory] Service: Monthly Advisory\nDetails: Four consultation hours per month plus email support, billed monthly.',
].join('\n\n');
const CONS_RETAINER_LISTED = `${CONS}\n\n[Retainer terms] The monthly retainer is USD 500 per month. There is no lock-in contract; cancel anytime.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound1353 trade-in + installments deduped, no stray price', () => {
  it('exact live shape: trade-in first, installments second, once each', async () => {
    const o = await ask('purana laptop trade-in ho jayega kya aur installments par mil sakta hai kya?', ELEC, ELEC_P);
    console.log('TRADE-IN =>', o.responseText);
    expect(count(o.responseText, /trade-in[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).toMatch(/qist|installment/i);
    expect(o.responseText.indexOf('trade-in')).toBeLessThan(
      o.responseText.toLowerCase().indexOf('qist'));
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(/listed price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can I trade in my old laptop and pay in installments?',
    'trade-in available hai kya aur qistoon par le sakta hun kya?',
    'headphones trade-in ho jayenge kya aur installments mein monthly kitna parega?',
  ])('unseen neighbour, no duplicate or cable price: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('TRADE-IN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(count(o.responseText, /trade[-\s]?in[^.]*\b(listed nahi|not listed)\b/gi)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dedupe: two trade-in decline wordings + bare price collapse to one', () => {
    const reply = 'Purana item trade-in karke naye ke saath exchange karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Purani cheez ka trade-in credit yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Qistoon mein payment yahan listed nahi hai.';
    const out = completeCompoundAnswer(
      'trade-in ho jayega kya aur installments par mil sakta hai kya?',
      reply, ELEC, 'roman-urdu');
    console.log('DEDUPE TRADE-IN =>', out.text);
    expect(count(out.text, /trade-in[^.]*listed nahi/gi)).toBe(1);
    expect(out.text).not.toContain('12.99');
    expect(out.text).toMatch(/qist/i);
  });
  it('guard: listed trade-in/installments quote, not declined', async () => {
    const o = await ask('purana laptop trade-in ho jayega kya aur installments par mil sakta hai kya?', ELEC_LISTED, ELEC_P);
    console.log('TRADE-IN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: named product price ask still answered with its price', async () => {
    const o = await ask('wireless headphones ki price kya hai aur warranty kitni hai?', ELEC, ELEC_P);
    console.log('PRICE GUARD =>', o.responseText);
    expect(o.responseText).toContain('89.99');
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1353 delivery access facet never dropped', () => {
  it('exact live shape: third floor, no lift', async () => {
    const o = await ask('sofa third floor par deliver ho jayega kya, building mein lift nahi hai?', FURN, FURN_P);
    console.log('ACCESS =>', o.responseText);
    expect(o.responseText).toMatch(/third floor/i);
    expect(o.responseText).toMatch(/lift|stairs/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/honge ki price|ki price listed nahi/i);
    expect(count(o.responseText, /GBP\s?29/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'third floor par delivery ho jayegi kya, lift nahi hai, sofa upar le jayenge kya?',
    'can you deliver the sofa to the third floor, there is no lift?',
    'sofa upar le jayenge kya stairs se, delivery charges kitne hain?',
  ])('unseen access neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('ACCESS NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/floor|manzil|stairs|lift/i);
    expect(o.responseText).not.toMatch(/honge ki price|building delivery mere paas/i);
    expect(count(o.responseText, /GBP\s?29/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('garble: honge ki price echo dropped, access decline kept', () => {
    const reply = 'Shipping charge GBP 29 hai. Delivery 7-10 din mein honge ki price listed nahi hai. Third floor tak delivery yahan listed nahi hai.';
    const out = completeCompoundAnswer(
      'sofa third floor par deliver ho jayega kya, lift nahi hai?',
      reply, FURN, 'roman-urdu');
    console.log('GARBLE ACCESS =>', out.text);
    expect(out.text).not.toMatch(/honge ki price/i);
    expect(out.text).toMatch(/third floor/i);
  });
  it('guard: listed upstairs delivery quotes instead of declining', async () => {
    const o = await ask('sofa third floor par deliver ho jayega kya, building mein lift nahi hai?', FURN_ACCESS_LISTED, FURN_P);
    console.log('ACCESS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/upstairs|room of choice|stairs/i);
    expect(o.responseText).not.toMatch(/third floor tak delivery \(lift ke baghair[^)]*\) yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: delivery charge ask still answered', async () => {
    const o = await ask('sofa ki delivery charges kitne hain aur kitne din lagein ge?', FURN, FURN_P);
    console.log('DELIVERY CHARGE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/29/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1353 retainer + lock-in in asked order, clean labels', () => {
  it('exact live shape: retainer first, lock-in second', async () => {
    const o = await ask('monthly retainer kitna hai aur lock-in period hai kya?', CONS, CONS_P);
    console.log('RETAINER =>', o.responseText);
    expect(o.responseText).toMatch(/retainer ki raqam/i);
    expect(o.responseText).toMatch(/lock-in/i);
    expect(o.responseText.toLowerCase().indexOf('retainer'))
      .toBeLessThan(o.responseText.toLowerCase().indexOf('lock-in'));
    expect(o.responseText).not.toMatch(/monthly retainer ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('reversed ask answered reversed', async () => {
    const o = await ask('lock-in period hai kya aur monthly retainer kitna hai?', CONS, CONS_P);
    console.log('RETAINER REVERSED =>', o.responseText);
    expect(o.responseText.toLowerCase().indexOf('lock-in'))
      .toBeLessThan(o.responseText.toLowerCase().indexOf('retainer'));
    expect(o.responseText).not.toMatch(/monthly retainer ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'monthly retainer ki price kya hai aur koi lock-in hai kya?',
    'what is the monthly retainer and is there a lock-in period?',
  ])('unseen retainer neighbour, retainer first: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('RETAINER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/retainer/i);
    expect(o.responseText).toMatch(/lock-in/i);
    expect(o.responseText.toLowerCase().indexOf('retainer'))
      .toBeLessThan(o.responseText.toLowerCase().indexOf('lock-in'));
    expect(o.responseText).not.toMatch(/monthly retainer ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed retainer amount + no lock-in quoted', async () => {
    const o = await ask('monthly retainer kitna hai aur lock-in period hai kya?', CONS_RETAINER_LISTED, CONS_P);
    console.log('RETAINER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/500|no lock-in|cancel anytime/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1353 facet-echo garble suppressed generally', () => {
  it.each([
    ['honge ki price listed nahi hai. Warranty 2-year listed hai.',
      /honge ki price/i],
    ['monthly retainer ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Lock-in yahan listed nahi hai.',
      /monthly retainer ki price/i],
    ['chalega ki price listed nahi hai. Shipping free hai Australia-wide.',
      /chalega ki price/i],
  ])('echo rewritten/dropped: %s', (reply, bad) => {
    const out = completeCompoundAnswer(
      'monthly retainer kitna hai aur lock-in period hai kya?',
      reply, CONS, 'roman-urdu');
    console.log('ECHO =>', out.text);
    expect(out.text).not.toMatch(bad);
  });
  it('guard: real named thing price decline kept', () => {
    const reply = 'Wireless earbuds ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Warranty 2-year listed hai.';
    const out = completeCompoundAnswer(
      'wireless earbuds ki price kya hai aur warranty kitni hai?',
      reply, ELEC, 'roman-urdu');
    console.log('ECHO GUARD =>', out.text);
    expect(out.text).toMatch(/wireless earbuds ki price/i);
  });
  it('guard: bare listed price kept beside named product price ask', () => {
    const reply = 'Wireless Headphones listed hain. Listed price US$89.99 hai.';
    const out = completeCompoundAnswer(
      'wireless headphones ki price kya hai?',
      reply, ELEC, 'roman-urdu');
    console.log('BARE PRICE GUARD =>', out.text);
    expect(out.text).toContain('89.99');
  });
});
