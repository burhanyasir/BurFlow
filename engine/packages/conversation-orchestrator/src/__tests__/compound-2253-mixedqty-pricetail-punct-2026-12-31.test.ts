import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 22:53 PKT 2026-12-31 live defects (classes):
 * (1) Mixed-qty multi-buy: "1 cooling vest aur 2 cat
 *     hammock lene hain, total kitna hoga aur buy link bhej
 *     dein" bound the qty-1 vest to the 2-pack A$99.95
 *     (total A$239.85, garble label prefixes, no buy link)
 *     on live. Verified on the local tip first: the exact
 *     shape already totals A$199.85 (single A$59.95 +
 *     2 x A$69.95) with both buy links in both mention
 *     orders — regression-locked here. The one garble left
 *     locally was the basket reading the buy-link ask as an
 *     item: "Note: bhej dein yahan listed nahi hai…" (EN:
 *     "Note: send is not listed here…") beside the exact
 *     total. An unlisted-note naming only ask grammar is
 *     never a product and never ships; a genuine unlisted
 *     item keeps its honest note.
 * (2) Stray price tails beside facet declines: electronics
 *     trade-in/student declines ended "Listed price
 *     US$12.99 hai.", furniture samples/warranty dumped
 *     "Listed price £799.00". The bare forms already strip
 *     locally; the steer-clause ("…hai — product page par
 *     dekh lein"), colon ("Listed price: US$12.99") and
 *     titled-steer forms survived — same stray catalogue
 *     price class, now stripped. A genuine named-item
 *     price ask keeps its price.
 * (3) Double period: "…wada nahi kar sakta.. Team se
 *     confirm…" — ".." collapses to "." (ellipsis kept).
 */
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Smartphone] Product: Smartphone\nPrice: USD 699.99',
  '[Phone Case] Product: Phone Case\nPrice: USD 12.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 14.99',
].join('\n\n');
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Leather Sofa] Product: Leather Sofa\nPrice: GBP 1299',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const NOTE_GARBLE = /note:\s*(bhej|link|send)\b[^.]*listed nahi|note:\s*send is not listed/i;

