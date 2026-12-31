import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { productPriceSizeReply } from '../advanced-sales';

/**
 * Compound 11:53 PKT 2026-12-31 (live aa53923) defects:
 * (1) CROSS-VERTICAL LEAK: fashion dress size/exchange answer
 *     included dog sizing text ("bare dog ke liye fit ka wada
 *     nahi karunga"). Pet sizing copy must never fire on a
 *     non-pet tenant/product; WagBreeze pet sizing still works.
 * (2) Duplicate answer blocks: homepage Urdu support + timing
 *     returned the Urdu-support answer twice (two wordings).
 *     A compound facet already answered once is never repeated.
 * (3) Facet garble/drop: consultant retainer led with garbled
 *     included/extra decline before the included items;
 *     furniture bed gave delivery GBP29 + assembly GBP49 but
 *     dropped the delivery-days facet; cat-fountain filter
 *     price decline echoed garbled subject words.
 */
const FASHION = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95\nVariant: M | Price: EUR 59.95 | Availability: In stock',
  '[Evening Gown] Product: Evening Gown\nPrice: EUR 149.95\nVariant: S | Price: EUR 149.95 | Availability: In stock',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99 | Availability: In stock',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Pricing] Free plan $0/month with 100 conversations. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include visitor behaviour tracking, lead capture, booking and a dashboard.',
].join('\n\n');
const CONS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a written action plan.',
  '[Monthly Advisory] Service: Monthly Advisory\nDetails: Four consultation hours per month plus email support, billed monthly.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Oak Bed Frame] Product: Oak Bed Frame\nPrice: GBP 499.00\nVariant: Double | Price: GBP 499.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_NO_DAYS = FURN.replace(' Delivery takes 7-10 working days.', '');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Cooling Mat] Product: Cooling Mat\nPrice: AUD 39.95\nVariant: XL | Price: AUD 39.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const FASHION_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const PET_LEAK = /\bdog\b|\bcat\b|pet ke|bare dog|large dog/i;

