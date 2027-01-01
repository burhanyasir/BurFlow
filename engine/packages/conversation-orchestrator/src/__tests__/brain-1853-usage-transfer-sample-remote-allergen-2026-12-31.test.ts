import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 18:53 PKT 2026-12-31 live-probe defects (classes):
 * (1) Usage/how-to-use misbind: "cooling vest ko geela kar
 *     ke pehnana hota hai kya, aur barish mein use karna
 *     safe hai ya nahi?" bound the XL Pet Cooling Mat
 *     sibling + stray A$64.95, wet-use half dropped. Wet/
 *     dampen + rain use bind the NAMED product, both halves
 *     quoted or declined by name, no sibling price.
 * (2) Data-transfer misparse: trade-in + "naye laptop par
 *     data transfer ki service hai kya?" answered as
 *     personal-data/privacy + stray US$12.99. Data
 *     transfer/migration is a service facet, never privacy;
 *     the trade-in decline carries no stray price.
 * (3) Sample misparse: "sofa ka fabric sample pehle
 *     mangwa sakta hoon, sample free hai ya charge?"
 *     answered as material/skin safety + stray £799.
 *     Sample/swatch availability + free/charge is its own
 *     facet, never material safety, no full product price.
 * (4) Remote-delivery misparse: "consultation remote video
 *     call par hoti hai ya onsite, deliverables kya milte
 *     hain?" answered as a media/picture request,
 *     deliverables dropped + stray US$150. Remote/onsite
 *     delivery mode is its own facet; deliverables never
 *     dropped; no stray price.
 * (5) Allergen halves dropped: "peanut allergy… cross
 *     contamination se kaise bachte hain, kids menu hai
 *     kya?" answered peanut-presence only. Cross-
 *     contamination protocol + kids menu are separate
 *     facets, neither dropped, no invented protocol.
 */
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S | Price: AUD 59.95\nVariant: M | Price: AUD 59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
].join('\n\n');
const WAG_USAGE = `${WAG}\n\n[Dog Cooling Vest usage] Dog Cooling Vest usage: dampen the vest with water before wearing it. The vest can be used in light rain.`;
const ELEC = [
  '[DEMO SoundHub Test Electronics] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99\nDetails: 16GB RAM.',
  '[USB Cable] Product: USB Cable\nPrice: USD 12.99',
].join('\n\n');
const ELEC_TRANSFER = `${ELEC}\n\n[Data transfer] Data transfer service: we transfer your files and settings to your new laptop for USD 29.`;
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 649.00',
].join('\n\n');
const FURN_SAMPLE = `${FURN}\n\n[Fabric samples] Fabric samples are available free of charge before you order.`;
const CONS = [
  '[DEMO BrightPath Test Consultant] Consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
].join('\n\n');
const CONS_BARE = [
  '[DEMO BrightPath Test Consultant] Consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00',
].join('\n\n');
const REST = [
  '[DEMO Bella Test Restaurant] Restaurant.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Allergen protocol] Allergen cross-contamination protocol: peanut dishes are prepared in a separate area with cleaned utensils.\n\n[Kids menu] Kids menu available with smaller portions.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const ELEC_P = { companyName: 'DEMO SoundHub Test Electronics', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const CONS_P = { companyName: 'DEMO BrightPath Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Bella Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1853 (1) wet/rain usage binds named product, no sibling price', () => {
  it('exact live shape: both halves named for the vest, no mat, no A$64.95', async () => {
    const o = await ask('cooling vest ko geela kar ke pehnana hota hai kya, aur barish mein use karna safe hai ya nahi?', WAG, WAG_P);
    console.log('WET-RAIN =>', o.responseText);
    expect(o.responseText).toMatch(/geela|wet|dampen/i);
    expect(o.responseText).toMatch(/barish|rain/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/cooling mat/i);
    expect(o.responseText).not.toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'do I wet the cooling vest before putting it on, and is it safe to use in the rain?',
    'vest ko paani se geela karna hota hai kya pehnane se pehle, aur barish mein chalega kya?',
  ])('unseen neighbour, both halves, no sibling: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('WET-RAIN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/geela|wet|dampen/i);
    expect(o.responseText).toMatch(/barish|rain/i);
    expect(o.responseText).not.toMatch(/cooling mat|64\.95/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed vest usage quoted, mat never binds', async () => {
    const o = await ask('cooling vest ko geela kar ke pehnana hota hai kya, aur barish mein use karna safe hai ya nahi?', WAG_USAGE, WAG_P);
    console.log('WET-RAIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/dampen the vest/i);
    expect(o.responseText).toMatch(/light rain/i);
    expect(o.responseText).not.toMatch(/cooling mat|64\.95/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: mat sibling + stray price stripped, both halves named', () => {
    const reply = 'XL Pet Cooling Mat ke is istemal (barish) ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price A$64.95 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?';
    const out = completeCompoundAnswer(
      'cooling vest ko geela kar ke pehnana hota hai kya, aur barish mein use karna safe hai ya nahi?',
      reply, WAG, 'roman-urdu');
    console.log('WET-RAIN REPAIR =>', out.text);
    expect(out.text).toMatch(/geela|wet|dampen/i);
    expect(out.text).toMatch(/barish|rain/i);
    expect(out.text).not.toMatch(/cooling mat|64\.95/i);
  });
});

