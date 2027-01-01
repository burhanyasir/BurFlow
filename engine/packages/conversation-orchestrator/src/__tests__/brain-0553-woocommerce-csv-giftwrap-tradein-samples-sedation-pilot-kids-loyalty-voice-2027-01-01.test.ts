import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 05:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0553): dropped halves / misbinds / dumps / garble in
 * compound asks. Basket item is compound0553, not here. Each half
 * must complete by name from this tenant's KB, or honestly decline
 * as not listed — never invented, never another facet's answer.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Languages] The widget supports 26 languages including English, German, French, Spanish, Italian, Dutch, Arabic and Urdu, and the agent replies in the customer language. Roman Urdu and Hindi are also understood.',
  '[Setup] Paste the embed snippet/script on your site to install the widget.',
  '[Data export] Workspace owners can export their leads and conversations from dashboard settings.',
  '[Converter tool] Convert pasted HTML, plain text, or CSV — or an uploaded file — into clean, structured Markdown with a live preview.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Voice] Visitors can send a voice message and the agent understands voice messages.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Shipping] Free shipping is available on all orders.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Gift wrap] Gift wrapping is available for EUR 5 per order.\n\n[Gift receipt] A gift receipt without prices is included on request.\n\n[Loyalty] Loyalty points are earned on every purchase: 1 point per EUR 1.\n\n[Student] Students get a 10% student discount with a valid student card.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 79',
  '[Smartphone] Product: Smartphone\nPrice: USD 499',
  '[USB Cable] Product: USB Cable\nPrice: USD 12.99',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Trade-in] Trade-in credit is available for your old phone towards a new one.\n\n[Installments] Installments are available at checkout over 12 months.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Samples] Free fabric samples are posted before you order.\n\n[Custom size] The sofa can be made in a custom size on request.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] IV sedation is available for anxious patients.\n\n[Weekend] Weekend appointments are available on Saturday mornings.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Pilot] A small pilot project is available before a full engagement.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Kids menu] A kids menu is available for children under 12.\n\n[Accessibility] The restaurant is wheelchair accessible with step-free entry.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, 'gi')) || []).length;

