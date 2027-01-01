import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 19:53 PKT 2026-12-31 live-probe defects (classes):
 * (1) Care/wash misbind: "cooling vest ko washing machine
 *     mein dho sakte hain kya, aur sukhane ka sahi tareeqa
 *     kya hai?" bound the Cooling Bandana sibling + stray
 *     A$24.95, drying half dropped. Wash + drying bind the
 *     NAMED product, both halves quoted/declined, no price.
 * (2) Garment-care misparse: "is dress ko dry clean karwana
 *     hoga ya ghar par dho sakte hain, aur size exchange
 *     store par ja kar ho sakta hai kya?" answered as a
 *     dry-cleaning SERVICE (price/turnaround/stain/damage
 *     decline list), in-store exchange half dropped.
 * (3) NDA dropped + conflict misparse: "pehli call se pehle
 *     NDA sign ho sakta hai, aur competitor ke saath kaam
 *     tu nahi kar rahe check karte hain?" -> NDA gone,
 *     competitor names/prices refusal + services dump.
 * (4) Custom misparse: "sofa custom size mein ban sakta
 *     hai, aur custom order banne mein kitna time lagta
 *     hai?" -> size-fit decline + stray £799 + duration
 *     garble. Custom/made-to-order + lead time are facets.
 */
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S | Price: AUD 59.95',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
].join('\n\n');
const WAG_CARE = `${WAG}\n\n[Dog Cooling Vest care] Dog Cooling Vest care: hand wash cold, do not machine wash. Air dry flat in shade, do not tumble dry.`;
const FASH = [
  '[DEMO Velvet Test Fashion] Fashion store.',
  '[Silk Dress] Product: Silk Dress\nPrice: USD 129.00\nDetails: Sizes S M L.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_LISTED = `${FASH}\n\n[Silk Dress care] Silk Dress care: dry clean only, do not wash at home.\n\n[In-store exchange] Size exchange can be done in store with your receipt.`;
const CONS = [
  '[DEMO BrightPath Test Consultant] Consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Confidentiality] We sign an NDA before the first call on request. We run a conflict of interest check and do not work with direct competitors at the same time.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 649.00',
].join('\n\n');
const FURN_CUSTOM = `${FURN}\n\n[Custom orders] Custom size sofas are made to order. Custom order lead time is 6 to 8 weeks.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const FASH_P = { companyName: 'DEMO Velvet Test Fashion', businessType: 'fashion' };
const CONS_P = { companyName: 'DEMO BrightPath Test Consultant', businessType: 'consultant' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1953 (1) wash + drying bind named vest, no bandana sibling/price', () => {
  it('exact live shape: both halves named, no bandana, no A$24.95', async () => {
    const o = await ask('cooling vest ko washing machine mein dho sakte hain kya, aur sukhane ka sahi tareeqa kya hai?', WAG, WAG_P);
    console.log('WASH-DRY =>', o.responseText);
    expect(o.responseText).toMatch(/wash|dhone|dhona/i);
    expect(o.responseText).toMatch(/sukhane|drying|air dry|dry/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/bandana/i);
    expect(o.responseText).not.toMatch(/24\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can I machine wash the cooling vest, and how should I dry it?',
    'vest ko machine mein dhona theek hai kya, aur sukhana kaise chahiye?',
  ])('unseen neighbour, both halves, no sibling: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('WASH-DRY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/wash|dhone|dhona/i);
    expect(o.responseText).toMatch(/sukhane|sukhana|drying|dry/i);
    expect(o.responseText).not.toMatch(/bandana|24\.95/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed vest care quoted (hand wash + air dry), no bandana', async () => {
    const o = await ask('cooling vest ko washing machine mein dho sakte hain kya, aur sukhane ka sahi tareeqa kya hai?', WAG_CARE, WAG_P);
    console.log('WASH-DRY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/hand wash cold/i);
    expect(o.responseText).toMatch(/air dry/i);
    expect(o.responseText).not.toMatch(/bandana|24\.95/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: bandana sibling + stray price stripped, drying named', () => {
    const reply = 'Cooling Bandana 2-Pack ko dhone/machine wash karne ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price A$24.95 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?';
    const out = completeCompoundAnswer(
      'cooling vest ko washing machine mein dho sakte hain kya, aur sukhane ka sahi tareeqa kya hai?',
      reply, WAG, 'roman-urdu');
    console.log('WASH-DRY REPAIR =>', out.text);
    expect(out.text).toMatch(/wash|dhone/i);
    expect(out.text).toMatch(/sukhane|drying|dry/i);
    expect(out.text).not.toMatch(/bandana|24\.95/i);
  });
});

describe('brain1953 (2) garment care is not a dry-cleaning service; in-store exchange kept', () => {
  it('exact live shape: dry-clean vs home wash + in-store exchange, no service list', async () => {
    const o = await ask('is dress ko dry clean karwana hoga ya ghar par dho sakte hain, aur size exchange store par ja kar ho sakta hai kya?', FASH, FASH_P);
    console.log('GARMENT =>', o.responseText);
    expect(o.responseText).toMatch(/dry clean/i);
    expect(o.responseText).toMatch(/ghar par|home wash|wash at home/i);
    expect(o.responseText).toMatch(/store par|in[-\s]?store/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/turnaround|stain removal|damage compensation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'does this dress need dry cleaning or can I wash it at home, and can I exchange the size in store?',
    'dress dry clean only hai ya ghar par wash ho jayegi, aur exchange dukaan par ja kar ho sakta hai kya?',
  ])('unseen neighbour, both halves, no service misparse: %s', async (msg) => {
    const o = await ask(msg, FASH, FASH_P);
    console.log('GARMENT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/dry clean/i);
    expect(o.responseText).toMatch(/ghar par|home|wash/i);
    expect(o.responseText).toMatch(/store|dukaan|in[-\s]?store/i);
    expect(o.responseText).not.toMatch(/turnaround|stain removal|damage compensation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed dry-clean-only + in-store exchange quoted', async () => {
    const o = await ask('is dress ko dry clean karwana hoga ya ghar par dho sakte hain, aur size exchange store par ja kar ho sakta hai kya?', FASH_LISTED, FASH_P);
    console.log('GARMENT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/dry clean only/i);
    expect(o.responseText).toMatch(/exchange can be done in store|in store with your receipt/i);
    expect(o.responseText).not.toMatch(/turnaround|stain removal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: service decline list stripped, both halves named', () => {
    const reply = 'Dry cleaning karwana yahan listed nahi hai, is liye main is ki price, turnaround, guarantee, free hona, stain removal pakka hona ya damage compensation confirm nahi kar sakta. Size exchange policy kitne din mein — yahan ye listed hai: Wrong-size exchange is available within 30 days of delivery. Exact tafseel team confirm kar degi — main team se connect kar dunga.';
    const out = completeCompoundAnswer(
      'is dress ko dry clean karwana hoga ya ghar par dho sakte hain, aur size exchange store par ja kar ho sakta hai kya?',
      reply, FASH, 'roman-urdu');
    console.log('GARMENT REPAIR =>', out.text);
    expect(out.text).toMatch(/dry clean/i);
    expect(out.text).toMatch(/ghar par|home wash/i);
    expect(out.text).toMatch(/store par|in[-\s]?store/i);
    expect(out.text).not.toMatch(/turnaround|stain removal|damage compensation/i);
  });
});

describe('brain1953 (3) NDA + competitor conflict, no names/prices refusal, no dump', () => {
  it('exact live shape: both halves declined by name, no services dump/prices', async () => {
    const o = await ask('kya pehli call se pehle NDA sign ho sakta hai, aur kya aap check karte hain ke aap mere competitor ke saath tu kaam nahi kar rahe?', CONS, CONS_P);
    console.log('NDA-CONFLICT =>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/competitor|conflict/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/competitors ke naam|un ki prices/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Marketing Audit|499/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can we sign an NDA before the first call, and do you check you are not working with my competitor?',
    'NDA sign karte hain kya pehle, aur conflict of interest check hota hai kya competitor ke liye?',
  ])('unseen neighbour, both halves, no dump: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('NDA-CONFLICT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/competitor|conflict/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Marketing Audit|499/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed NDA + conflict check quoted, no dump', async () => {
    const o = await ask('kya pehli call se pehle NDA sign ho sakta hai, aur kya aap check karte hain ke aap mere competitor ke saath tu kaam nahi kar rahe?', CONS_LISTED, CONS_P);
    console.log('NDA-CONFLICT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sign an NDA before the first call/i);
    expect(o.responseText).toMatch(/conflict of interest check/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Marketing Audit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: names/prices refusal + dump stripped, NDA named', () => {
    const reply = 'Competitors ke naam ya un ki prices main nahi bata sakta — mere paas verified competitor information listed nahi hai, is liye main andaza nahi lagaunga. Jo yahan listed hai, woh ye hai taake aap khud compare kar sakein:\n• Strategy Consultation\nKisi cheez ki tafseel chahiye to bata dein. check competitor saath kaam yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer(
      'kya pehli call se pehle NDA sign ho sakta hai, aur kya aap check karte hain ke aap mere competitor ke saath tu kaam nahi kar rahe?',
      reply, CONS, 'roman-urdu');
    console.log('NDA-CONFLICT REPAIR =>', out.text);
    expect(out.text).toMatch(/NDA/i);
    expect(out.text).toMatch(/competitor|conflict/i);
    expect(out.text).not.toMatch(/competitors ke naam|listed services ye hain|Marketing Audit|499|1200/i);
  });
});

describe('brain1953 (4) custom size + lead time, no size-fit garble/stray price', () => {
  it('exact live shape: custom + lead time declined by name, no £799', async () => {
    const o = await ask('kya sofa custom size mein ban sakta hai, aur custom order banne mein kitna time lagta hai?', FURN, FURN_P);
    console.log('CUSTOM =>', o.responseText);
    expect(o.responseText).toMatch(/custom/i);
    expect(o.responseText).toMatch(/lead time|banne mein|kitna time|made to order/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/799|exact fit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can the sofa be made in a custom size, and how long does a custom order take?',
    'sofa made to order custom size mein milega kya, aur banne mein kitne haftay lagein ge?',
  ])('unseen neighbour, both halves, no stray price: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('CUSTOM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/custom|made to order/i);
    expect(o.responseText).toMatch(/lead time|banne|kitna time|how long|haftay|weeks/i);
    expect(o.responseText).not.toMatch(/799|exact fit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed custom sizes + 6 to 8 weeks lead time quoted', async () => {
    const o = await ask('kya sofa custom size mein ban sakta hai, aur custom order banne mein kitna time lagta hai?', FURN_CUSTOM, FURN_P);
    console.log('CUSTOM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/custom size sofas are made to order/i);
    expect(o.responseText).toMatch(/6 to 8 weeks/i);
    expect(o.responseText).not.toMatch(/799/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: size-fit + stray price + duration garble stripped', () => {
    const reply = 'Fabric Sofa ka size yahan listed nahi hai, is liye main exact fit ka wada nahi kar sakta. Fabric Sofa ki listed price £799.00 hai. Chahein to main team se size confirm karwa dun? Fabric Sofa ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'kya sofa custom size mein ban sakta hai, aur custom order banne mein kitna time lagta hai?',
      reply, FURN, 'roman-urdu');
    console.log('CUSTOM REPAIR =>', out.text);
    expect(out.text).toMatch(/custom/i);
    expect(out.text).toMatch(/lead time|banne mein/i);
    expect(out.text).not.toMatch(/799|exact fit/i);
  });
});

describe('brain1953 regression: normal named price asks still bind', () => {
  it('vest price binds A$59.95', async () => {
    const o = await ask('cooling vest ki price kitni hai?', WAG, WAG_P);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sofa price binds £799 when actually asked', async () => {
    const o = await ask('fabric sofa ki price kitni hai?', FURN, FURN_P);
    expect(o.responseText).toMatch(/799/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('consultation price binds US$150 when actually asked', async () => {
    const o = await ask('strategy consultation ki price kitni hai?', CONS, CONS_P);
    expect(o.responseText).toMatch(/150/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('genuine dry-cleaning service price ask keeps service framing', async () => {
    const o = await ask('dry cleaning service ki price kitni hai aur turnaround kitna hai?', FASH, FASH_P);
    console.log('DRY SERVICE =>', o.responseText);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
