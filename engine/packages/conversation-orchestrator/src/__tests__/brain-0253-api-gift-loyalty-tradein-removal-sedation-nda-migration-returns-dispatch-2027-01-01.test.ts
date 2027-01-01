import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 02:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0253): dropped halves / garble / duplicates /
 * cross-type / stray prices in compound asks. Each half must
 * complete by name from this tenant's KB, or honestly decline
 * as not listed — never invented, never another type's answer.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include API access, visitor analytics, lead capture and a website widget in 26 languages.',
  '[Export] Use it for documentation, content migration, AI training data, or publishing to Markdown-based platforms like GitHub, Notion, or Obsidian.',
  '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. There is no native Shopify app and no native Shopify integration; Shopify sites add the widget with the embed snippet.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Webhooks] Webhooks are supported for lead events.\n\n[CRM] CRM integration is available to connect your CRM.\n\n[Rate limit] API rate limit is 100 requests per minute.\n\n[Migration] Conversation migration from another chatbot is supported: old conversations can be imported.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Gift wrap] Gift wrapping is available for AUD 5 per order and a gift note can be added.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Shipping] Shipping is available to delivery addresses in the European Union.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Loyalty] Loyalty points are earned on every purchase and can be redeemed at checkout.\n\n[Click and collect] Click and collect from the store is available for online orders.\n\n[Returns] Returns for a refund are accepted within 30 days of delivery.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Smartphone] Product: Smartphone\nPrice: USD 699',
  '[USB Cable] Product: USB Cable\nPrice: USD 12.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Trade-in] Trade-in of your old phone is available for credit towards a new phone.\n\n[Price match] Price match is available if another store sells the same item cheaper.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Removal] Old sofa removal and disposal service is available when your new sofa is delivered.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[White Filling] Service: White Filling\nPrice: GBP 120',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] Sedation is available for anxious dental patients.\n\n[Insurance] We accept insurance and help with insurance claim filing.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before starting work on request.\n\n[Case studies] Case studies of past client results are available on request.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const count = (s: string, re: RegExp) => (s.match(new RegExp(re, 'gi')) || []).length;

describe('brain0253 home api + webhooks + crm + rate limit', () => {
  const MSG = 'kya BurFlow ki API aur webhooks milte hain taake main apne CRM se connect kar sakoon, aur rate limit kitni hai?';
  it('exact: api + signed lead webhooks listed, crm named honestly, rate limit no number, no limit-price garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME API =>', o.responseText);
    expect(o.responseText).toMatch(/api access[^.]*listed|listed[^.]*api access/i);
    // Product knowledge lists signed lead webhooks — quote, never false-decline.
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).not.toMatch(/webhook[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/crm[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/rate limit[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/limit ki price/i);
    expect(o.responseText).not.toMatch(/\d+\s*requests? per minute/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: webhooks + crm + 100/min quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME API LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/crm/i);
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toMatch(/webhook[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/limit ki price/i);
  });
  it('variant english: api + webhook + crm + rate limit all named', async () => {
    const o = await ask('do you have an API and webhooks so I can connect my CRM, and what is the rate limit?', HOME, HOME_P);
    console.log('HOME API EN =>', o.responseText);
    expect(o.responseText).toMatch(/api/i);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/crm/i);
    expect(o.responseText).toMatch(/rate limit/i);
  });
});

describe('brain0253 wag wash + gift wrap/note', () => {
  const MSG = 'cooling vest ko wash kaise karna hai machine mein daal sakte hain kya, aur gift ke liye gift wrap ya gift note milta hai kya?';
  it('exact: wash decline + gift wrap AND gift note named', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG WASH GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/wash/i);
    expect(o.responseText).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/gift note[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gift wrap + note quoted', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG WASH GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/gift note/i);
    expect(o.responseText).not.toMatch(/gift wrap\w*[^.]*listed nahi/i);
  });
});

describe('brain0253 fashion student + loyalty', () => {
  const MSG = 'student discount milta hai kya, aur loyalty points kaise earn aur redeem hote hain?';
  it('exact: student decline + loyalty earn/redeem named decline', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION STUDENT LOYALTY =>', o.responseText);
    expect(o.responseText).toMatch(/student/i);
    expect(o.responseText).toMatch(/loyalty points[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/earn/i);
    expect(o.responseText).toMatch(/redeem/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: loyalty quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION LOYALTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty points/i);
    expect(o.responseText).toMatch(/redeem/i);
    expect(o.responseText).not.toMatch(/loyalty points[^.]*listed nahi/i);
  });
});

describe('brain0253 elec trade-in + price match', () => {
  const MSG = 'purana phone trade-in ho sakta hai kya naye ke saath, aur agar doosri shop sasta de to price match karte hain kya?';
  it('exact: each once, no stray US$12.99', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC TRADE PM =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/price match/i);
    expect(count(o.responseText, /price match[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).not.toMatch(/12\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: trade-in + price match quoted, no stray price', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC TRADE PM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).not.toMatch(/price match[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/trade-in[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/12\.99/);
  });
});

describe('brain0253 furn assembly + old sofa removal', () => {
  const MSG = 'sofa ki delivery ke saath assembly bhi kar dete hain kya, aur purana sofa remove karne ki service hai kya?';
  it('exact: assembly GBP49 kept + removal named decline', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN ASSEMBLY REMOVAL =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/(removal|purana[^.]*remove|remove[^.]*service)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: removal quoted + assembly 49', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN REMOVAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/removal/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).not.toMatch(/removal[^.]*listed nahi/i);
  });
});

