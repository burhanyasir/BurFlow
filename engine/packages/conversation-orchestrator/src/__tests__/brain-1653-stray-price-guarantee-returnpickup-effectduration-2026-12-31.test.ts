import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 16:53 PKT 2026-12-31 live-probe defects (classes):
 * (1) Stray sibling price beside a decline: trade-in decline
 *     appended "Listed price US$12.99", vest washing appended
 *     A$59.95. No price was asked for a named listed item
 *     (kitna = discount, kitni dair = duration), so no stray
 *     listed price ships beside a facet decline.
 * (2) Results-guarantee/refund misparse: consultant "results
 *     ki guarantee... faida na ho tu refund milega" answered
 *     "Tax refund kitna milega" + catalogue dump. Refund in a
 *     guarantee/no-benefit context is service refund policy,
 *     never tax refund; both halves named, no dump.
 * (3) Return pickup vs store pickup: furniture "return pickup
 *     aap karenge, charge kitna" misread as store pickup +
 *     garble + duplicate return lines. Return collection is
 *     its own facet; listed returns policy quoted once,
 *     collection/charge declined by name if unlisted.
 * (4) Cooling duration vs durability: vest "kitni dair chalta
 *     hai" (how long cooling lasts) misread as lifespan/
 *     mazbooti; wash method half dropped. Duration-of-effect
 *     and care/wash are separate facets, both named.
 */
const ELEC = [
  '[DEMO SoundHub Test Electronics] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99\nDetails: Bluetooth over-ear headphones.',
  '[USB Cable] Product: USB Cable\nPrice: USD 12.99\nDetails: Braided USB-C cable.',
].join('\n\n');
const ELEC_TRADEIN_LISTED = `${ELEC}\n\n[Trade-in] Trade-in credit of USD 20 is available when you return old headphones in working condition.`;
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Cooling Mat] Product: Cooling Mat\nPrice: AUD 39.95',
].join('\n\n');
const WAG_LISTED = WAG.replace('Variant: Default | Price: AUD 59.95',
  'Variant: Default | Price: AUD 59.95\nDetails: The cooling lasts up to 4 hours after wetting. The vest is machine washable on a gentle cycle.');