describe('compound1153 cross-vertical pet sizing leak', () => {
  it('exact live shape: fashion dress exchange, no dog text, exchange answered', async () => {
    const o = await ask('shaadi ke liye dress chahiye, agar size galat aaya tu exchange ho jayega kya aur kitne din mein?', FASHION, FASHION_P);
    console.log('FASHION DRESS =>', o.responseText);
    expect(o.responseText).not.toMatch(PET_LEAK);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    ['evening gown ki price aur size batao, bare size ke liye hai?', FASHION, FASHION_P],
    ['summer dress ka size aur price kya hai, large fit hoga kya?', FASHION, FASHION_P],
    ['headphones ki price aur size batao, bare sar ke liye fit hoga kya?', ELEC, ELEC_P],
    ['oak bed frame ki price aur size batao, bara bed chahiye?', FURN, FURN_P],
  ])('unseen non-pet price+size neighbour, no pet leak: %s', async (msg, kb, profile) => {
    const o = await ask(msg as string, kb as string, profile);
    console.log('NONPET SIZE =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(PET_LEAK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('direct composer: non-pet price+size never emits dog fit copy', () => {
    const out = productPriceSizeReply(
      'summer dress ki price aur size batao, bare size ke liye hai?',
      { ordering: true }, FASHION, 'roman-urdu');
    console.log('DIRECT FASHION =>', out);
    expect(out).toBeTruthy();
    expect(out).not.toMatch(PET_LEAK);
    const elec = productPriceSizeReply(
      'wireless headphones ki price aur size batao, bara size chahiye?',
      { ordering: true }, ELEC, 'roman-urdu');
    console.log('DIRECT ELEC =>', elec);
    expect(elec || '').not.toMatch(PET_LEAK);
  });
  it('direct composer: pet price+size keeps pet fit copy', () => {
    const out = productPriceSizeReply(
      'cooling mat ka price aur size batao, bare dog ke liye hai?',
      { ordering: true }, WAG, 'roman-urdu');
    console.log('DIRECT WAG =>', out);
    expect(out).toMatch(/dog/i);
    expect(out).toContain('39.95');
  });
  it('guard: WagBreeze pet sizing still answers for a large dog', async () => {
    const o = await ask('cooling mat ka price aur size batao, bare dog ke liye hai?', WAG, WAG_P);
    console.log('WAG MAT SIZE =>', o.responseText);
    expect(o.responseText).toContain('39.95');
    expect(o.responseText).toMatch(/dog|pet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1153 duplicate compound blocks', () => {
  it('exact live shape: Urdu support + timing answered once each', async () => {
    const o = await ask('kya aap ki support Urdu mein milti hai aur timing kya hai?', HOME, HOME_P);
    console.log('URDU SUPPORT =>', o.responseText);
    const confirmBlocks = (o.responseText.match(/Ji haan — Urdu|Yes — Urdu/gi) || []).length;
    expect(confirmBlocks).toBe(1);
    expect(o.responseText).not.toMatch(/26 languages/i);
    expect(o.responseText).not.toMatch(/Urdu supported hai[\s\S]*Urdu mein baat|Urdu mein baat[\s\S]*Urdu supported hai/i);
    expect(o.responseText).toMatch(/support hours|timing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'kya Arabic mein support milti hai aur support timing kya hai?',
    'do you support Urdu and what are your support hours?',
    'Urdu mein jawab mil sakta hai kya aur pricing kya hai?',
  ])('unseen language compound neighbour, no duplicate block: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('LANG COMPOUND =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/(Urdu|Arabic) supported hai[\s\S]*(Urdu|Arabic) mein baat|(Urdu|Arabic) mein baat[\s\S]*(Urdu|Arabic) supported hai/i);
    expect(o.responseText).not.toMatch(/Urdu works here[\s\S]*Urdu is supported|Urdu is supported[\s\S]*Urdu works here/i);
    // The language half itself is answered, never dropped.
    expect(o.responseText).toMatch(/Urdu|Arabic/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1153 facet garble and drop', () => {
  it('exact live shape: retainer included items clean, no garbled lead', async () => {
    const o = await ask('monthly retainer ki price kya hai aur us mein kya kya included hai?', CONS, CONS_P);
    console.log('RETAINER =>', o.responseText);
    expect(o.responseText).not.toMatch(/Ye cheez price\/package mein shamil hai ya extra/i);
    expect(o.responseText).toMatch(/four consultation hours|email support/i);
    expect(o.responseText).toMatch(/price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'monthly advisory mein kya kya shamil hai aur price kya hai?',
    'what is included in the monthly advisory and how much does it cost?',
    'strategy consultation mein kya kya included hai aur price kitni hai?',
  ])('unseen included-contents neighbour: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('INCLUDED =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/Ye cheez price\/package mein shamil hai ya extra/i);
    expect(o.responseText).not.toMatch(/included in the box is not listed|Box mein kya kya shamil hai, ye contents/i);
    expect(o.responseText).toMatch(/four consultation hours|email support|one hour video call/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('exact live shape: bed delivery + assembly + delivery days all answered', async () => {
    const o = await ask('bed ki delivery aur assembly dono included hain kya, aur kitne din lagein ge?', FURN, FURN_P);
    console.log('BED DELIVERY =>', o.responseText);
    expect(o.responseText).toContain('29');
    expect(o.responseText).toContain('49');
    expect(o.responseText).toMatch(/7-10|7–10|working days/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'sofa ki delivery kitne din mein hogi aur assembly charges kya hain?',
    'how many days does delivery take and is assembly included?',
    'bed frame ki delivery charges kya hain aur kitne din lagein ge?',
  ])('unseen delivery-days neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('DELIVERY DAYS =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/7-10|7–10|working days/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: no listed delivery days -> honest decline, never dropped', async () => {
    const o = await ask('bed ki delivery aur assembly dono included hain kya, aur kitne din lagein ge?', FURN_NO_DAYS, FURN_P);
    console.log('BED NO DAYS =>', o.responseText);
    expect(o.responseText).toContain('29');
    expect(o.responseText).toMatch(/delivery[^.]{0,60}(din|days)[^.]{0,60}(listed nahi|not listed)|(din|days)[^.]{0,60}(listed nahi|not listed)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cat fountain filter: clean subject naming, both halves honest', async () => {
    const o = await ask('cat fountain ke filter kitne arse baad badalne parte hain aur filter ki price kya hai?', WAG, WAG_P);
    console.log('CAT FILTER =>', o.responseText);
    expect(o.responseText).not.toMatch(/arse baad badalne parte ki price/i);
    expect(o.responseText).toMatch(/filter/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'fountain ke filter kitni dair baad change karne parte hain aur un ki price kya hai?',
    'how often do the fountain filters need changing and what do filters cost?',
  ])('unseen filter interval+price neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('FILTER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/badalne parte ki price|change karne parte ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
