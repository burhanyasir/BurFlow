import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 22:53 PKT 2026-12-31 live defects (classes):
 * (1) WAG between-sizes + wash: only the care decline
 *     shipped, between-sizes half dropped.
 * (2) FASHION gift wrap + gift-receipt exchange: gift wrap
 *     misparsed as a tax-invoice ask.
 * (3) FURN fabric samples + warranty: samples misparsed as
 *     material/skin safety + sofa price dump.
 * (4) DENT children age + sedation: only age decline,
 *     sedation half dropped.
 * (5) CONS team size + industries + client reference:
 *     price garble "Team bari ki price listed nahi hai".
 * (6) REST private party 20 + BYO corkage: party half
 *     dropped, only corkage decline.
 * (7) HOME data storage location + GDPR + delete: storage
 *     location half dropped.
 * (8) HOME websites-per-plan + team members: websites half
 *     vague + irrelevant setup dump.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Team members] Team members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members.',
  '[Setup time] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
  '[Data we collect] What data we collect: we collect account data (name, email address, company name, website URL) provided at registration; conversation data exchanged through a customer widget; lead details a visitor shares in conversation.',
  '[Delete data] Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Data storage] Customer data is stored on servers in the European Union (Frankfurt region).\n\n[Websites] Websites per plan: Free plan 1 website, Starter plan 3 websites, Pro plan 10 websites, Advanced plan unlimited websites.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Size chart] Size chart: chest 40-50 cm size M, chest 50-60 cm size L. Between sizes, choose the larger size.\n\n[Care] Hand wash the vest gently in cold water.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Gift wrap] Gift wrapping is available at checkout for EUR 4.95 per order.\n\n[Gift receipt] Exchanges with a gift receipt are accepted within 30 days.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Fabric samples] Free fabric samples are available to order before you buy.\n\n[Warranty] Sofas include a 5-year warranty on the frame.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[Root Canal] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Children] Children are treated from age 3.\n\n[Sedation] IV sedation is available for anxious patients.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Strategy Session] Service: Strategy Session\nPrice: USD 150',
  '[Growth Audit] Service: Growth Audit\nPrice: USD 499',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Team] Our team of 14 consultants works with retail, healthcare and fintech clients.\n\n[References] Client references are available on request.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Menu: Grilled Salmon\nPrice: GBP 18.50',
  '[Pasta] Menu: Pasta\nPrice: GBP 14.00',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Private dining] Private dining for groups of up to 30 guests is available.\n\n[Corkage] Corkage is GBP 15 per bottle for your own wine.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('brain2253 between-sizes + wash', () => {
  it('wag exact: both halves honest, no invented size-up', async () => {
    const o = await ask('mera dog do sizes ke darmiyan hai, konsa size lun, aur vest ko wash kaise karna hai?', WAG, WAG_P);
    console.log('WAG SIZES WASH =>', o.responseText);
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).toMatch(/do sizes|between sizes|size chart|measurement/i);
    expect(o.responseText).toMatch(/(size|measurement)[^.]*listed nahi|listed nahi[^.]*size/i);
    expect(o.responseText).toMatch(/wash/i);
    expect(o.responseText).not.toMatch(/bara size (le|lena|lein)|larger size (is|choose)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed size chart + between-sizes guidance + wash quoted', async () => {
    const o = await ask('mera dog do sizes ke darmiyan hai, konsa size lun, aur vest ko wash kaise karna hai?', WAG_LISTED, WAG_P);
    console.log('WAG SIZES LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/larger|bara/i);
    expect(o.responseText).toMatch(/hand wash/i);
  });
  it.each([
    'my dog is between two sizes, which size should I pick, and how do I wash the vest?',
    'size samajh nahi aa raha, do size ke beech mein hai, aur isay dhona kaise hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('SIZES NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).toMatch(/wash|dho/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 gift wrap + gift-receipt exchange', () => {
  it('fashion exact: gift wrap honest, exchange from policy, no invoice misroute', async () => {
    const o = await ask('kya gift wrap milta hai, aur gift receipt ke sath exchange ho sakta hai kya?', FASHION, FASHION_P);
    console.log('FASHION GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).not.toMatch(/tax invoice|gst invoice|invoice ka wada|invoice bheja/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed gift wrap price + gift-receipt exchange quoted', async () => {
    const o = await ask('kya gift wrap milta hai, aur gift receipt ke sath exchange ho sakta hai kya?', FASHION_LISTED, FASHION_P);
    console.log('FASHION GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/4\.95/);
    expect(o.responseText).toMatch(/gift receipt/i);
    expect(o.responseText).not.toMatch(/tax invoice/i);
  });
  it.each([
    'do you offer gift wrapping, and can I exchange with a gift receipt?',
    'tohfe ke liye gift wrap ho jayega kya, aur gift receipt par exchange mumkin hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FASHION, FASHION_P);
    console.log('GIFT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(/tax invoice|gst invoice|invoice ka wada|invoice bheja/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine tax-invoice ask keeps its half', async () => {
    const o = await ask('kya order ke baad tax invoice milta hai, aur gift wrap bhi ho sakta hai?', FASHION, FASHION_P);
    console.log('FASHION INVOICE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/invoice/i);
    expect(o.responseText).toMatch(/gift wrap/i);
  });
});

describe('brain2253 fabric samples + warranty', () => {
  it('furn exact: samples honest, warranty decline, no material/price dump', async () => {
    const o = await ask('sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?', FURN, FURN_P);
    console.log('FURN SAMPLES =>', o.responseText);
    expect(o.responseText).toMatch(/sample/i);
    expect(o.responseText).toMatch(/sample\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(/material aur skin|skin safety/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed free samples + warranty quoted', async () => {
    const o = await ask('sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?', FURN_LISTED, FURN_P);
    console.log('FURN SAMPLES LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/free fabric samples|samples[^.]*free/i);
    expect(o.responseText).toMatch(/5-year|5 saal/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
  });
  it.each([
    'can I order fabric samples to my home first, and how long is the sofa warranty?',
    'kapre ke sample pehle ghar bhejte hain kya, aur warranty kitne saal ki hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('SAMPLES NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/sample/i);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 children age + sedation', () => {
  it('dent exact: age + sedation both honest, no invented sedation', async () => {
    const o = await ask('kya bachon ka ilaaj bhi hota hai, kis umar se, aur dard ke liye sedation milti hai kya?', DENT, DENT_P);
    console.log('DENT CHILD SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/bachon|children|umar|age/i);
    expect(o.responseText).toMatch(/(umar|age|bachon)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/sedation[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/sedation (milti hai|is available|available hai)(?![^.]*listed nahi)/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed children age + sedation quoted', async () => {
    const o = await ask('kya bachon ka ilaaj bhi hota hai, kis umar se, aur dard ke liye sedation milti hai kya?', DENT_LISTED, DENT_P);
    console.log('DENT CHILD LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/age 3|3 saal/i);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).not.toMatch(/sedation[^.]*listed nahi/i);
  });
  it.each([
    'do you treat children, from what age, and is sedation available for pain?',
    'bachay ka treatment kis age se start hota hai, aur sedation ka option hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('CHILD NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/bach|children|age|umar/i);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 team size + industries + client reference', () => {
  it('cons exact: all three halves honest, zero price garble/dump', async () => {
    const o = await ask('aap ki team kitni bari hai, kin industries mein kaam kiya hai, aur koi client reference mil sakta hai?', CONS, CONS_P);
    console.log('CONS TEAM =>', o.responseText);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).toMatch(/(team|tadaad)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/industr/i);
    expect(o.responseText).toMatch(/industr\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/reference/i);
    expect(o.responseText).not.toMatch(/ki price|price[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed team/industries/references quoted', async () => {
    const o = await ask('aap ki team kitni bari hai, kin industries mein kaam kiya hai, aur koi client reference mil sakta hai?', CONS_LISTED, CONS_P);
    console.log('CONS TEAM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/14/);
    expect(o.responseText).toMatch(/retail|healthcare|fintech/i);
    expect(o.responseText).toMatch(/reference/i);
    expect(o.responseText).not.toMatch(/ki price/i);
  });
  it.each([
    'how big is your team, which industries have you worked in, and can I get a client reference?',
    'team mein kitne log hain, kis kis sector mein kaam karte hain, aur purane client ka reference milega?',
  ])('unseen neighbour, all halves clean: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('TEAM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).toMatch(/industr|sector/i);
    expect(o.responseText).toMatch(/reference/i);
    expect(o.responseText).not.toMatch(/ki price|price[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 private party + BYO corkage', () => {
  it('rest exact: party + corkage both present honest', async () => {
    const o = await ask('20 logon ki private party ho sakti hai kya, aur apni bottle la sakte hain, corkage kitna hai?', REST, REST_P);
    console.log('REST PARTY =>', o.responseText);
    expect(o.responseText).toMatch(/private (party|dining)|party/i);
    expect(o.responseText).toMatch(/(party|private|group)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/corkage|byo|apni bottle/i);
    expect(o.responseText).toMatch(/(corkage|byo)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed private dining + corkage quoted', async () => {
    const o = await ask('20 logon ki private party ho sakti hai kya, aur apni bottle la sakte hain, corkage kitna hai?', REST_LISTED, REST_P);
    console.log('REST PARTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/30 guests|private dining/i);
    expect(o.responseText).toMatch(/15/);
    expect(o.responseText).not.toMatch(/corkage[^.]*listed nahi/i);
  });
  it.each([
    'can we book a private party for 20 people, and can we bring our own bottle, what is the corkage?',
    '15 bandon ki birthday party private area mein ho sakti hai, aur apni sharab laane par corkage lagega kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('PARTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/party|private|group/i);
    expect(o.responseText).toMatch(/corkage|byo|bottle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 data storage location + GDPR + delete', () => {
  it('home exact: storage location named honest beside GDPR/delete', async () => {
    const o = await ask('customer data kahan store hota hai, aur kya aap GDPR compliant hain? data delete karwana ho tu kaise hoga?', HOME, HOME_P);
    console.log('HOME STORAGE =>', o.responseText);
    expect(o.responseText).toMatch(/store|storage|host/i);
    // Honest either way: a listed hosting/storage line
    // quoted, or the storage location declined by name —
    // never silently dropped (live defect), never invented.
    expect(o.responseText).toMatch(/(store|storage|host)[^.]*listed nahi|where data is (processed|stored|hosted)|stored on servers/i);
    expect(o.responseText).toMatch(/gdpr/i);
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed storage region quoted', async () => {
    const o = await ask('customer data kahan store hota hai, aur kya aap GDPR compliant hain? data delete karwana ho tu kaise hoga?', HOME_LISTED, HOME_P);
    console.log('HOME STORAGE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/frankfurt|european union/i);
    expect(o.responseText).not.toMatch(/(store|storage)[^.]*listed nahi/i);
  });
  it.each([
    'where is customer data stored, are you GDPR compliant, and how do I delete my data?',
    'data kis mulk ke servers par rehta hai, aur account delete karne se data bhi delete ho jata hai kya?',
  ])('unseen neighbour, storage half clean: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('STORAGE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/store|storage|server/i);
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2253 websites per plan + team members', () => {
  it('home exact: websites limit honest, team sizes exact, no setup dump', async () => {
    const o = await ask('ek plan mein kitni websites par widget lag sakta hai, aur team ke kitne members dashboard use kar sakte hain?', HOME, HOME_P);
    console.log('HOME SITES =>', o.responseText);
    expect(o.responseText).toMatch(/website/i);
    expect(o.responseText).toMatch(/websites?[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/1 team member/i);
    expect(o.responseText).toMatch(/50 team members/i);
    expect(o.responseText).not.toMatch(/setup time|deploy in under|embed script/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed websites-per-plan quoted beside team sizes', async () => {
    const o = await ask('ek plan mein kitni websites par widget lag sakta hai, aur team ke kitne members dashboard use kar sakte hain?', HOME_LISTED, HOME_P);
    console.log('HOME SITES LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/3 websites|10 websites/i);
    expect(o.responseText).toMatch(/50 team members/i);
    expect(o.responseText).not.toMatch(/websites?[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/setup time|embed script/i);
  });
  it.each([
    'how many websites can I put the widget on in one plan, and how many team members can use the dashboard?',
    'Starter plan mein kitni sites cover hoti hain, aur team ke kitne bande dashboard dekh sakte hain?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('SITES NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/website|site/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/setup time|embed script/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine setup-time ask keeps its answer', async () => {
    const o = await ask('setup mein kitna time lagta hai, aur team ke kitne members dashboard use kar sakte hain?', HOME, HOME_P);
    console.log('HOME SETUP GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/10 minutes|setup/i);
    expect(o.responseText).toMatch(/team member/i);
  });
});

describe('brain2253 live replies repaired', () => {
  it('live replies: dropped halves completed, garble/dump stripped', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['mera dog do sizes ke darmiyan hai, konsa size lun, aur vest ko wash kaise karna hai?',
        'Care instructions yahan listed nahi hain, is liye main andaza nahi lagaunga — product page ya team se confirm kar lein.',
        WAG, [/size/i, /wash/i], []],
      ['kya gift wrap milta hai, aur gift receipt ke sath exchange ho sakta hai kya?',
        'Order ke baad tax invoice (GST invoice/receipt) milta hai ya nahi, ye yahan listed nahi hai, is liye main invoice ka wada nahi kar sakta. Exchange/return ke baray mein listed ye hai: Wrong-size exchange is available within 30 days of delivery.',
        FASHION, [/gift wrap/i, /exchange/i], [/tax invoice/i]],
      ['sofa ke fabric samples ghar mangwa sakte hain kya, aur sofa par warranty kitni hai?',
        'Fabric Sofa ka material aur skin safety yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price £799.00 hai. Warranty ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        FURN, [/sample/i, /warranty/i], [/skin safety/i, /799/]],
      ['kya bachon ka ilaaj bhi hota hai, kis umar se, aur dard ke liye sedation milti hai kya?',
        'Umar (age suitability) ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        DENT, [/umar|age|bachon/i, /sedation/i], []],
      ['aap ki team kitni bari hai, kin industries mein kaam kiya hai, aur koi client reference mil sakta hai?',
        'Team bari ki price yahan listed nahi hai.',
        CONS, [/team/i, /industr/i, /reference/i], [/ki price/i, DUMP]],
      ['20 logon ki private party ho sakti hai kya, aur apni bottle la sakte hain, corkage kitna hai?',
        'BYO / corkage yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?',
        REST, [/party|private/i, /corkage/i], []],
      ['customer data kahan store hota hai, aur kya aap GDPR compliant hain? data delete karwana ho tu kaise hoga?',
        'Workspace owners can delete their whole workspace, or delete their entire account from dashboard settings. SOC2 / ISO 27001 / GDPR certification ya compliance yahan listed nahi hai.',
        HOME, [/store|storage/i, /gdpr/i, /delete/i], []],
      ['ek plan mein kitni websites par widget lag sakta hai, aur team ke kitne members dashboard use kar sakte hain?',
        'Websites/team ki exact limit yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed tafseel ye hai: Team members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members. Ji haan — listed ye hai: Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website, customize the widget, and paste the embed script on your site.',
        HOME, [/website/i, /50 team members/i], [/setup time|embed script/i]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR2253 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
    }
  });
});