describe('brain0553 home WooCommerce + CSV export', () => {
  const MSG = 'BurFlow ko Shopify ke ilawa WooCommerce se bhi connect kar sakte hain kya, aur chat data CSV mein export ho sakta hai kya?';
  it('exact: WooCommerce decline-by-name + embed snippet, export binds leads/conversations, no converter misbind', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME WOO CSV =>', o.responseText);
    expect(o.responseText).toMatch(/WooCommerce[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).toMatch(/export[^.]*(leads|conversations)/i);
    expect(o.responseText).not.toMatch(/Convert pasted|structured Markdown|live preview/i);
    expect(o.responseText).not.toMatch(/burflow shopify ilawa/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant english: WooCommerce + export both named, no converter', async () => {
    const o = await ask('can I connect it to WooCommerce instead of Shopify, and can I export my chat data as CSV?', HOME, HOME_P);
    console.log('HOME WOO CSV EN =>', o.responseText);
    expect(o.responseText).toMatch(/WooCommerce/i);
    expect(o.responseText).toMatch(/export[^.]*(leads|conversations|data)/i);
    expect(o.responseText).not.toMatch(/Convert pasted|structured Markdown/i);
  });
});

describe('brain0553 fashion gift wrap + gift receipt', () => {
  const MSG = 'order par gift wrap karwa sakta hoon kya, aur gift receipt bhi milti hai kya jisme price na dikhe?';
  it('exact: both halves named, no tax-invoice misbind, no order-number ask', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/gift receipt[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/tax invoice|GST invoice/i);
    expect(o.responseText).not.toMatch(/order number bhej/i);
    expect(o.responseText).not.toMatch(/Gift receipt bhi milti jisme dikhe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gift wrap EUR5 + gift receipt without prices quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap\w*[^.]*5|5[^.]*gift wrap/i);
    expect(o.responseText).toMatch(/gift receipt[^.]*without prices/i);
    expect(o.responseText).not.toMatch(/(gift wrap\w*|gift receipt)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/tax invoice/i);
  });
  it('variant english: gift wrapping + gift receipt both named', async () => {
    const o = await ask('can I get gift wrapping on my order, and do you include a gift receipt without prices?', FASHION, FASHION_P);
    console.log('FASHION GIFT EN =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/gift receipt/i);
    expect(o.responseText).not.toMatch(/tax invoice|order number/i);
  });
});

describe('brain0553 elec trade-in + installments', () => {
  const MSG = 'purana phone trade-in mein de kar naya le sakta hoon kya, aur installments par payment ho sakti hai kya?';
  it('exact: each half once, no duplicate trade-in, no stray US$12.99 dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(installments|qist)[^.]*listed nahi/i);
    expect(count(o.responseText, /trade-in[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).not.toMatch(/12\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: trade-in credit + installments quoted once', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC TRADEIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in credit/i);
    expect(o.responseText).toMatch(/installments[^.]*12 months/i);
    expect(o.responseText).not.toMatch(/(trade-in|installments)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/12\.99/);
  });
});

describe('brain0553 furn fabric samples + custom size', () => {
  const MSG = 'sofa order se pehle fabric ke samples mil sakte hain kya, aur sofa custom size mein ban sakta hai kya?';
  it('exact: samples + custom size each named, no material/skin misbind, no £799 dump', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN SAMPLES =>', o.responseText);
    expect(o.responseText).toMatch(/(fabric samples?|samples?)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/custom size[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/skin safety|material aur skin/i);
    expect(o.responseText).not.toMatch(/799/);
    expect(o.responseText).not.toMatch(/sofa pehle fabric ka size/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: free fabric samples + custom size quoted, no price dump', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN SAMPLES LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/fabric samples/i);
    expect(o.responseText).toMatch(/custom size/i);
    expect(o.responseText).not.toMatch(/(samples?|custom size)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/799/);
  });
  it('variant english: fabric samples + custom size both named', async () => {
    const o = await ask('can I get fabric samples before ordering the sofa, and can the sofa be made in a custom size?', FURN, FURN_P);
    console.log('FURN SAMPLES EN =>', o.responseText);
    expect(o.responseText).toMatch(/samples?[^.]*(listed nahi|not listed)/i);
    expect(o.responseText).toMatch(/custom size[^.]*(listed nahi|not listed)/i);
    expect(o.responseText).not.toMatch(/799|skin safety/i);
  });
});

describe('brain0553 dent sedation + weekend', () => {
  const MSG = 'dental treatment mein dar lagta hai, sedation ka option hai kya, aur weekend par appointment milti hai kya?';
  it('exact: sedation named without animal terms, weekend answered not booking-captured', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/sedation[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/aggressive dog|muzzle/i);
    expect(o.responseText).toMatch(/weekend[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/appointment request note|naam aur phone|name and phone/i);
    expect(o.responseText).not.toMatch(/emergency/i);
    expect(o.responseText).not.toMatch(/options ki tafseel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: sedation + weekend Saturday quoted, no booking capture', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/weekend[^.]*Saturday|Saturday[^.]*weekend/i);
    expect(o.responseText).not.toMatch(/(sedation|weekend)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/appointment request note|naam aur phone/i);
    expect(o.responseText).not.toMatch(/muzzle|aggressive dog/i);
  });
  it('variant english: sedation + weekend both named, no capture', async () => {
    const o = await ask('I am nervous about dental treatment, is sedation available, and do you offer weekend appointments?', DENT, DENT_P);
    console.log('DENT SEDATION EN =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/weekend/i);
    expect(o.responseText).not.toMatch(/muzzle|aggressive dog|appointment request note/i);
    expect(o.responseText).not.toMatch(/weekend appointments is not in/i);
  });
});

describe('brain0553 cons pricing model + pilot', () => {
  const MSG = 'aap ki pricing fixed price hoti hai ya hourly charge karte hain, aur pehle chhota pilot project se start kar sakte hain kya?';
  it('exact: fixed/hourly named and pilot named', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS PILOT =>', o.responseText);
    expect(o.responseText).toMatch(/fixed|Strategy Consultation/i);
    expect(o.responseText).toMatch(/(hourly|per hour)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/pilot[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: pilot quoted, no false pilot decline', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS PILOT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/pilot project/i);
    expect(o.responseText).not.toMatch(/pilot[^.]*listed nahi/i);
  });
  it('variant english: fixed vs hourly + pilot both named', async () => {
    const o = await ask('is your pricing fixed price or hourly, and can we start with a small pilot project?', CONS, CONS_P);
    console.log('CONS PILOT EN =>', o.responseText);
    expect(o.responseText).toMatch(/pilot/i);
    expect(o.responseText).toMatch(/hourly|per hour/i);
  });
});

describe('brain0553 rest kids menu + wheelchair', () => {
  const MSG = 'bachon ke liye kids menu hai kya, aur restaurant wheelchair accessible hai kya?';
  it('exact: both named', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST KIDS =>', o.responseText);
    expect(o.responseText).toMatch(/kids menu[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/wheelchair[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: kids menu + wheelchair accessible quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST KIDS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/kids menu/i);
    expect(o.responseText).toMatch(/wheelchair accessible/i);
    expect(o.responseText).not.toMatch(/(kids menu|wheelchair)[^.]*listed nahi/i);
  });
});

describe('brain0553 fashion loyalty + student', () => {
  const MSG = 'loyalty points ka program hai kya, aur students ko koi discount milta hai kya?';
  it('exact: both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION LOYALTY =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/student[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: loyalty points + student discount quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION LOYALTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty points/i);
    expect(o.responseText).toMatch(/student discount/i);
    expect(o.responseText).not.toMatch(/(loyalty|student)[^.]*listed nahi/i);
  });
  it('variant english: loyalty program + student discount both named', async () => {
    const o = await ask('do you have a loyalty points program, and is there a student discount?', FASHION, FASHION_P);
    console.log('FASHION LOYALTY EN =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty/i);
    expect(o.responseText).toMatch(/student/i);
  });
});

describe('brain0553 home Urdu + voice message', () => {
  const MSG = 'widget Urdu mein jawab de sakta hai kya, aur visitor voice message bheje to wo bhi samajh leta hai kya?';
  it('exact: Urdu kept, voice named honestly, no generic garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME URDU VOICE =>', o.responseText);
    expect(o.responseText).toMatch(/Urdu/i);
    expect(o.responseText).toMatch(/voice (message|messages|note)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/sawal handle karega/i);
    expect(o.responseText).not.toMatch(/RTL/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: voice quoted, no false voice decline, Urdu kept', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME URDU VOICE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/Urdu/i);
    expect(o.responseText).toMatch(/voice message/i);
    expect(o.responseText).not.toMatch(/voice[^.]*listed nahi/i);
  });
  it('variant english: Urdu + voice notes both named', async () => {
    const o = await ask('can the widget reply in Urdu, and does it understand visitor voice notes?', HOME, HOME_P);
    console.log('HOME URDU VOICE EN =>', o.responseText);
    expect(o.responseText).toMatch(/Urdu/i);
    expect(o.responseText).toMatch(/voice/i);
  });
});

describe('brain0553 live reply shapes repaired at final verifier', () => {
  const repair = (msg: string, reply: string, kb: string) =>
    completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;
  it('home converter misbind stripped, export + WooCommerce kept', () => {
    const out = repair(
      'BurFlow ko Shopify ke ilawa WooCommerce se bhi connect kar sakte hain kya, aur chat data CSV mein export ho sakta hai kya?',
      'Data export (CSV) ke baray mein ye listed hai: Convert pasted HTML, plain text, or CSV — or an uploaded file — into clean, structured Markdown with a live preview. burflow shopify ilawa woocommerce yahan listed nahi hai, is liye main is ka wada nahi kar sakta. WooCommerce ke liye native app/plugin ya alag variant yahan listed nahi hai, is liye main is ka wada nahi karunga. Listed tareeqa embed snippet/script hai — team se confirm kar dein ke aap ki site par yehi chalega. Apna data export karna — yahan ye listed hai: Workspace owners can export their leads and conversations from dashboard settings.',
      HOME);
    console.log('LIVE HOME =>', out);
    expect(out).not.toMatch(/Convert pasted|structured Markdown|burflow shopify ilawa/i);
    expect(out).toMatch(/WooCommerce/i);
    expect(out).toMatch(/embed snippet/i);
    expect(out).toMatch(/export[^.]*(leads|conversations)/i);
  });
  it('fashion gift wrap completed, tax invoice + order number stripped', () => {
    const out = repair(
      'order par gift wrap karwa sakta hoon kya, aur gift receipt bhi milti hai kya jisme price na dikhe?',
      'Gift receipt bhi milti jisme dikhe ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Order ke baad tax invoice (GST invoice/receipt) milta hai ya nahi, ye yahan listed nahi hai, is liye main invoice ka wada nahi kar sakta. Apna order number bhej dein, team confirm kar degi ke invoice bheja ja sakta hai ya nahi.',
      FASHION);
    console.log('LIVE FASHION GIFT =>', out);
    expect(out).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(out).toMatch(/gift receipt[^.]*listed nahi/i);
    expect(out).not.toMatch(/tax invoice|order number bhej|jisme dikhe ki price/i);
  });
  it('elec duplicate trade-in + stray price stripped, each half once', () => {
    const out = repair(
      'purana phone trade-in mein de kar naya le sakta hoon kya, aur installments par payment ho sakti hai kya?',
      'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Checkout par jo payment options listed hon wahi available honge. Purana item trade-in karke naye ke saath exchange karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Purani cheez ka trade-in credit/discount yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Team se confirm kar dein — main team se connect kar dunga.',
      ELEC);
    console.log('LIVE ELEC =>', out);
    expect(count(out, /trade-in[^.]*listed nahi/)).toBe(1);
    expect(out).toMatch(/installments[^.]*listed nahi/i);
    expect(out).not.toMatch(/12\.99/);
  });
  it('furn material/skin misbind + price dump stripped, both halves named', () => {
    const out = repair(
      'sofa order se pehle fabric ke samples mil sakte hain kya, aur sofa custom size mein ban sakta hai kya?',
      'Fabric Sofa ka material aur skin safety yahan listed nahi hai, is liye main andaza nahi lagaunga. Listed price £799.00 hai. Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun? sofa pehle fabric ka size yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      FURN);
    console.log('LIVE FURN =>', out);
    expect(out).toMatch(/samples?[^.]*listed nahi/i);
    expect(out).toMatch(/custom size[^.]*listed nahi/i);
    expect(out).not.toMatch(/skin safety|799|sofa pehle fabric ka size/i);
  });
  it('dent animal garble + booking capture stripped, weekend answered', () => {
    const out = repair(
      'dental treatment mein dar lagta hai, sedation ka option hai kya, aur weekend par appointment milti hai kya?',
      'Ji, aap ki appointment request note kar li hai (weekend) — ye abhi confirmed nahi hai, team confirm karegi. Apna naam aur phone number ya email bhej dein taake team confirmation bhej sake. Anxious / aggressive dog, muzzle aur sedation yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT =>', out);
    expect(out).toMatch(/sedation[^.]*listed nahi/i);
    expect(out).toMatch(/weekend[^.]*listed nahi/i);
    expect(out).not.toMatch(/aggressive dog|muzzle|appointment request note|naam aur phone|emergency/i);
  });
  it('cons pilot completed beside fixed/hourly', () => {
    const out = repair(
      'aap ki pricing fixed price hoti hai ya hourly charge karte hain, aur pehle chhota pilot project se start kar sakte hain kya?',
      'Pricing fixed listed hai: Strategy Consultation USD 150, Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. per hour rate yahan listed nahi hai.',
      CONS);
    console.log('LIVE CONS =>', out);
    expect(out).toMatch(/pilot[^.]*listed nahi/i);
    expect(out).toMatch(/fixed/i);
  });
  it('rest kids menu completed beside wheelchair decline', () => {
    const out = repair(
      'bachon ke liye kids menu hai kya, aur restaurant wheelchair accessible hai kya?',
      'Wheelchair accessibility yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?',
      REST);
    console.log('LIVE REST =>', out);
    expect(out).toMatch(/kids menu[^.]*listed nahi/i);
    expect(out).toMatch(/wheelchair[^.]*listed nahi/i);
  });
  it('fashion loyalty completed beside student decline', () => {
    const out = repair(
      'loyalty points ka program hai kya, aur students ko koi discount milta hai kya?',
      'Student ya startup discount yahan listed nahi hai, is liye main saste rate ka wada nahi kar sakta. Team se confirm kar dein — main team se connect kar dunga.',
      FASHION);
    console.log('LIVE FASHION LOYALTY =>', out);
    expect(out).toMatch(/loyalty[^.]*listed nahi/i);
    expect(out).toMatch(/student[^.]*listed nahi/i);
  });
  it('home voice named, generic garble stripped, Urdu kept', () => {
    const out = repair(
      'widget Urdu mein jawab de sakta hai kya, aur visitor voice message bheje to wo bhi samajh leta hai kya?',
      'Ji haan — Urdu supported hai, agent usi language mein customers ko jawab de sakta hai. Widget 26 languages support karta hai, jin mein English, German, French, Spanish, Italian, Dutch, Arabic aur Urdu shamil hain. Ji haan — sawal handle karega, lekin har business apni listed knowledge se jawab deta hai: owner ne ye tafseel listed ki ho to wohi quote hoga, aur listed na ho to agent koi tafseel invent nahi karega — honest bata kar team se connect kar dega.',
      HOME);
    console.log('LIVE HOME VOICE =>', out);
    expect(out).toMatch(/Urdu/i);
    expect(out).toMatch(/voice (message|messages|note)[^.]*listed nahi/i);
    expect(out).not.toMatch(/sawal handle karega/i);
  });
});
