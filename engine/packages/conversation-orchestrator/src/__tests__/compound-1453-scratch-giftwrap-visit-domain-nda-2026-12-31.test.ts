import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 14:53 PKT 2026-12-31 live defects (classes):
 * (1) FAIL sofa scratch: "billi scratch kare tu fabric
 *     kharab hoga kya, aur warranty mein ye cover hai kya?"
 *     misparsed as Scratch classes for children + fabric
 *     dump, warranty half dropped. Pet-scratch durability
 *     and warranty scope are separate typed facets.
 * (2) Gift-wrap charges: honest decline trailed by facet-
 *     echo garble ("uske ki price yahan listed nahi hai").
 * (3) Child dental: "pehli dental visit hai, kya hoga aur
 *     fees kitni hai?" -> free-meeting misparse + fee, the
 *     what-happens half dropped. Process + bound fee.
 * (4) Custom domain: "apne domain aur email se reply
 *     karega ya BurFlow ke naam se?" -> channels only, the
 *     domain/branding half dropped.
 * (5) NDA: clean declines trailed by a full service
 *     catalogue dump; confidentiality guarantee misparsed
 *     as a bare garanti decline.
 */
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Velvet Sofa] Product: Velvet Sofa\nPrice: GBP 899.00\nVariant: 3-seater | Price: GBP 899.00 | Availability: In stock\nDetails: Upholstered in velvet fabric with foam cushions.',
  '[Oak Bed Frame] Product: Oak Bed Frame\nPrice: GBP 499.00\nVariant: Double | Price: GBP 499.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Warranty policy] Furniture includes a 5-year warranty covering manufacturing defects.',
].join('\n\n');
const FURN_SCRATCH_LISTED = FURN
  .replace('Upholstered in velvet fabric with foam cushions.',
    'Upholstered in scratch-resistant velvet fabric with foam cushions.')
  .replace('Furniture includes a 5-year warranty covering manufacturing defects.',
    'Furniture includes a 5-year warranty covering manufacturing defects. Scratch damage is covered under warranty for 2 years.');
const FASH = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95\nVariant: M | Price: EUR 59.95 | Availability: In stock',
  '[Evening Gown] Product: Evening Gown\nPrice: EUR 149.95\nVariant: S | Price: EUR 149.95 | Availability: In stock',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_GIFT_LISTED = `${FASH}\n\n[Gift wrapping] Gift wrapping is available for EUR 5 per order.`;
