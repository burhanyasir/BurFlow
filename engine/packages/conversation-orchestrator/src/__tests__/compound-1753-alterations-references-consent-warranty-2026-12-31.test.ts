import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 17:53 PKT 2026-12-31 live defects (classes):
 * (1) Echo garble + catalogue dump: fashion alterations +
 *     charge answered "Hota ki price listed nahi" + echo
 *     decline + services dump. Alterations/tailoring and
 *     the alteration charge are typed facets with clean
 *     names; no dump trails facet answers.
 * (2) Dropped halves: electronics accidental-damage beside
 *     extended-warranty years, consultant client references
 *     beside an NDA decline (+ dump), homepage tracking
 *     consent beside quoted visitor data (+ echo decline).
 *     Each half quoted from listed evidence or declined by
 *     name.
 * (3) Warranty duration binding: "extended warranty kitne
 *     saal" binds the listed warranty years (extended line
 *     first, else the listed 2-year line labelled as listed
 *     warranty); a genuine standard-warranty ask is
 *     unchanged.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Privacy] What data we collect: we collect account data (name, email address, company name, website URL) provided at registration.',
  '[Analytics] Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
].join('\n\n');
const HOME_CONSENT = `${HOME}\n\n[Visitor tracking consent] Visitor tracking runs only after explicit visitor consent; no tracking happens without consent.`;
const FASH = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 199.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 149.95',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_ALTERATIONS = `${FASH}\n\n[Alterations] Alterations and tailoring are available in store. Alteration charge is EUR 15 per garment.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_ACCIDENTAL = `${ELEC}\n\n[Accidental damage] Accidental damage cover is available for laptops and covers drops and spills.`;
const ELEC_EXTENDED = `${ELEC}\n\n[Extended warranty] Extended warranty extends cover to 3 years in total.`;
const CONS = [
  '[DEMO Test Consultant] Business consultant, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
].join('\n\n');
const CONS_TRUST = `${CONS}\n\n[NDA] We sign an NDA before engagement on request.\n\n[Client references] Client references are available on request from previous clients.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const FASH_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const GARBLE = /\b(hota|hoti|kapron alterations tailoring|aap kapron)\s+ki price\b|\bkapron alterations tailoring yahan listed nahi\b|\bvisitor tracking mein exactly\b|\bengagement pehle nda sign yahan listed nahi\b|\bkar damage cover yahan listed nahi\b/i;

describe('compound1753 alterations + alteration charge', () => {
  it('fashion exact: alterations + charge named cleanly, no garble/dump', async () => {
    const o = await ask('kya aap kapron ki alterations ya tailoring karte hain, aur us ka charge kitna hota hai?', FASH, FASH_P);
    console.log('FASH ALTERATIONS =>', o.responseText);
    expect(o.responseText).toMatch(/alterations\/tailoring/i);
    expect(o.responseText).toMatch(/alteration charge/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion guard: listed alterations + charge quoted', async () => {
    const o = await ask('kya aap kapron ki alterations ya tailoring karte hain, aur us ka charge kitna hota hai?', FASH_ALTERATIONS, FASH_P);
    console.log('FASH ALTERATIONS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/alterations/i);
    expect(o.responseText).toMatch(/15/);
    expect(o.responseText).not.toMatch(/alterations\/tailoring karte hain ya nahi[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/alteration charge[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'do you offer tailoring or alterations, and how much do you charge for them?',
    'kapre ki silai ya alteration ho jayegi kya, aur alteration ke charges kitne hain?',
    'alteration service hai kya aur us ki fee kitni hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FASH, FASH_P);
    console.log('ALTERATIONS NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/alterations|tailoring/i);
    expect(o.responseText).toMatch(/alteration charge|charge/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1753 dropped halves', () => {
  it('elec exact: extended warranty years + accidental damage both addressed', async () => {
    const o = await ask('laptop par extended warranty kitne saal ki milti hai, aur kya accidental damage bhi cover hota hai?', ELEC, ELEC_P);
    console.log('ELEC EXTENDED =>', o.responseText);
    expect(o.responseText).toMatch(/2-year|2 saal|2 years/i);
    expect(o.responseText).toMatch(/accidental damage/i);
    expect(o.responseText).toMatch(/accidental damage cover[^.]*listed nahi|accidental damage[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('elec guard: listed accidental cover quoted beside years', async () => {
    const o = await ask('laptop par extended warranty kitne saal ki milti hai, aur kya accidental damage bhi cover hota hai?', ELEC_ACCIDENTAL, ELEC_P);
    console.log('ELEC ACCIDENTAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/2-year/i);
    expect(o.responseText).toMatch(/accidental damage cover is available/i);
    expect(o.responseText).not.toMatch(/accidental damage cover[^.]*listed nahi/i);
  });
  it('cons exact: NDA clean + client references both addressed, no dump', async () => {
    const o = await ask('engagement se pehle kya aap NDA sign karte hain, aur kya main purane clients ke references le sakta hoon?', CONS, CONS_P);
    console.log('CONS NDA REF =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/references/i);
    expect(o.responseText).toMatch(/references[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('cons guard: listed NDA + references quoted, no dump', async () => {
    const o = await ask('engagement se pehle kya aap NDA sign karte hain, aur kya main purane clients ke references le sakta hoon?', CONS_TRUST, CONS_P);
    console.log('CONS TRUST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/references/i);
    expect(o.responseText).not.toMatch(/references[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it('home exact: visitor data + tracking consent both addressed, no echo', async () => {
    const o = await ask('visitor tracking mein aap exactly kya data collect karte hain, aur kya visitor ki consent ke baghair bhi tracking hoti hai?', HOME, HOME_P);
    console.log('HOME CONSENT =>', o.responseText);
    expect(o.responseText).toMatch(/data|analytics|tracking/i);
    expect(o.responseText).toMatch(/consent/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home guard: listed consent quoted beside data', async () => {
    const o = await ask('visitor tracking mein aap exactly kya data collect karte hain, aur kya visitor ki consent ke baghair bhi tracking hoti hai?', HOME_CONSENT, HOME_P);
    console.log('HOME CONSENT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/consent/i);
    expect(o.responseText).not.toMatch(/consent ke baghair tracking hoti hai ya nahi[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it.each([
    ['how many years is the extended warranty, and does it cover accidental damage?', ELEC, ELEC_P, /2-year|2 years/i, /accidental damage/i],
    ['laptop gir kar damage ho jaye tu warranty mein cover hoga kya, aur warranty kitne saal ki hai?', ELEC, ELEC_P, /accidental damage/i, /2-year|2 saal/i],
    ['will you sign an NDA before we start, and can I speak to previous clients as references?', CONS, CONS_P, /nda/i, /references/i],
    ['purane clients ke references mil sakte hain kya, aur NDA sign hoga kya?', CONS, CONS_P, /references/i, /nda/i],
    ['what visitor data do you track, and is tracking done without visitor consent?', HOME, HOME_P, /data|track/i, /consent/i],
    ['visitor ki consent ke baghair tracking hoti hai kya, aur tracking mein kya data aata hai?', HOME, HOME_P, /consent/i, /data|tracking/i],
  ])('unseen neighbour, both halves: %s', async (msg, kb, profile, re1, re2) => {
    const o = await ask(msg as string, kb as string, profile);
    console.log('DROPPED NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(re1 as RegExp);
    expect(o.responseText).toMatch(re2 as RegExp);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1753 warranty duration binding', () => {
  it('extended ask binds listed extended line over standard years', async () => {
    const o = await ask('laptop par extended warranty kitne saal ki milti hai, aur kya accidental damage bhi cover hota hai?', ELEC_EXTENDED, ELEC_P);
    console.log('ELEC EXTENDED LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).toMatch(/3 years|3 saal/i);
    expect(o.responseText).toMatch(/accidental damage/i);
  });
  it('extended ask alone binds listed warranty years, no echo', async () => {
    const o = await ask('extended warranty kitne saal ki milti hai?', ELEC, ELEC_P);
    console.log('ELEC EXTENDED ALONE =>', o.responseText);
    expect(o.responseText).toMatch(/2-year|2 saal/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine standard warranty ask unchanged', async () => {
    const o = await ask('laptop ki warranty kitne saal ki hai?', ELEC_EXTENDED, ELEC_P);
    console.log('ELEC STANDARD =>', o.responseText);
    expect(o.responseText).toMatch(/2-year/i);
    expect(o.responseText).not.toMatch(/extended warranty[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: standard warranty + accidental, standard years kept', async () => {
    const o = await ask('warranty kitne saal ki hai aur accidental damage cover hai kya?', ELEC, ELEC_P);
    console.log('ELEC STANDARD ACCIDENTAL =>', o.responseText);
    expect(o.responseText).toMatch(/2-year/i);
    expect(o.responseText).toMatch(/accidental damage/i);
  });
});

describe('compound1753 live replies repaired', () => {
  it('live replies: garble/dump stripped, halves kept clean', () => {
    const cases: Array<[string, string, string, RegExp[]]> = [
      ['kya aap kapron ki alterations ya tailoring karte hain, aur us ka charge kitna hota hai?',
        'Hota ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. kapron alterations tailoring yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Denim Jacket, Leather Jacket, Linen Shirt, Wool Coat, Cotton T-Shirt. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        FASH, [/alterations\/tailoring/i, /alteration charge/i]],
      ['laptop par extended warranty kitne saal ki milti hai, aur kya accidental damage bhi cover hota hai?',
        'Warranty ke baray mein yahan ye listed hai: All electronics include a 2-year warranty covering manufacturing defects.',
        ELEC, [/2-year/i, /accidental damage/i]],
      ['laptop par extended warranty kitne saal ki milti hai, aur kya accidental damage bhi cover hota hai?',
        'Warranty ke baray mein yahan ye listed hai: All electronics include a 2-year warranty covering manufacturing defects.',
        ELEC_EXTENDED, [/extended warranty/i, /3 years/i, /accidental damage/i]],
      ['engagement se pehle kya aap NDA sign karte hain, aur kya main purane clients ke references le sakta hoon?',
        'Engagement pehle nda sign yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        CONS, [/nda sign karna/i, /references/i]],
      ['visitor tracking mein aap exactly kya data collect karte hain, aur kya visitor ki consent ke baghair bhi tracking hoti hai?',
        'Kya personal data collect hota hai — yahan ye listed hai: What data we collect: we collect account data (name, email address, company name, website URL) provided at registration. Exact privacy tafseel team confirm kar degi — chahein to main aap ko team se connect kar dun? Visitor/analytics ke baray mein listed ye hai: Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys. visitor tracking mein exactly yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
        HOME, [/consent/i, /analytics|data/i]],
      ['visitor tracking mein aap exactly kya data collect karte hain, aur kya visitor ki consent ke baghair bhi tracking hoti hai?',
        'Visitor/analytics ke baray mein listed ye hai: Analytics dashboard: conversation volume, traffic sources, time on page. visitor tracking mein exactly yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
        HOME_CONSENT, [/only after explicit visitor consent/i]],
    ];
    for (const [msg, reply, kb, res] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      expect(out.text).not.toMatch(GARBLE);
      expect(out.text).not.toMatch(DUMP);
      expect((out.text.match(/accidental damage cover[^.]*listed nahi/gi) || []).length).toBeLessThanOrEqual(1);
      expect((out.text.match(/references[^.]*listed nahi/gi) || []).length).toBeLessThanOrEqual(1);
    }
  });
  it('guard: explicit services list ask keeps its list', () => {
    const reply = 'Yahan listed services ye hain: Strategy Consultation USD 150, Marketing Audit USD 499. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer('aap ki services kya kya hain, list bata dein?', reply, CONS, 'roman-urdu');
    console.log('SERVICES GUARD =>', out.text);
    expect(out.text).toMatch(/listed services/i);
  });
  it('guard: order reference number is not a client reference', () => {
    const reply = 'Order ka reference number yahan listed nahi hai, is liye main andaza nahi lagaunga. Team confirm kar degi.';
    const out = completeCompoundAnswer('mera order reference number kya hai, aur delivery kitne din mein hogi?', reply, CONS, 'roman-urdu');
    console.log('ORDER REF GUARD =>', out.text);
    expect(out.text).not.toMatch(/purane clients ke references/i);
  });
});
