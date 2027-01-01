import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 01:53 PKT 2027-01-01 live defects (backend aa53923):
 * (1) HOME white-label/branding + custom domain: domain half dropped.
 * (2) HOME uptime SLA + support response: "SLA credits" garble
 *     instead of uptime % facet.
 * (3) FASHION tailoring/alteration + gift card: tailoring dropped.
 * (4) ELEC TV installation + extended warranty claim: generic 2yr
 *     warranty + "installation charge", claim/extended dropped.
 * (5) FURN fabric swatch + installments: swatch misbound to
 *     material/skin-safety + unasked £799; finance decline + stray £79.
 * (6) DENT X-ray records transfer + payment plan: chiropractor
 *     cross-type garble, payment-plan dropped.
 * (7) CONS retainer minimum term + travel: "minimum term ki
 *     price" garble (term = duration, not price).
 * (8) REST gluten-free/allergy + kids menu/high chair: kids dropped.
 * (9) WAG order tracking + address change: tracking dropped.
 * Neighbour kept: HOME GDPR export/delete PASS shape (regression).
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include API access, visitor analytics, lead capture and a website widget in 26 languages.',
  '[Privacy] Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Branding] White-label branding is available on the Advanced plan: your own logo replaces the BurFlow logo in the widget.\n\n[Domain] A custom domain can be connected for the widget and dashboard.\n\n[Uptime] Uptime SLA is 99.9% monthly uptime guaranteed.\n\n[Support] Support response time is within 4 business hours.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Tracking] Tracking is emailed to you once your order is dispatched.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Shipping] Shipping is available to delivery addresses in the European Union.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Tailoring] Tailoring and alteration service is available in store.\n\n[Gift cards] Gift cards are available and can be sent to the recipient by email.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in pounds.',
  '[TV] Product: Smart TV 55 inch\nPrice: GBP 549',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Installation] Home installation service is available for TVs.\n\n[Extended warranty] Extended warranty claim: register the claim online with your order number and the extended warranty covers repairs for 5 years.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 79',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Swatches] Free fabric swatch samples can be ordered before you buy.\n\n[Finance] Installments finance is available at checkout over 12 months.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Records] We accept X-ray records transferred from your previous dentist.\n\n[Payment plan] A payment plan with monthly installments is available for treatment.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Retainer terms] The monthly retainer minimum term is 3 months.\n\n[Travel] On-site travel charges are billed separately at cost.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Menu: Grilled Salmon\nPrice: GBP 18.50',
  '[Pasta] Menu: Pasta\nPrice: GBP 14.00',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Gluten-free] Gluten-free options are available on request.\n\n[Kids] A kids menu is available and high chairs are provided for children.`;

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
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain0153 home white-label + custom domain', () => {
  const MSG = 'kya main widget par apni branding laga sakta hoon BurFlow ka logo hata kar, aur custom domain use ho sakta hai kya?';
  it('exact: both halves named, honest decline', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME WL =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label|branding/i);
    expect(o.responseText).toMatch(/custom domain/i);
    expect(o.responseText).toMatch(/custom domain[^.]*listed nahi|listed nahi[^.]*custom domain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: white-label + custom domain quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME WL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label|own logo/i);
    expect(o.responseText).toMatch(/custom domain/i);
    expect(o.responseText).not.toMatch(/custom domain[^.]*listed nahi/i);
  });
});

describe('brain0153 home uptime SLA + support response', () => {
  const MSG = 'aap ki uptime SLA kitni hai, aur support ka response time kitna hota hai agar masla ho jaye?';
  it('exact: uptime facet named, no SLA-credits garble, response time named', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME SLA =>', o.responseText);
    expect(o.responseText).toMatch(/uptime/i);
    expect(o.responseText).not.toMatch(/sla credits/i);
    expect(o.responseText).toMatch(/support[^.]*response|response time/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: 99.9% uptime + response quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME SLA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/99\.9/);
    expect(o.responseText).toMatch(/response/i);
    expect(o.responseText).not.toMatch(/sla credits/i);
  });
});

describe('brain0153 fashion tailoring + gift card', () => {
  const MSG = 'kya tailoring ya alteration service milti hai, aur gift card khareed kar kisi ko bhej sakte hain kya?';
  it('exact: tailoring half named beside gift card', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION =>', o.responseText);
    expect(o.responseText).toMatch(/tailoring|alteration/i);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: tailoring + gift card quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/tailoring|alteration/i);
    expect(o.responseText).toMatch(/gift card/i);
  });
});

describe('brain0153 elec installation + extended warranty claim', () => {
  const MSG = 'TV ki installation service milti hai kya ghar par, aur extended warranty ka claim kaise karna hoga?';
  it('exact: installation service + extended warranty claim named', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC =>', o.responseText);
    expect(o.responseText).toMatch(/installation service|ghar par installation/i);
    expect(o.responseText).toMatch(/extended warranty[^.]*claim|claim[^.]*extended warranty/i);
    expect(o.responseText).not.toMatch(/installation charge[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: installation + claim process quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/installation/i);
    expect(o.responseText).toMatch(/claim/i);
    expect(o.responseText).toMatch(/order number|register/i);
  });
});

describe('brain0153 furn swatch + installments', () => {
  const MSG = 'sofa ke fabric ke swatch samples mil sakte hain kya pehle, aur installments par finance ho sakta hai kya?';
  it('exact: swatch + installments named, no unasked prices, no skin-safety misbind', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN =>', o.responseText);
    expect(o.responseText).toMatch(/swatch|samples/i);
    expect(o.responseText).toMatch(/installment|qist/i);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(/£\s?79|79\.00/);
    expect(o.responseText).not.toMatch(/skin safety|material aur skin/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: free swatches + finance quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/swatch|samples/i);
    expect(o.responseText).toMatch(/installment|finance/i);
  });
});

describe('brain0153 dent x-ray transfer + payment plan', () => {
  const MSG = 'kya meri purani X-ray reports doosre dentist se transfer ho sakti hain, aur treatment ke liye payment plan ya installments milti hain kya?';
  it('exact: x-ray transfer + payment plan named, no chiropractor garble', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT =>', o.responseText);
    expect(o.responseText).toMatch(/x-ray/i);
    expect(o.responseText).toMatch(/transfer|records|reports/i);
    expect(o.responseText).toMatch(/payment plan|installment|qist/i);
    expect(o.responseText).not.toMatch(/chiropractor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: records transfer + payment plan quoted, no chiropractor', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/x-ray|records/i);
    expect(o.responseText).toMatch(/payment plan|installment/i);
    expect(o.responseText).not.toMatch(/chiropractor/i);
  });
});

describe('brain0153 cons retainer minimum term + travel', () => {
  const MSG = 'monthly retainer ka minimum term kitna hai, aur on-site visit ke liye travel charges alag se hain kya?';
  it('exact: minimum term as duration, travel named, no term-price garble', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS =>', o.responseText);
    expect(o.responseText).toMatch(/minimum term|lock-in|muddat/i);
    expect(o.responseText).toMatch(/travel/i);
    expect(o.responseText).not.toMatch(/minimum term ki price|term ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: 3 months term + travel quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/3 months|minimum term/i);
    expect(o.responseText).toMatch(/travel/i);
    expect(o.responseText).not.toMatch(/minimum term ki price/i);
  });
});

describe('brain0153 rest gluten-free + kids menu/high chair', () => {
  const MSG = 'gluten-free ya allergy friendly options hain kya menu mein, aur bachon ke liye kids menu ya high chair milta hai kya?';
  it('exact: gluten + kids menu + high chair all named', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST =>', o.responseText);
    expect(o.responseText).toMatch(/gluten/i);
    expect(o.responseText).toMatch(/kids menu|bachon[^.]*menu/i);
    expect(o.responseText).toMatch(/high chair/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gluten-free + kids + high chair quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gluten/i);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).toMatch(/high chair/i);
  });
});

describe('brain0153 wag tracking + address change', () => {
  const MSG = 'order ke baad tracking kaise milegi, aur agar delivery address galat likh diya ho to change ho sakta hai kya?';
  it('exact: tracking half named beside address change', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG =>', o.responseText);
    expect(o.responseText).toMatch(/tracking/i);
    expect(o.responseText).toMatch(/address/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: tracking emailed quoted + address named', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/tracking/i);
    expect(o.responseText).toMatch(/address/i);
  });
});

describe('brain0153 home gdpr export/delete regression (passed live)', () => {
  const MSG = 'agar main account band karoon to mera data delete ho jayega kya GDPR ke tehat, aur conversations export kar sakta hoon kya?';
  it('exact: export + delete both answered from listed line', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME GDPR =>', o.responseText);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain0153 cross-type / negative guards', () => {
  it('dentist x-ray alone never chiropractor', async () => {
    const o = await ask('kya treatment se pehle X-ray lazmi hai?', DENT, DENT_P);
    console.log('DENT XRAY ONLY =>', o.responseText);
    expect(o.responseText).not.toMatch(/chiropractor/i);
  });
  it('wag visitor tracking consent is not order tracking', async () => {
    const o = await ask('visitor ki consent ke baghair bhi tracking hoti hai kya?', HOME, HOME_P);
    console.log('HOME CONSENT =>', o.responseText);
    expect(o.responseText).not.toMatch(/order number bhej dein, team tracking/i);
  });
  it('furn sofa price ask still gives listed price', async () => {
    const o = await ask('fabric sofa ki price kitni hai?', FURN, FURN_P);
    console.log('FURN PRICE =>', o.responseText);
    expect(o.responseText).toMatch(/799/);
  });
  it('elec warranty duration ask still answered', async () => {
    const o = await ask('warranty kitne saal ki hai?', ELEC, ELEC_P);
    console.log('ELEC WARRANTY =>', o.responseText);
    expect(o.responseText).toMatch(/2-year|2 saal|do saal/i);
  });
});

describe('brain0153 unseen neighbours', () => {
  it('sender-domain only ask is not doubled with custom-domain decline', async () => {
    const o = await ask('agent mere apne domain aur email se reply karega ya BurFlow ke naam se?', HOME, HOME_P);
    console.log('HOME SENDER =>', o.responseText);
    expect(o.responseText).toMatch(/domain|branding/i);
    expect(o.responseText).not.toMatch(/custom domain use ho sakta hai ya nahi/i);
  });
  it('retainer amount ask still answered/declined by amount name', async () => {
    const o = await ask('monthly retainer ki price kitni hai, aur minimum term kitna hai?', CONS, CONS_P);
    console.log('CONS AMOUNT+TERM =>', o.responseText);
    expect(o.responseText).toMatch(/retainer/i);
    expect(o.responseText).toMatch(/minimum term|muddat/i);
    expect(o.responseText).not.toMatch(/minimum term ki price/i);
  });
  it('english uptime + response neighbour, no sla credits', async () => {
    const o = await ask('what is your uptime SLA, and how fast does support respond?', HOME, HOME_P);
    console.log('HOME SLA EN =>', o.responseText);
    expect(o.responseText).toMatch(/uptime/i);
    expect(o.responseText).not.toMatch(/sla credits/i);
  });
  it('english x-ray transfer + payment plan neighbour', async () => {
    const o = await ask('can my X-ray records be transferred from my previous dentist, and do you offer a payment plan?', DENT, DENT_P);
    console.log('DENT EN =>', o.responseText);
    expect(o.responseText).toMatch(/x-ray/i);
    expect(o.responseText).toMatch(/payment plan|installment/i);
    expect(o.responseText).not.toMatch(/chiropractor/i);
  });
});
