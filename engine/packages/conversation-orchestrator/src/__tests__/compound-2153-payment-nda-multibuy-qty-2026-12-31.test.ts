import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 21:53 PKT 2026-12-31 live defects (classes):
 * (1) Consultant payment compound: "payment terms kya hain,
 *     advance kitna dena padta hai, aur kya aap NDA sign
 *     karte hain?" misparsed as a checkout-total answer +
 *     "advance dena padta ki price listed nahi" / "nda sign
 *     listed nahi" echo garble + services dump. Payment
 *     terms, advance/deposit amount and NDA are separate
 *     typed facets: quote the KB line when listed, else
 *     decline each half by its clean name — never a
 *     checkout-total misroute, never "X ki price" garble,
 *     never a catalogue/services dump.
 * (2) Multi-buy qty>=2: "2 cooling vest aur 1 cat hammock
 *     lene hain, total kitna hoga aur buy link bhej dein"
 *     bound "2 x 2-pack A$99.95 + hammock A$69.95 =
 *     A$269.85" with a garble prefix and no buy link. Qty N
 *     binds the cheapest pack combination covering N (qty 2
 *     = ONE 2-pack A$99.95, qty 3 = 2-pack+single A$159.90,
 *     qty 4 = 2 x 2-pack A$199.90), each mixed-basket item's
 *     qty applied once, exact total equation, a buy link per
 *     product, clean titles (no edit/AEDT garble tokens).
 *     Qty-1 single binding (compound2053) must not regress.
 * (3) Dump suppressor: payment/NDA/multi-buy asks never
 *     trigger a catalogue/services dump.
 */