describe('brain1853 (2) data-transfer service, never privacy, no stray price', () => {
  it('exact live shape: trade-in + transfer declined by name, no privacy, no US$12.99', async () => {
    const o = await ask('kya aap purana phone trade-in mein lete hain, aur naye laptop par data transfer ki service hai kya?', ELEC, ELEC_P);
    console.log('TRANSFER =>', o.responseText);
    expect(o.responseText).toMatch(/trade[-\s]?in/i);
    expect(o.responseText).toMatch(/data transfer/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/personal data|privacy/i);
    expect(o.responseText).not.toMatch(/12\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'do you take my old phone as trade-in, and do you offer a data transfer service to the new laptop?',
    'purana laptop trade-in ho jayega kya, aur data migration ki service milti hai kya?',
  ])('unseen neighbour, both halves, no privacy/stray: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('TRANSFER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/trade[-\s]?in/i);
    expect(o.responseText).toMatch(/data (transfer|migration)/i);
    expect(o.responseText).not.toMatch(/personal data|privacy|12\.99/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed data-transfer service quoted beside trade-in decline', async () => {
    const o = await ask('kya aap purana phone trade-in mein lete hain, aur naye laptop par data transfer ki service hai kya?', ELEC_TRANSFER, ELEC_P);
    console.log('TRANSFER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/transfer your files/i);
    expect(o.responseText).toMatch(/trade[-\s]?in/i);
    expect(o.responseText).not.toMatch(/personal data|privacy|12\.99/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: privacy sentence + stray price stripped', () => {
    const reply = 'Kya personal data collect hota hai — ye yahan listed nahi hai, is liye main is par koi dawa invent nahi karunga. Exact privacy tafseel team confirm kar degi — chahein to main aap ko team se connect kar dun? Purana item trade-in karke naye ke saath exchange karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Purani cheez ka trade-in credit/discount yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Team se confirm kar dein — main team se connect kar dunga.';
    const out = completeCompoundAnswer(
      'kya aap purana phone trade-in mein lete hain, aur naye laptop par data transfer ki service hai kya?',
      reply, ELEC, 'roman-urdu');
    console.log('TRANSFER REPAIR =>', out.text);
    expect(out.text).toMatch(/data transfer/i);
    expect(out.text).not.toMatch(/personal data|privacy|12\.99/i);
  });
});

describe('brain1853 (3) fabric sample/swatch, never material safety, no full price', () => {
  it('exact live shape: sample + free/charge declined by name, no £799, no skin safety', async () => {
    const o = await ask('kya sofa ka fabric sample pehle mangwa sakta hoon, aur sample free hai ya charge lagta hai?', FURN, FURN_P);
    console.log('SAMPLE =>', o.responseText);
    expect(o.responseText).toMatch(/sample|swatch/i);
    expect(o.responseText).toMatch(/free|charge/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/skin safety|material aur skin/i);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can I order a fabric swatch for the sofa first, and is the swatch free or charged?',
    'sofa ka kapra sample pehle mil sakta hai kya, sample ka charge kitna hai?',
  ])('unseen neighbour, sample named, no full price: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('SAMPLE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/sample|swatch/i);
    expect(o.responseText).not.toMatch(/skin safety|fabric\/material|799/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed free fabric samples quoted, no sofa price', async () => {
    const o = await ask('kya sofa ka fabric sample pehle mangwa sakta hoon, aur sample free hai ya charge lagta hai?', FURN_SAMPLE, FURN_P);
    console.log('SAMPLE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/fabric samples are available free/i);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: material/skin sentence + stray price stripped', () => {
    const reply = 'Fabric Sofa ka material aur skin safety yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price £799.00 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun?';
    const out = completeCompoundAnswer(
      'kya sofa ka fabric sample pehle mangwa sakta hoon, aur sample free hai ya charge lagta hai?',
      reply, FURN, 'roman-urdu');
    console.log('SAMPLE REPAIR =>', out.text);
    expect(out.text).toMatch(/sample|swatch/i);
    expect(out.text).toMatch(/free|charge/i);
    expect(out.text).not.toMatch(/skin safety|799/i);
  });
});

describe('brain1853 (4) remote/onsite delivery mode + deliverables, never media', () => {
  it('exact live shape: listed video call + written summary quoted, no media decline, no US$150', async () => {
    const o = await ask('kya consultation remote video call par hoti hai ya onsite aana hoga, aur akhir mein deliverables kya milte hain?', CONS, CONS_P);
    console.log('REMOTE =>', o.responseText);
    expect(o.responseText).toMatch(/video call/i);
    expect(o.responseText).toMatch(/written summary|deliverable/i);
    expect(o.responseText).not.toMatch(/tasveer\/video|media yahan|picture/i);
    expect(o.responseText).not.toMatch(/150/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unlisted: remote/onsite + deliverables both declined by name, no media/price', async () => {
    const o = await ask('kya consultation remote video call par hoti hai ya onsite aana hoga, aur akhir mein deliverables kya milte hain?', CONS_BARE, CONS_P);
    console.log('REMOTE BARE =>', o.responseText);
    expect(o.responseText).toMatch(/remote|video call/i);
    expect(o.responseText).toMatch(/onsite|on-site/i);
    expect(o.responseText).toMatch(/deliverable/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/tasveer|media|150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'is the consultation held remotely by video call or do I come onsite, and what deliverables do I get?',
    'consultation online video call par hogi ya office aana hoga, aur akhir mein kya deliverables milenge?',
  ])('unseen neighbour, both halves, no media misparse: %s', async (msg) => {
    const o = await ask(msg, CONS_BARE, CONS_P);
    console.log('REMOTE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/remote|video call|online/i);
    expect(o.responseText).toMatch(/deliverable/i);
    expect(o.responseText).not.toMatch(/tasveer|150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: media sentence + stray price stripped, both halves answered', () => {
    const reply = 'Strategy Consultation ki tasveer/video main yahan se nahi bhej sakta — media yahan listed tafseel mein nahi hai. Product page par tasveerein dekh sakte hain. Listed price US$150.00 hai.';
    const out = completeCompoundAnswer(
      'kya consultation remote video call par hoti hai ya onsite aana hoga, aur akhir mein deliverables kya milte hain?',
      reply, CONS, 'roman-urdu');
    console.log('REMOTE REPAIR =>', out.text);
    expect(out.text).toMatch(/video call/i);
    expect(out.text).toMatch(/written summary|deliverable/i);
    expect(out.text).not.toMatch(/tasveer|media|150/i);
  });
});

describe('brain1853 (5) cross-contamination protocol + kids menu, neither dropped', () => {
  it('exact live shape: protocol + kids menu declined by name, no invented protocol', async () => {
    const o = await ask('agar kisi ko peanut allergy ho tu kitchen mein cross contamination se kaise bachte hain, aur bachon ke liye kids menu hai kya?', REST, REST_P);
    console.log('ALLERGEN =>', o.responseText);
    expect(o.responseText).toMatch(/cross[-\s]?contamination/i);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/separate area|cleaned utensils/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'if someone has a peanut allergy, how do you prevent cross-contamination in the kitchen, and is there a kids menu?',
    'allergy walon ke liye cross contamination ka protocol kya hai, aur bachon ka menu hai kya?',
  ])('unseen neighbour, both halves named: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('ALLERGEN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/cross[-\s]?contamination/i);
    expect(o.responseText).toMatch(/kids menu|bachon ka menu/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed protocol + kids menu quoted', async () => {
    const o = await ask('agar kisi ko peanut allergy ho tu kitchen mein cross contamination se kaise bachte hain, aur bachon ke liye kids menu hai kya?', REST_LISTED, REST_P);
    console.log('ALLERGEN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/separate area/i);
    expect(o.responseText).toMatch(/kids menu available/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: peanut-presence-only completed with both halves', () => {
    const out = completeCompoundAnswer(
      'agar kisi ko peanut allergy ho tu kitchen mein cross contamination se kaise bachte hain, aur bachon ke liye kids menu hai kya?',
      'Peanut (moongphali) hona ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      REST, 'roman-urdu');
    console.log('ALLERGEN REPAIR =>', out.text);
    expect(out.text).toMatch(/cross[-\s]?contamination/i);
    expect(out.text).toMatch(/kids menu/i);
  });
});

describe('brain1853 regression: normal named price asks still bind', () => {
  it('vest price binds A$59.95, not the mat', async () => {
    const o = await ask('cooling vest ki price kitni hai?', WAG, WAG_P);
    console.log('PRICE VEST =>', o.responseText);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('laptop price binds US$899.99', async () => {
    const o = await ask('laptop ki price kitni hai?', ELEC, ELEC_P);
    console.log('PRICE LAPTOP =>', o.responseText);
    expect(o.responseText).toMatch(/899\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('sofa price binds £799 when actually asked', async () => {
    const o = await ask('fabric sofa ki price kitni hai?', FURN, FURN_P);
    console.log('PRICE SOFA =>', o.responseText);
    expect(o.responseText).toMatch(/799/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('consultation price binds US$150 when actually asked', async () => {
    const o = await ask('strategy consultation ki price kitni hai?', CONS, CONS_P);
    console.log('PRICE CONS =>', o.responseText);
    expect(o.responseText).toMatch(/150/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