const DENT = [
  '[DEMO BrightSmile Test Dental Clinic] Dental clinic in London, prices in pounds sterling.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Examination and oral health assessment.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00',
  '[Root Canal] Service: Root Canal\nPrice: GBP 450.00',
].join('\n\n');
const DENT_NO_PROCESS = DENT.replace('\nDetails: Examination and oral health assessment.', '');
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Pricing] Free plan $0/month with 100 conversations. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include visitor behaviour tracking, lead capture, booking and a dashboard. Works on your website, WhatsApp and email channels.',
].join('\n\n');
const HOME_DOMAIN_LISTED = `${HOME}\n\n[Branding] Custom domain is available: replies can be sent from your own domain and email address.`;
const CONS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a written action plan.',
  '[Monthly Advisory] Service: Monthly Advisory\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Growth Audit] Service: Growth Audit\nPrice: USD 300.00\nDetails: Full funnel review.',
].join('\n\n');
const CONS_NDA_LISTED = `${CONS}\n\n[Confidentiality] We sign an NDA before work begins and keep client information confidential under our confidentiality policy.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const FASH_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const DENT_P = { companyName: 'DEMO BrightSmile Test Dental Clinic', businessType: 'dentist' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound1453 pet-scratch durability + warranty scope', () => {
  it('exact live shape: both halves, never classes/age', async () => {
    const o = await ask('sofa par billi scratch kare tu fabric kharab hoga kya, aur warranty mein ye cover hai kya?', FURN, FURN_P);
    console.log('SOFA SCRATCH =>', o.responseText);
    expect(o.responseText).toMatch(/scratch-resistance|scratch se fabric/i);
    expect(o.responseText).toMatch(/scratch damage warranty mein cover/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/scratch classes|bachon ke liye|age confirm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'will my cat scratching damage the sofa fabric, and is that covered under warranty?',
    'warranty mein scratch damage cover hai kya, aur billi ke nakhun se sofa fabric kharab hoga kya?',
    'kutte ke scratch se sofa kharab hoga kya aur warranty cover karegi kya?',
  ])('unseen neighbour, both halves, no classes: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('SCRATCH NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/scratch/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).toMatch(/cover/i);
    expect(o.responseText).not.toMatch(/scratch classes|classes for children|age confirm/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('misparse reply repaired: classes sentence stripped, facets completed', () => {
    const reply = 'Bachon ke liye Scratch classes yahan listed nahi hai, is liye main is ka price, fee, guarantee, free hona, timeframe ya age confirm nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga. fabric ki tafseel ke baray mein listed ye hai: Upholstered in velvet fabric with foam cushions.';
    const out = completeCompoundAnswer(
      'sofa par billi scratch kare tu fabric kharab hoga kya, aur warranty mein ye cover hai kya?',
      reply, FURN, 'roman-urdu');
    console.log('SCRATCH MISPARSE REPAIR =>', out.text);
    expect(out.text).not.toMatch(/scratch classes|age confirm/i);
    expect(out.text).toMatch(/scratch-resistance/i);
    expect(out.text).toMatch(/scratch damage warranty mein cover/i);
  });
  it('guard: listed scratch-resistant + scratch cover quoted, not declined', async () => {
    const o = await ask('sofa par billi scratch kare tu fabric kharab hoga kya, aur warranty mein ye cover hai kya?', FURN_SCRATCH_LISTED, FURN_P);
    console.log('SCRATCH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/scratch-resistant|scratch damage is covered/i);
    expect(o.responseText).not.toMatch(/scratch-resistance\/durability yahan listed nahi/i);
    expect(o.responseText).not.toMatch(/scratch classes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine Scratch classes ask keeps its classes answer', () => {
    const reply = 'Bachon ke liye Scratch classes yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'bachon ko Scratch sikhate hain kya, Python for kids bhi hota hai kya?',
      reply, CONS, 'roman-urdu');
    console.log('SCRATCH CLASSES GUARD =>', out.text);
    expect(out.text).toMatch(/scratch classes/i);
  });
  it('guard: accidental-damage warranty scope still answered', async () => {
    const o = await ask('sofa ki warranty kitni hai aur accidental damage cover hai kya?', FURN, FURN_P);
    console.log('ACCIDENTAL GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/accidental damage cover/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1453 gift-wrap charges, no facet-echo garble', () => {
  it('exact live shape: honest decline, no uske/jayega price garble', async () => {
    const o = await ask('dress gift ke liye hai, gift wrap ho jayega kya aur uske charges kitne hain?', FASH, FASH_P);
    console.log('GIFT WRAP =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/uske ki price|jayega ki price|ki price yahan listed nahi/i);
    expect(o.responseText).not.toContain('59.95');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'is gift wrapping available for the dress and how much does it cost?',
    'evening gown gift wrap charges kitne hain aur wrap ho jayega kya?',
    'summer dress gift wrap kar dein ge kya, uski fee kitni hogi?',
  ])('unseen neighbour, no echo garble or dress price: %s', async (msg) => {
    const o = await ask(msg, FASH, FASH_P);
    console.log('GIFT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).not.toMatch(/uske ki price|uski ki price|jayega ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('garble reply repaired: uske ki price dropped, decline kept once', () => {
    const reply = 'Gift wrapping yahan listed nahi hai, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi. uske ki price yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'dress gift ke liye hai, gift wrap ho jayega kya aur uske charges kitne hain?',
      reply, FASH, 'roman-urdu');
    console.log('GIFT GARBLE REPAIR =>', out.text);
    expect(out.text).not.toMatch(/uske ki price/i);
    expect(count(out.text, /gift wrap\w*[^.]*listed nahi/gi)).toBe(1);
  });
  it('guard: listed gift wrapping quoted with its charge', async () => {
    const o = await ask('dress gift ke liye hai, gift wrap ho jayega kya aur uske charges kitne hain?', FASH_GIFT_LISTED, FASH_P);
    console.log('GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/EUR 5|5 per order/i);
    expect(o.responseText).not.toMatch(/uske ki price|jayega ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: named dress price ask still answered with its price', async () => {
    const o = await ask('summer dress ki price kya hai aur exchange ho jayega kya?', FASH, FASH_P);
    console.log('DRESS PRICE GUARD =>', o.responseText);
    expect(o.responseText).toContain('59.95');
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1453 first-visit process + bound fee', () => {
  it('exact live shape: process from KB + Dental Checkup fee, no free-meeting', async () => {
    const o = await ask('mere 6 saal ke bachay ki pehli dental visit hai, kya hoga aur fees kitni hai?', DENT, DENT_P);
    console.log('CHILD DENTAL =>', o.responseText);
    expect(o.responseText).toMatch(/pehli visit/i);
    expect(o.responseText).toMatch(/examination|assessment/i);
    expect(o.responseText).toContain('45');
    expect(o.responseText).not.toMatch(/free pehli meeting|saal bachay[^.]*ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    "what happens at my child's first dental visit and how much is the fee?",
    'dental checkup ki fees kitni hai aur pehli visit mein kya hoga?',
    'bachi ki pehli dental visit hai, fees kitni hai aur wahan kya hoga?',
  ])('unseen neighbour, process + fee both halves: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('DENTAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/visit/i);
    expect(o.responseText).toMatch(/examination|assessment|kya hoga|what happens/i);
    expect(o.responseText).toContain('45');
    expect(o.responseText).not.toMatch(/free (pehli|first) (meeting|visit)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('no listed process: honest process decline + bound fee', async () => {
    const o = await ask('mere 6 saal ke bachay ki pehli dental visit hai, kya hoga aur fees kitni hai?', DENT_NO_PROCESS, DENT_P);
    console.log('DENTAL NO PROCESS =>', o.responseText);
    expect(o.responseText).toMatch(/pehli visit mein kya hoga[^.]*listed nahi/i);
    expect(o.responseText).toContain('45');
    expect(o.responseText).not.toMatch(/free pehli meeting/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('misparse reply repaired: free-meeting prefix stripped, fee kept, process added', () => {
    const out = completeCompoundAnswer(
      'mere 6 saal ke bachay ki pehli dental visit hai, kya hoga aur fees kitni hai?',
      'Free pehli meeting yahan listed nahi hai; Dental Checkup GBP 45 listed hai.',
      DENT, 'roman-urdu');
    console.log('DENTAL MISPARSE REPAIR =>', out.text);
    expect(out.text).not.toMatch(/free pehli meeting/i);
    expect(out.text).toContain('45');
    expect(out.text).toMatch(/pehli visit/i);
  });
  it('guard: genuine first-meeting free/paid ask still answered as such', async () => {
    const o = await ask('pehli meeting free hoti hai ya paid?', CONS, CONS_P);
    console.log('FIRST MEETING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/free|paid/i);
    expect(o.responseText).toContain('150');
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1453 custom domain / branding facet', () => {
  it('exact live shape: domain/branding answered honestly, not channels only', async () => {
    const o = await ask('kya agent mere apne domain aur email se reply karega ya BurFlow ke naam se?', HOME, HOME_P);
    console.log('DOMAIN =>', o.responseText);
    expect(o.responseText).toMatch(/custom domain|apne domain/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/email address yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'will replies come from my own domain and email or from BurFlow?',
    'widget par white label branding milegi kya, apne naam se chalega kya?',
    'custom domain use kar sakte hain kya aur replies kis email se jayengi?',
  ])('unseen neighbour, branding half answered: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('DOMAIN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/domain|branding|white[-\s]?label/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed custom domain quoted, not declined', async () => {
    const o = await ask('kya agent mere apne domain aur email se reply karega ya BurFlow ke naam se?', HOME_DOMAIN_LISTED, HOME_P);
    console.log('DOMAIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/custom domain is available|own domain/i);
    expect(o.responseText).not.toMatch(/custom domain\/branding[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: contact email ask still binds the email facet', async () => {
    const o = await ask('aap ka contact email kya hai aur phone number kya hai?', HOME, HOME_P);
    console.log('EMAIL GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/email/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1453 NDA + confidentiality, no catalogue dump', () => {
  it('exact shape: both trust halves, no dump, no garanti misparse', async () => {
    const o = await ask('NDA sign karte hain kya aur confidentiality ki guarantee hai kya?', CONS, CONS_P);
    console.log('NDA =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/confidential/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|in mein se kisi/i);
    expect(o.responseText).not.toMatch(/^\s*garanti yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'kya aap NDA sign karenge aur meri information confidential rahegi kya?',
    'will you sign an NDA and keep my information confidential?',
    'confidentiality ki guarantee hai kya aur NDA bhi sign hoga kya?',
  ])('unseen neighbour, both halves, no dump: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('NDA NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/confidential/i);
    expect(o.responseText).not.toMatch(/listed (services|cheezein) ye hain|listed services here are|in mein se kisi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('dump reply repaired: catalogue + steer stripped, declines kept', () => {
    const reply = 'Garanti yahan listed nahi hai, is liye main is ka wada nahi kar sakta. data confidential rehna — ye yahan listed nahi hai, is liye main is par koi dawa invent nahi karunga. nda sign yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Monthly Advisory, Growth Audit USD 300. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer(
      'NDA sign karte hain kya aur confidentiality ki guarantee hai kya?',
      reply, CONS, 'roman-urdu');
    console.log('NDA DUMP REPAIR =>', out.text);
    expect(out.text).not.toMatch(/listed services|in mein se kisi|garanti yahan/i);
    expect(out.text).toMatch(/confidential/i);
    expect(out.text).toMatch(/nda/i);
  });
  it('guard: listed NDA/confidentiality quoted, no dump', async () => {
    const o = await ask('NDA sign karte hain kya aur confidentiality ki guarantee hai kya?', CONS_NDA_LISTED, CONS_P);
    console.log('NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/confidential/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|in mein se kisi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: lone service-scope decline keeps its listed-services steer', async () => {
    const o = await ask('kya aap tax filing bhi kar dete hain companies ki?', CONS, CONS_P);
    console.log('SCOPE STEER GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/tax filing/i);
    expect(o.responseText).toMatch(/listed services/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