const CONS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call.',
  '[Discovery Call] Service: Discovery Call\nDetails: Free introductory call.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00',
].join('\n\n');
const CONS_POLICY_LISTED = `${CONS}\n\n[Refund policy] Refund policy: if the consultation does not help, a full refund is available within 14 days. Results guarantee: we guarantee a written action plan after every consultation.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[Returns policy] Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_COLLECT_LISTED = `${FURN}\n\n[Return collection] Return collection is available for GBP 29 per item, collected from your home.`;
const ACCT = [
  '[DEMO Ledger Test Accounting] Accounting services.',
  '[Tax Return] Service: Tax Return\nPrice: AUD 199.00\nDetails: Individual tax return preparation.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO SoundHub Test Electronics', businessType: 'electronics' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const ACCT_P = { companyName: 'DEMO Ledger Test Accounting', businessType: 'accountant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('brain1653 (1) no stray sibling price beside a decline', () => {
  it('exact trade-in: decline only, no sibling price', async () => {
    const o = await ask('purane headphones trade-in karke naye par discount mil sakta hai kya, aur kitna?', ELEC, ELEC_P);
    console.log('TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/12\.99|129\.99|listed price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can I trade in my old headphones for a discount on new ones, and how much credit would I get?',
    'purana phone de kar naye par kitna discount milega, trade-in hota hai kya?',
  ])('unseen neighbour, no stray price: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('TRADEIN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/trade-in|discount/i);
    expect(o.responseText).not.toMatch(/12\.99|129\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: named-item price asked beside trade-in keeps its price', async () => {
    const o = await ask('wireless headphones ki price kitni hai aur purane trade-in par discount milega kya?', ELEC, ELEC_P);
    console.log('TRADEIN PRICE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/129\.99/);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed trade-in credit quoted, not declined', async () => {
    const o = await ask('purane headphones trade-in karke naye par discount mil sakta hai kya, aur kitna?', ELEC_TRADEIN_LISTED, ELEC_P);
    console.log('TRADEIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/20/);
    expect(o.responseText).not.toMatch(/trade-in[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: bare sibling price stripped beside decline', () => {
    const reply = 'Purani cheez ka trade-in credit/discount yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Team se confirm kar dein — main team se connect kar dunga.';
    const out = completeCompoundAnswer(
      'purane headphones trade-in karke naye par discount mil sakta hai kya, aur kitna?',
      reply, ELEC, 'roman-urdu');
    console.log('TRADEIN REPAIR =>', out.text);
    expect(out.text).toMatch(/trade-in/i);
    expect(out.text).not.toMatch(/12\.99/);
  });
});

describe('brain1653 (2) results guarantee + service refund, never tax', () => {
  it('exact live shape: both halves named, no tax, no dump', async () => {
    const o = await ask('kya aap results ki guarantee dete hain, aur agar faida na ho tu refund milega kya?', CONS, CONS_P);
    console.log('GUARANTEE =>', o.responseText);
    expect(o.responseText).toMatch(/results ki guarantee|results guarantee/i);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/tax/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'do you guarantee results, and if it does not help will I get a refund?',
    'agar consultation se faida na ho tu paisay wapas milenge kya, koi guarantee hai?',
    'is there a money-back guarantee if we see no benefit from the audit?',
  ])('unseen neighbour, no tax framing or dump: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('GUARANTEE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/guarantee|refund|paisay wapas/i);
    expect(o.responseText).not.toMatch(/tax refund/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed refund policy + results guarantee quoted', async () => {
    const o = await ask('kya aap results ki guarantee dete hain, aur agar faida na ho tu refund milega kya?', CONS_POLICY_LISTED, CONS_P);
    console.log('GUARANTEE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/14 days|full refund/i);
    expect(o.responseText).not.toMatch(/tax/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine tax refund ask keeps tax framing', async () => {
    const o = await ask('mera tax refund kitna milega, aur tax return kab lodge hoga?', ACCT, ACCT_P);
    console.log('TAX GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/tax/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: tax sentence + dump stripped, halves named', () => {
    const reply = 'Tax refund kitna milega aur guarantee yahan listed nahi hai, is liye main is ka wada, advice ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga. results guarantee yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer(
      'kya aap results ki guarantee dete hain, aur agar faida na ho tu refund milega kya?',
      reply, CONS, 'roman-urdu');
    console.log('GUARANTEE REPAIR =>', out.text);
    expect(out.text).toMatch(/results/i);
    expect(out.text).toMatch(/refund/i);
    expect(out.text).not.toMatch(/tax/i);
    expect(out.text).not.toMatch(DUMP);
  });
});

describe('brain1653 (3) return collection is its own facet', () => {
  it('exact live shape: returns quoted once, collection declined, no store pickup/garble', async () => {
    const o = await ask('sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?', FURN, FURN_P);
    console.log('RETURN PICKUP =>', o.responseText);
    expect(o.responseText).toMatch(/14 days/);
    expect(o.responseText.match(/14 days/g)).toHaveLength(1);
    expect(o.responseText).toMatch(/return pickup|return collection/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/store pickup/i);
    expect(o.responseText).not.toMatch(/hoga ki price|karenge ki price|pasand aaya/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'if I do not like the sofa, will you collect the return and what is the collection charge?',
    'return karna ho tu sofa aap ghar se utha lein ge kya, aur collection charges kitne honge?',
  ])('unseen neighbour, collection named, no store pickup: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('RETURN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/return (pickup|collection)|collection/i);
    expect(o.responseText).not.toMatch(/store pickup/i);
    expect(o.responseText).not.toMatch(/price for collection|ki price yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed return collection quoted with its charge', async () => {
    const o = await ask('sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?', FURN_COLLECT_LISTED, FURN_P);
    console.log('RETURN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/return collection/i);
    expect(o.responseText).toMatch(/29/);
    expect(o.responseText).not.toMatch(/store pickup/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine store pickup ask keeps store pickup answer', async () => {
    const o = await ask('store se khud pick kar sakta hun kya, aur delivery kitne din lagegi?', FURN, FURN_P);
    console.log('STORE PICKUP GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/pickup/i);
    expect(o.responseText).not.toMatch(/return collection/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: garble + store pickup + duplicate returns stripped', () => {
    const reply = 'Hoga ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Store pickup yahan listed nahi hai, is liye main is ka wada nahi kar sakta — listed tareeqa delivery hai. Chahein to main team se confirm karwa dun? Exchange/return ke baray mein listed ye hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging. Return/refund ke baray mein listed ye hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.';
    const out = completeCompoundAnswer(
      'sofa pasand na aaya tu return pickup aap karenge kya, aur us ka charge kitna hoga?',
      reply, FURN, 'roman-urdu');
    console.log('RETURN REPAIR =>', out.text);
    expect(out.text.match(/14 days/g)).toHaveLength(1);
    expect(out.text).toMatch(/return pickup|return collection/i);
    expect(out.text).not.toMatch(/store pickup|hoga ki price/i);
  });
});

describe('brain1653 (4) duration-of-effect + wash, never durability', () => {
  it('exact live shape: effect duration + wash both named, no mazbooti, no price', async () => {
    const o = await ask('cooling vest ko wash kaise karun, machine wash ho sakta hai kya aur kitni dair chalta hai?', WAG, WAG_P);
    console.log('VEST WASH+DURATION =>', o.responseText);
    expect(o.responseText).toMatch(/wash/i);
    expect(o.responseText).toMatch(/cooling|thandak/i);
    expect(o.responseText).toMatch(/kitni dair|duration/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/mazboot|kitne arse chalega/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'how do I wash the cooling vest, can it go in the machine, and how long does the cooling last?',
    'vest ki thandak kitni dair rehti hai aur usay dhona kaise hai, machine mein dal sakte hain kya?',
  ])('unseen neighbour, both halves, no durability/price: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('EFFECT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/wash|dhona|machine/i);
    expect(o.responseText).toMatch(/cooling|thandak/i);
    expect(o.responseText).not.toMatch(/mazboot|durability/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed cooling duration + machine wash quoted', async () => {
    const o = await ask('cooling vest ko wash kaise karun, machine wash ho sakta hai kya aur kitni dair chalta hai?', WAG_LISTED, WAG_P);
    console.log('EFFECT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/4 hours/);
    expect(o.responseText).toMatch(/machine wash/i);
    expect(o.responseText).not.toMatch(/mazboot/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine lifespan ask keeps durability framing, wash named, no stray price', async () => {
    const o = await ask('cooling vest kitne saal chalega, mazboot hai kya aur wash kaise karun?', WAG, WAG_P);
    console.log('LIFESPAN GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/mazboot|arse|saal/i);
    expect(o.responseText).toMatch(/wash/i);
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: durability + stray price stripped, halves named', () => {
    const reply = 'Shop the Cooling Vest kitne arse chalega ya kitna mazboot hai, ye tafseel yahan listed nahi hai, is liye main mazbooti ka dawa invent nahi karunga. Listed price A$59.95 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun? Machine wash (machine mein dhona) ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'cooling vest ko wash kaise karun, machine wash ho sakta hai kya aur kitni dair chalta hai?',
      reply, WAG, 'roman-urdu');
    console.log('VEST REPAIR =>', out.text);
    expect(out.text).toMatch(/wash/i);
    expect(out.text).toMatch(/cooling|thandak/i);
    expect(out.text).not.toMatch(/mazboot|59\.95/i);
  });
});