describe('compound2253 mixed-qty multi-buy cheapest binding', () => {
  it('wag exact 1+2: single 59.95 + 2 x 69.95 = 199.85 + both links, no garble', async () => {
    const o = await ask('1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI12 =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$199.85');
    expect(o.responseText).not.toContain('A$239.85');
    expect(o.responseText).not.toContain('A$99.95');
    expect(o.responseText).not.toMatch(/AEDT|Edit /i);
    expect(o.responseText).not.toMatch(NOTE_GARBLE);
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('mention order swapped 2 hammock + 1 vest: same 199.85 + links, no garble', async () => {
    const o = await ask('2 cat hammock aur 1 cooling vest lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI21 =>', o.responseText);
    expect(o.responseText).toContain('A$199.85');
    expect(o.responseText).not.toContain('A$239.85');
    expect(o.responseText).not.toMatch(NOTE_GARBLE);
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('guard 2 vest + 1 hammock: one 2-pack 99.95 + 69.95 = 169.90, no note garble', async () => {
    const o = await ask('2 cooling vest aur 1 cat hammock lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI2 GUARD =>', o.responseText);
    expect(o.responseText).toContain('A$169.90');
    expect(o.responseText).not.toMatch(NOTE_GARBLE);
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it.each([
    'ek cooling vest aur do cat hammock lene hain, total kitna hoga aur buy link bhej dein',
    'I want 1 cooling vest and 2 cat hammocks, what is the total and send buy links',
  ])('unseen neighbour mixed-qty clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('MULTI12 NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('199.85');
    expect(o.responseText).not.toContain('239.85');
    expect(o.responseText).not.toMatch(NOTE_GARBLE);
    expect(o.responseText).toMatch(/wagbreeze\.store\/products\/dog-cooling-vest/);
    expect(o.responseText).toMatch(/wagbreeze\.store\/products\/cat-window-hammock/);
  });
});

describe('compound2253 stray price tails + double period', () => {
  it('elec exact: trade-in + student declines, no price tail, no double period', async () => {
    const o = await ask('purana phone trade-in ho sakta hai kya, aur student discount milta hai?', ELEC, ELEC_P);
    console.log('ELEC TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/student/i);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(/\.\./);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('furn exact: samples + warranty declines, no sofa price dump', async () => {
    const o = await ask('sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?', FURN, FURN_P);
    console.log('FURN SAMPLES =>', o.responseText);
    expect(o.responseText).toMatch(/sample/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toContain('799');
    expect(o.responseText).not.toMatch(/\.\./);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'purana phone trade-in par kitna credit milega, aur student discount milta hai kya?',
  ])('unseen neighbour elec clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('ELEC NEIGHBOUR =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/student/i);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(/\.\./);
  });
  it('guard: genuine named-item price ask keeps its price beside warranty decline', () => {
    const out = completeCompoundAnswer(
      'fabric sofa ki price kya hai aur warranty kitni hai?',
      'Fabric Sofa ki listed price £799.00 hai. Warranty ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      FURN, 'roman-urdu');
    console.log('PRICE GUARD =>', out.text);
    expect(out.text).toContain('£799.00');
    expect(out.text).toMatch(/warranty/i);
  });
  it('guard: genuine unlisted item keeps its honest note', () => {
    const out = completeCompoundAnswer(
      '1 cooling vest aur 1 keyboard lene hain, total kitna hoga aur buy link bhej dein',
      'Total A$59.95 hoga — Dog Cooling Vest (A$59.95). Note: keyboard yahan listed nahi hai, is liye ye total sirf listed items ka hai — keyboard is mein shamil nahi.',
      WAG, 'roman-urdu');
    console.log('NOTE GUARD =>', out.text);
    expect(out.text).toMatch(/keyboard yahan listed nahi hai/i);
  });
});

describe('compound2253 live replies repaired', () => {
  it('live replies: mixed-qty equation, price tails, double period, note garble', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      // Exact live multi-buy reply: qty-1 bound to 2-pack,
      // garble prefixes, no buy link.
      ['1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        'Edit 2-pack value Dog Cooling Vest A$99.95 + 2 × AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$239.85 bane ga, listed prices ke hisaab se.',
        WAG, [/Dog Cooling Vest A\$59\.95/, /total A\$199\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [/AEDT/, /239\.85/, /99\.95/, /2-pack value/i]],
      // Equation-only wrong shape for 1+2.
      ['1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        '2-pack Dog Cooling Vest A$99.95 + 2 × Cat Window Hammock A$69.95 = A$239.85.',
        WAG, [/total A\$199\.85/, /dog-cooling-vest/, /cat-window-hammock/],
        [/239\.85/]],
      // Exact-total answer carrying the ask-grammar note.
      ['1 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein',
        'Total A$199.85 hoga — Dog Cooling Vest (A$59.95) + 2 × Cat Window Hammock (A$139.90). Note: bhej dein yahan listed nahi hai, is liye ye total sirf listed items ka hai — bhej dein is mein shamil nahi. Order yahan se kar sakte hain: https://wagbreeze.store/products/dog-cooling-vest; https://wagbreeze.store/products/cat-window-hammock.',
        WAG, [/total A\$199\.85/i, /dog-cooling-vest/, /cat-window-hammock/],
        [NOTE_GARBLE]],
      // EN ask-grammar note.
      ['I want 1 cooling vest and 2 cat hammocks, what is the total and send buy links',
        'That would be A$199.85 in total — Dog Cooling Vest (A$59.95) + 2 × Cat Window Hammock (A$139.90). Note: send is not listed here, so this total covers the listed items only — send is not included.',
        WAG, [/199\.85/], [NOTE_GARBLE]],
      // Exact live electronics reply: double period + price tail.
      ['purana phone trade-in ho sakta hai kya, aur student discount milta hai?',
        'Student ya startup discount yahan listed nahi hai, is liye main saste rate ka wada nahi kar sakta.. Team se confirm kar dein — main team se connect kar dunga. Purani cheez ka trade-in credit/discount yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai.',
        ELEC, [/student/i, /trade-in/i], [/12\.99/, /\.\./]],
      // Price tail with steer clause / colon variants.
      ['purana phone trade-in ho sakta hai kya, aur student discount milta hai?',
        'Student discount yahan listed nahi hai, is liye main wada nahi kar sakta. Trade-in yahan listed nahi hai. Listed price US$12.99 hai — product page par dekh lein.',
        ELEC, [/student/i, /trade-in/i], [/12\.99/]],
      ['purana phone trade-in ho sakta hai kya, aur student discount milta hai?',
        'Student discount yahan listed nahi hai. Trade-in yahan listed nahi hai. Listed price: US$12.99.',
        ELEC, [/student/i, /trade-in/i], [/12\.99/]],
      // Exact live furniture reply.
      ['sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?',
        'Fabric Sofa ka material aur skin safety yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price £799.00 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun? Warranty ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        FURN, [/sample/i, /warranty/i], [/799/]],
      // Titled price tail with steer clause.
      ['sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?',
        'Samples yahan listed nahi hain. Fabric Sofa ki listed price £799.00 hai — product page par dekh lein. Warranty ki muddat yahan listed nahi hai.',
        FURN, [/sample/i, /warranty/i], [/799/]],
      // Pronoun-subject price tail.
      ['sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?',
        'Samples yahan listed nahi hain, is liye main andaza nahi lagaunga. Is ki listed price £799.00 hai. Warranty ki muddat yahan listed nahi hai.',
        FURN, [/sample/i, /warranty/i], [/799/]],
      // EN samples/warranty price tail.
      ['can I get fabric samples for the sofa at home, and how long is the sofa warranty?',
        'Fabric samples are not listed here, so I cannot promise them. The listed price is £799.00. The warranty length is not listed here.',
        FURN, [/sample/i, /warranty/i], [/799/]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR2253 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
    }
  });
});