const CONS = [
  '[DEMO Test Consultant] Consulting services, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call (free)\nPrice: USD 0',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_PAY = `${CONS}\n\n[Payment terms] Payment terms are net 14 days from invoice. A 50% advance deposit is required before work starts. We sign an NDA before the engagement starts.`;
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound2153 payment terms + advance + NDA', () => {
  it('cons exact: each facet once by clean name, no checkout misroute/garble/dump', async () => {
    const o = await ask('payment terms kya hain, advance kitna dena padta hai, aur kya aap NDA sign karte hain?', CONS, CONS_P);
    console.log('CONS PAYMENT =>', o.responseText);
    expect(o.responseText).toMatch(/payment terms/i);
    expect(count(o.responseText, /payment terms[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).toMatch(/advance\/deposit kitna dena/i);
    expect(count(o.responseText, /advance\/deposit kitna dena[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).toMatch(/NDA sign karna/i);
    expect(count(o.responseText, /NDA sign karna[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(/checkout par total|advance dena padta ki price|nda sign listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed payment terms + advance % + NDA quoted, no declines', async () => {
    const o = await ask('payment terms kya hain, advance kitna dena padta hai, aur kya aap NDA sign karte hain?', CONS_PAY, CONS_P);
    console.log('CONS PAYMENT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/net 14 days/i);
    expect(o.responseText).toMatch(/50% advance/i);
    expect(o.responseText).toMatch(/sign an NDA|NDA sign/i);
    expect(o.responseText).not.toMatch(/payment terms[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/advance\/deposit kitna dena[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/NDA sign karna[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'what are your payment terms, how much advance do I need to pay, and do you sign an NDA?',
    'payment ki terms bata dein, deposit kitna dena hoga aur confidentiality agreement sign karte hain kya?',
    'invoice payment terms kya hain aur upfront kitna percent advance chahiye, NDA bhi sign hoga kya?',
  ])('unseen neighbour, all halves clean: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('PAYMENT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/payment terms/i);
    expect(o.responseText).toMatch(/advance|deposit|upfront/i);
    expect(o.responseText).toMatch(/NDA|confidentiality/i);
    expect(o.responseText).not.toMatch(/checkout par total|ki price listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine service price ask gains no payment-terms decline', async () => {
    const o = await ask('strategy consultation ki price kya hai aur duration kitna hai?', CONS, CONS_P);
    console.log('CONS PRICE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/150/);
    expect(o.responseText).not.toMatch(/payment terms[^.]*listed nahi/i);
  });
  it('guard: installments ask keeps its own facet, no payment-terms double', async () => {
    const o = await ask('kya main installments par pay kar sakta hoon, aur strategy consultation ki price kya hai?', CONS, CONS_P);
    console.log('CONS INSTALLMENTS GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/installment|qist/i);
    expect(count(o.responseText, /payment terms[^.]*listed nahi/gi)).toBe(0);
  });
});

describe('compound2153 multi-buy qty>=2 cheapest pack binding', () => {
  it('wag exact: 2 vests + 1 hammock = one 2-pack 99.95 + 69.95 = 169.90 + both links', async () => {
    const o = await ask('2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI2 =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$69.95');
    expect(o.responseText).toContain('A$169.90');
    expect(o.responseText).not.toContain('A$269.85');
    expect(o.responseText).not.toMatch(/2\s*(x|×)\s*2-pack/i);
    expect(o.responseText).not.toMatch(/AEDT|Edit /i);
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
    expect(o.responseText).not.toMatch(DUMP);
  });
  it('qty 3 mixed: 3 vests + 1 hammock = 159.90 + 69.95 = 229.85 + links', async () => {
    const o = await ask('3 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI3 =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$229.85');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('qty 4 mixed: 4 vests + 1 hammock = 2 x 2-pack 199.90 + 69.95 = 269.85 + links', async () => {
    const o = await ask('4 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI4 =>', o.responseText);
    expect(o.responseText).toContain('A$199.90');
    expect(o.responseText).toContain('A$269.85');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('qty 2 + qty 2 mixed: each qty applied once = 99.95 + 139.90 = 239.85', async () => {
    const o = await ask('2 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI22 =>', o.responseText);
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toContain('A$239.85');
    expect(o.responseText).not.toContain('A$269.85');
  });
  it('guard: qty-1 single binding does not regress (129.90)', async () => {
    const o = await ask('1 cooling vest aur 1 cat hammock dono lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI1 GUARD =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).not.toContain('A$169.90');
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it.each([
    'I want 2 cooling vests and 1 cat hammock, what is the total and send buy links',
    'do cooling vest aur ek cat hammock lena hai, total batao aur buy link do',
  ])('unseen neighbour qty-2 clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('MULTI2 NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('169.90');
    expect(o.responseText).not.toContain('269.85');
    expect(o.responseText).toMatch(/wagbreeze\.store\/products\/dog-cooling-vest/);
    expect(o.responseText).toMatch(/wagbreeze\.store\/products\/cat-window-hammock/);
  });
});

describe('compound2153 live replies repaired', () => {
  it('live replies: checkout misroute/garble/dump stripped, facets + equation repaired', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['payment terms kya hain, advance kitna dena padta hai, aur kya aap NDA sign karte hain?',
        'Product page ke checkout par total dikhta hai. advance dena padta ki price listed nahi hai, is liye main andaza nahi lagaunga. nda sign listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        CONS, [/payment terms[^.]*listed nahi/i, /advance\/deposit kitna dena[^.]*listed nahi/i, /NDA sign karna[^.]*listed nahi/i],
        [DUMP, /checkout par total/i, /advance dena padta ki price/i, /nda sign listed nahi/i]],
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        'Edit 2 × 2-pack value Dog Cooling Vest A$99.95 + AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$269.85 bane ga, listed prices ke hisaab se.',
        WAG, [/2-pack Dog Cooling Vest A\$99\.95/, /Cat Window Hammock A\$69\.95/, /total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [/AEDT/, /269\.85/, /2-pack value/i, /2\s*(x|×)\s*2-pack/i]],
      // Equation-only shape: no "total" word in the body at
      // all — the verifier must still bind qty 2 to ONE
      // 2-pack, state the exact total and add the buy links.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '2 × 2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 = A$269.85.',
        WAG, [/2-pack Dog Cooling Vest A\$99\.95/, /total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [/269\.85/, /2\s*(x|×)\s*2-pack/i]],
      // Multi-buy beside a catalogue dump: dump never trails
      // a priced basket answer.
      ['2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '2-pack Dog Cooling Vest A$99.95 + Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se. Yahan listed products ye hain: Cooling Bandana 2-Pack A$24.95, Cat Window Hammock A$69.95. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        WAG, [/total A\$169\.90/, /dog-cooling-vest/, /cat-window-hammock/],
        [DUMP]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR2153 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
    }
  });
});