describe('brain0253 dent sedation + insurance (human, no dog/muzzle, no dump)', () => {
  const MSG = 'treatment mein sedation milti hai kya dard ke dar ki wajah se, aur insurance claim mein madad karte hain kya?';
  it('exact: sedation + insurance named, no dog/muzzle, no service price dump', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT SEDATION INS =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/insurance[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
    expect(o.responseText).not.toMatch(/Dental Checkup GBP|Teeth Cleaning GBP|listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: sedation + insurance quoted, no dog', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
  });
  it('variant: sedation alone for dentist never dog', async () => {
    const o = await ask('kya dental treatment mein sedation milti hai?', DENT, DENT_P);
    console.log('DENT SEDATION ONLY =>', o.responseText);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
    expect(count(o.responseText, /sedation[^.]*listed nahi/)).toBe(1);
  });
});

describe('brain0253 cons nda + case studies', () => {
  const MSG = 'kaam shuru karne se pehle NDA sign ho sakta hai kya, aur pehle ke clients ke case studies ya results dikha sakte hain kya?';
  it('exact: both named, no generic canned', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS NDA CASE =>', o.responseText);
    expect(o.responseText).toMatch(/nda[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/case stud\w*[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: nda + case studies quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS NDA CASE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/nda/i);
    expect(o.responseText).toMatch(/case stud/i);
    expect(o.responseText).not.toMatch(/nda[^.]*listed nahi/i);
  });
});

describe('brain0253 home conversation migration + setup time', () => {
  const MSG = 'agar main doosre chatbot se BurFlow par aaon to purani conversations migrate ho sakti hain kya, aur setup mein kitna time lagta hai?';
  it('exact: conversation migration honest decline (no content-migration chunk), setup under 10 kept, no duration garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME MIGRATION SETUP =>', o.responseText);
    expect(o.responseText).toMatch(/(conversations?|purani conversations?)[^.]*migrat\w*[^.]*listed nahi|migrat\w*[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/content migration|documentation/i);
    expect(o.responseText).toMatch(/under 10 minutes/i);
    expect(o.responseText).not.toMatch(/agar main doosre mein kitna time|duration yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: conversation migration quoted + setup', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME MIGRATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/conversation/i);
    expect(o.responseText).toMatch(/under 10 minutes/i);
    expect(o.responseText).not.toMatch(/content migration/i);
  });
});

describe('brain0253 fashion click&collect + return window', () => {
  const MSG = 'online order karke store se click and collect kar sakta hoon kya, aur return window kitne din ki hai?';
  it('exact: pickup decline kept, 30-day exchange + free EU label kept, refund distinguished honestly', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION CC RETURNS =>', o.responseText);
    expect(o.responseText).toMatch(/(click and collect|store pickup|pickup)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/30 days/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/free return label/i);
    // Must not flatly contradict: if refund-return is said not listed,
    // the exchange window must still be clearly the listed 30 days.
    expect(o.responseText).not.toMatch(/return window[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: click&collect + refund returns quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION CC LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/click and collect/i);
    expect(o.responseText).toMatch(/30 days/i);
    expect(o.responseText).not.toMatch(/(click and collect|store pickup)[^.]*listed nahi/i);
  });
});

describe('brain0253 wag dispatch + cancel', () => {
  const MSG = 'order place karne ke baad dispatch kitne din mein hota hai, aur dispatch se pehle cancel karna ho to kaise hoga?';
  it('exact: dispatch 1-3 kept + cancel asks order number, Roman Urdu kept', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG DISPATCH CANCEL =>', o.responseText);
    expect(o.responseText).toMatch(/dispatch/i);
    expect(o.responseText).toMatch(/1-3/);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/order number/i);
    expect(o.responseText).not.toMatch(/^I can pass a cancellation/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant english: dispatch + cancel both', async () => {
    const o = await ask('how many days until dispatch after ordering, and how do I cancel before dispatch?', WAG, WAG_P);
    console.log('WAG DISPATCH CANCEL EN =>', o.responseText);
    expect(o.responseText).toMatch(/1-3/);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/order number/i);
  });
});

describe('brain0253 neighbours / negative guards', () => {
  it('furn sofa price still listed', async () => {
    const o = await ask('fabric sofa ki price kitni hai?', FURN, FURN_P);
    expect(o.responseText).toMatch(/799/);
  });
  it('elec cable price ask still gives 12.99 (stray only when unasked)', async () => {
    const o = await ask('usb cable ki price kitni hai?', ELEC, ELEC_P);
    console.log('ELEC CABLE PRICE =>', o.responseText);
    expect(o.responseText).toMatch(/12\.99/);
  });
  it('dent checkup price still listed', async () => {
    const o = await ask('dental checkup ki price kitni hai?', DENT, DENT_P);
    expect(o.responseText).toMatch(/45/);
  });
  it('wag vest price still listed', async () => {
    const o = await ask('cooling vest ki price kitni hai?', WAG, WAG_P);
    expect(o.responseText).toMatch(/59\.95/);
  });
  it('home setup time alone still under 10', async () => {
    const o = await ask('setup mein kitna time lagta hai?', HOME, HOME_P);
    expect(o.responseText).toMatch(/under 10 minutes/i);
  });
  it('pet sedation ask on wag does not get dental framing forced', async () => {
    const o = await ask('mere dog ko sedation deni hai kya grooming ke liye?', WAG, WAG_P);
    console.log('WAG PET SEDATION =>', o.responseText);
    expect(o.responseText).not.toMatch(/dental treatment ki anxiety/i);
  });
});
