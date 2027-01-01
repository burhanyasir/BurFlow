import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 08:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0853): dropped halves / duplicate declines /
 * price+shipping dumps / cross-vertical leak / quiz hijack in
 * compound asks. Basket (2 vest + 2 mat) is compound0853, not
 * here. Each half must complete by name from this tenant's KB,
 * or honestly decline as not listed — never invented, never
 * another facet's/vertical's answer, never a stray price.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Data] We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Self-host] Self-hosting on your own server (on-premise deployment) is available on the Advanced plan.\n\n[Data residency] Data residency: customer data can be kept in the EU region.\n\n[Compliance] SOC 2 Type II certification is held, and ISO 27001 certification is held.\n\n[SLA] Uptime SLA guarantee is 99.9% uptime.`;
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: A$64.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Gift wrap] Gift wrapping is available at checkout.\n\n[Wholesale] Wholesale/bulk discount for animal shelters is available on orders of 20 or more.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 19.95',
  '[Shipping] Shipping charge EUR 4.95, free on orders over EUR 75.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Price match] Price match is available: we match a lower price from another store.\n\n[Alterations] Alterations/tailoring service is available in store.\n\n[Virtual try-on] Virtual try-on is available online to check your size.\n\n[Repairs] Clothing repair service is available in store.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$89.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: US$149.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: US$49.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: US$79.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: US$12.99',
  '[Shipping] Shipping charge USD 6.99, free on orders over USD 100.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Price match] Price-match guarantee is available if another store sells it cheaper.\n\n[Open-box] Open-box and refurbished items are available at a discount.\n\n[Corporate pricing] Corporate/bulk pricing is available for office orders.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 499',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Shipping] Shipping charge GBP 29.',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[White-glove delivery] White-glove delivery service is available: we place the sofa in your room.\n\n[Old sofa removal] Old sofa removal service is available when your new sofa is delivered.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: £299.00',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Emergency] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] Sedation/anesthesia option is available for anxious patients.\n\n[Insurance] Insurance direct billing is available: we bill your insurer directly.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before the first call on request.\n\n[References] Client references and case studies from previous clients are available on request.`;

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
const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, 'gi')) || []).length;
const repair = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;

describe('brain0853 home self-host + data residency', () => {
  const MSG = 'BurFlow ko apne server par self-host/on-premise chala sakte hain kya, aur data EU region mein hi rakha ja sakta hai kya data residency ke liye?';
  it('exact: self-host + residency both named', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME SELFHOST =>', o.responseText);
    expect(o.responseText).toMatch(/(self[- ]?host|on[- ]?premise)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/data residency|residency/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: self-host + EU residency quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME SELFHOST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/self[- ]?host/i);
    expect(o.responseText).toMatch(/EU region|data residency/i);
    expect(o.responseText).not.toMatch(/(self[- ]?host|residency)[^.]*listed nahi/i);
  });
  it('variant reversed english: residency + self-host both named', async () => {
    const o = await ask('can data be kept in the EU region for data residency, and can BurFlow be self-hosted on-premise on our own server?', HOME, HOME_P);
    console.log('HOME SELFHOST EN =>', o.responseText);
    expect(o.responseText).toMatch(/residency/i);
    expect(o.responseText).toMatch(/self[- ]?host|on[- ]?premise/i);
  });
});

describe('brain0853 fashion price-match + alteration', () => {
  const MSG = 'agar yehi shirt kahin aur sasti mile to price match karte hain kya, aur alteration/tailoring free hoti hai kya?';
  it('exact: price-match once + alteration named, no shirt/shipping/stray dump', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION PRICEMATCH =>', o.responseText);
    expect(count(o.responseText, /price[- ]?match[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).toMatch(/(alteration|tailoring)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/39\.95|19\.95|Shipping charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: price-match + alteration quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION PRICEMATCH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/alteration|tailoring/i);
    expect(o.responseText).not.toMatch(/price match[^.]*listed nahi/i);
  });
  it('variant reversed english: alteration + price match both named once', async () => {
    const o = await ask('is alteration or tailoring free, and do you price match if the same shirt is cheaper elsewhere?', FASHION, FASHION_P);
    console.log('FASHION PRICEMATCH EN =>', o.responseText);
    expect(o.responseText).toMatch(/alteration|tailoring/i);
    expect(count(o.responseText, /price[- ]?match[^.]*(listed nahi|not listed)/)).toBe(1);
    expect(o.responseText).not.toMatch(/39\.95|19\.95/);
  });
});

describe('brain0853 elec warranty + price-match', () => {
  const MSG = 'extended warranty kitne saal tak ki mil sakti hai, aur price-match guarantee hai kya agar doosri dukaan sasta de?';
  it('exact: 2-year warranty kept, price-match once, no stray US$12.99', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC WARRANTY =>', o.responseText);
    expect(o.responseText).toMatch(/2-year warranty/i);
    expect(count(o.responseText, /price[- ]?match[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).not.toMatch(/12\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: warranty + price-match guarantee quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC WARRANTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/2-year warranty/i);
    expect(o.responseText).toMatch(/price[- ]?match/i);
    expect(o.responseText).not.toMatch(/price[- ]?match[^.]*listed nahi/i);
  });
  it('variant reversed english: price-match + extended warranty both named', async () => {
    const o = await ask('is there a price-match guarantee if another shop is cheaper, and how many years of extended warranty can I get?', ELEC, ELEC_P);
    console.log('ELEC WARRANTY EN =>', o.responseText);
    expect(count(o.responseText, /price[- ]?match[^.]*(listed nahi|not listed)/)).toBe(1);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(/12\.99/);
  });
});

describe('brain0853 furn white-glove + old sofa removal', () => {
  const MSG = 'delivery mein white-glove service hai kya matlab sofa kamre tak rakh kar dein, aur purana sofa uthwa bhi dete hain kya?';
  it('exact: white-glove + removal both named, no colour misbind, no sofa/shipping dump', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN WHITEGLOVE =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?glove[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(removal|purana sofa uthane)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/colour|color|799|Shipping charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: white-glove + removal quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN WHITEGLOVE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?glove/i);
    expect(o.responseText).toMatch(/removal/i);
    expect(o.responseText).not.toMatch(/(white[- ]?glove|removal)[^.]*listed nahi/i);
  });
  it('variant reversed english: old sofa removal + white-glove both named', async () => {
    const o = await ask('will you take away my old sofa, and is white-glove delivery available to place the sofa in the room?', FURN, FURN_P);
    console.log('FURN WHITEGLOVE EN =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?glove/i);
    expect(o.responseText).toMatch(/removal|old sofa/i);
    expect(o.responseText).not.toMatch(/colour|color|799/i);
  });
});

describe('brain0853 dent sedation + insurance direct billing', () => {
  const MSG = 'ilaaj mein sedation/anesthesia ka option hai kya dard ke dar walon ke liye, aur insurance direct billing hoti hai kya?';
  it('exact: sedation + insurance both named, NO pet leak', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/sedation[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/insurance[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/dog|muzzle|aggressive/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: sedation + direct billing quoted', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/insurance|direct billing/i);
    expect(o.responseText).not.toMatch(/(sedation|insurance)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/dog|muzzle/i);
  });
  it('variant reversed english: insurance direct billing + sedation both named', async () => {
    const o = await ask('do you do insurance direct billing, and is sedation or anesthesia available for anxious patients?', DENT, DENT_P);
    console.log('DENT SEDATION EN =>', o.responseText);
    expect(o.responseText).toMatch(/insurance|direct billing/i);
    expect(o.responseText).toMatch(/sedation|anesthesia/i);
    expect(o.responseText).not.toMatch(/dog|muzzle|aggressive/i);
  });
});

describe('brain0853 cons NDA + references/case studies', () => {
  const MSG = 'pehli call se pehle NDA sign kar sakte hain kya, aur purane clients ke references ya case studies share karte hain kya?';
  it('exact: NDA + references both clean named, no garble echo, no services dump', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS NDA =>', o.responseText);
    expect(o.responseText).toMatch(/NDA[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(references|case studies)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/pehli call pehle nda|listed services ye hain|Discovery Call|150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: NDA + references/case studies quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/references|case studies/i);
    expect(o.responseText).not.toMatch(/(NDA|references)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Discovery Call|150/i);
  });
  it('variant reversed english: references/case studies + NDA both named', async () => {
    const o = await ask('can you share references or case studies from previous clients, and can we sign an NDA before the first call?', CONS, CONS_P);
    console.log('CONS NDA EN =>', o.responseText);
    expect(o.responseText).toMatch(/references|case studies/i);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).not.toMatch(/listed services|Discovery Call|150/i);
  });
});

describe('brain0853 wag gift-wrap + wholesale shelter', () => {
  const MSG = 'cooling vest gift wrap kar ke bhej sakte hain kya, aur animal shelter ke liye wholesale/bulk discount milta hai kya?';
  it('exact: gift-wrap + wholesale both named, no misbound single price', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG GIFTWRAP =>', o.responseText);
    expect(o.responseText).toMatch(/gift[- ]?wrap[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(wholesale|bulk)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/69\.95|Listed single price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gift wrap + wholesale quoted; vest single still A$59.95 when price asked', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG GIFTWRAP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/wholesale|bulk/i);
    expect(o.responseText).not.toMatch(/(gift[- ]?wrap|wholesale)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/special rate|Listed single price/i);
    const p = await ask('cooling vest ki price kya hai?', WAG, WAG_P);
    console.log('WAG VEST PRICE =>', p.responseText);
    expect(p.responseText).toMatch(/59\.95/);
    expect(p.responseText).not.toMatch(/69\.95/);
  });
  it('variant reversed english: wholesale shelter + gift wrap both named', async () => {
    const o = await ask('is there a wholesale or bulk discount for an animal shelter, and can you gift wrap the cooling vest?', WAG, WAG_P);
    console.log('WAG GIFTWRAP EN =>', o.responseText);
    expect(o.responseText).toMatch(/wholesale|bulk/i);
    expect(o.responseText).toMatch(/gift[- ]?wrap/i);
    expect(o.responseText).not.toMatch(/69\.95/);
  });
});

describe('brain0853 home SOC2/ISO + uptime SLA', () => {
  const MSG = 'BurFlow ke paas SOC 2 ya ISO certification hai kya, aur uptime SLA guarantee kitni percent dete hain?';
  it('exact: SOC2/ISO + SLA both clean named once, no credits/muddat garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME SOC2 =>', o.responseText);
    expect(count(o.responseText, /(soc ?2|iso)[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).toMatch(/(uptime|SLA)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/SLA credits|Guarantee ki muddat/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: SOC2/ISO + 99.9% SLA quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME SOC2 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/SOC ?2/i);
    expect(o.responseText).toMatch(/99\.9%|uptime SLA/i);
    expect(o.responseText).not.toMatch(/SLA credits/i);
    expect(o.responseText).not.toMatch(/(soc ?2|uptime|SLA)[^.]*listed nahi/i);
  });
  it('variant reversed english: SLA percent + SOC2 both named', async () => {
    const o = await ask('what uptime SLA guarantee percent do you offer, and do you have SOC 2 or ISO certification?', HOME, HOME_P);
    console.log('HOME SOC2 EN =>', o.responseText);
    expect(o.responseText).toMatch(/uptime|SLA/i);
    expect(o.responseText).toMatch(/SOC ?2|ISO/i);
    expect(o.responseText).not.toMatch(/SLA credits/i);
  });
});

describe('brain0853 fashion virtual try-on + repair', () => {
  const MSG = 'online virtual try-on ya size quiz hai kya sahi size chunne ke liye, aur kapdon ki repair service bhi dete hain kya?';
  it('exact: try-on + repair both named, no quiz hijack', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION TRYON =>', o.responseText);
    expect(o.responseText).toMatch(/(virtual try[- ]?on|try[- ]?on)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/repair[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Quick quiz|what are you shopping for/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: virtual try-on + repair quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION TRYON LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/virtual try[- ]?on/i);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).not.toMatch(/(try[- ]?on|repair)[^.]*listed nahi/i);
  });
  it('variant reversed english: repair service + virtual try-on both named', async () => {
    const o = await ask('do you offer a clothing repair service, and is there a virtual try-on or size quiz to pick the right size?', FASHION, FASHION_P);
    console.log('FASHION TRYON EN =>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/virtual try[- ]?on|try[- ]?on/i);
    expect(o.responseText).not.toMatch(/Quick quiz/i);
  });
});

describe('brain0853 elec open-box/refurbished + corporate pricing', () => {
  const MSG = 'open-box ya refurbished items par discount milta hai kya, aur office ke liye corporate/bulk pricing hai kya?';
  it('exact: open-box + corporate/bulk both named, no product price dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC OPENBOX =>', o.responseText);
    expect(o.responseText).toMatch(/(open[- ]?box|refurbished)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(corporate|bulk)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Pricing fixed listed|89\.99|149\.99|12\.99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: open-box + corporate quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC OPENBOX LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/open[- ]?box|refurbished/i);
    expect(o.responseText).toMatch(/corporate|bulk/i);
    expect(o.responseText).not.toMatch(/(open[- ]?box|corporate)[^.]*listed nahi/i);
  });
  it('variant reversed english: corporate pricing + open-box both named', async () => {
    const o = await ask('is there corporate or bulk pricing for an office, and do open-box or refurbished items get a discount?', ELEC, ELEC_P);
    console.log('ELEC OPENBOX EN =>', o.responseText);
    expect(o.responseText).toMatch(/corporate|bulk/i);
    expect(o.responseText).toMatch(/open[- ]?box|refurbished/i);
    expect(o.responseText).not.toMatch(/89\.99|12\.99/);
  });
});

describe('brain0853 live reply shapes repaired at final verifier', () => {
  it('home self-host completed beside residency decline', () => {
    const out = repair(
      'BurFlow ko apne server par self-host/on-premise chala sakte hain kya, aur data EU region mein hi rakha ja sakta hai kya data residency ke liye?',
      'Customer data kis country ke servers par store hota hai (data residency), ye yahan listed nahi hai, is liye main koi country ka dawa nahi karunga. Team confirm kar degi.',
      HOME);
    console.log('LIVE HOME SELFHOST =>', out);
    expect(out).toMatch(/(self[- ]?host|on[- ]?premise)[^.]*listed nahi/i);
    expect(out).toMatch(/residency[^.]*listed nahi/i);
  });
  it('fashion duplicate price-match + shirt/shipping/stray stripped, alteration completed', () => {
    const out = repair(
      'agar yehi shirt kahin aur sasti mile to price match karte hain kya, aur alteration/tailoring free hoti hai kya?',
      'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Linen Shirt ki listed price €39.95 hai. Shipping charge EUR 4.95 hai — EUR 75 se zyada ke orders par shipping free hai. Team se confirm kar dein — main team se connect kar dunga. Doosri shop ki price se price match yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price €19.95 hai.',
      FASHION);
    console.log('LIVE FASHION PRICEMATCH =>', out);
    expect(count(out, /price[- ]?match[^.]*listed nahi/)).toBe(1);
    expect(out).toMatch(/(alteration|tailoring)[^.]*listed nahi/i);
    expect(out).not.toMatch(/39\.95|19\.95|Shipping charge/i);
  });
  it('elec duplicate price-match + stray stripped, warranty kept', () => {
    const out = repair(
      'extended warranty kitne saal tak ki mil sakti hai, aur price-match guarantee hai kya agar doosri dukaan sasta de?',
      'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Team se confirm kar dein — main team se connect kar dunga. Doosri shop ki price se price match yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Warranty ke baray mein listed ye hai: All electronics include a 2-year warranty covering manufacturing defects.',
      ELEC);
    console.log('LIVE ELEC WARRANTY =>', out);
    expect(out).toMatch(/2-year warranty/i);
    expect(count(out, /price[- ]?match[^.]*listed nahi/)).toBe(1);
    expect(out).not.toMatch(/12\.99/);
  });
  it('furn colour misbind + sofa/shipping stripped, white-glove + removal completed', () => {
    const out = repair(
      'delivery mein white-glove service hai kya matlab sofa kamre tak rakh kar dein, aur purana sofa uthwa bhi dete hain kya?',
      'Fabric Sofa ke colour options yahan listed nahi hain, is liye main white colour ka wada nahi kar sakta — product page ya team se confirm kar dein. Listed price £799.00 hai. Shipping charge GBP 29 hai.',
      FURN);
    console.log('LIVE FURN WHITEGLOVE =>', out);
    expect(out).toMatch(/white[- ]?glove[^.]*listed nahi/i);
    expect(out).toMatch(/(removal|purana sofa uthane)[^.]*listed nahi/i);
    expect(out).not.toMatch(/colour|799|Shipping charge/i);
  });
  it('dent pet leak stripped, sedation + insurance completed clean', () => {
    const out = repair(
      'ilaaj mein sedation/anesthesia ka option hai kya dard ke dar walon ke liye, aur insurance direct billing hoti hai kya?',
      'Anxious / aggressive dog, muzzle aur sedation yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT SEDATION =>', out);
    expect(out).toMatch(/sedation[^.]*listed nahi/i);
    expect(out).toMatch(/insurance[^.]*listed nahi/i);
    expect(out).not.toMatch(/dog|muzzle|aggressive/i);
  });
  it('cons garble echo + services dump stripped, NDA + references completed', () => {
    const out = repair(
      'pehli call se pehle NDA sign kar sakte hain kya, aur purane clients ke references ya case studies share karte hain kya?',
      'Pehli mulaqat ke tor par yahan Discovery Call listed hai — ye free hai (30 minute ki introductory call). Strategy Consultation alag listed service hai, us ki fees US$150.00 hai — woh free listed nahi hai. Chahein to main is ke liye request note kar dun? pehli call pehle nda yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      CONS);
    console.log('LIVE CONS NDA =>', out);
    expect(out).toMatch(/NDA[^.]*listed nahi/i);
    expect(out).toMatch(/(references|case studies)[^.]*listed nahi/i);
    expect(out).not.toMatch(/pehli call pehle nda|listed services ye hain|150\.00|Discovery Call listed/i);
  });
  it('wag misbound single price stripped, gift-wrap completed beside wholesale', () => {
    const out = repair(
      'cooling vest gift wrap kar ke bhej sakte hain kya, aur animal shelter ke liye wholesale/bulk discount milta hai kya?',
      'Shelter ko donate karne par koi special rate yahan listed nahi hai, is liye main kam rate ka wada nahi kar sakta. Listed single price A$69.95 hai. Bari quantity ho to team se confirm kar dein — main team se connect kar dunga.',
      WAG);
    console.log('LIVE WAG GIFTWRAP =>', out);
    expect(out).toMatch(/gift[- ]?wrap[^.]*listed nahi/i);
    expect(out).toMatch(/(wholesale|bulk|shelter)[^.]*listed nahi/i);
    expect(out).not.toMatch(/69\.95|Listed single price/i);
  });
  it('home SLA credits + muddat garble stripped, SOC2 + SLA clean once', () => {
    const out = repair(
      'BurFlow ke paas SOC 2 ya ISO certification hai kya, aur uptime SLA guarantee kitni percent dete hain?',
      'SLA credits yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun? Guarantee ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga. SOC2 / ISO 27001 / GDPR certification ya compliance yahan listed nahi hai, is liye main is par koi dawa ya wada invent nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      HOME);
    console.log('LIVE HOME SOC2 =>', out);
    expect(count(out, /(soc ?2|iso)[^.]*listed nahi/)).toBe(1);
    expect(out).toMatch(/(uptime|SLA)[^.]*listed nahi/i);
    expect(out).not.toMatch(/SLA credits|Guarantee ki muddat/i);
  });
  it('fashion quiz hijack replaced, try-on + repair completed', () => {
    const out = repair(
      'online virtual try-on ya size quiz hai kya sahi size chunne ke liye, aur kapdon ki repair service bhi dete hain kya?',
      'Quick quiz so I only suggest things that fit. First: what are you shopping for, and who is it for?',
      FASHION);
    console.log('LIVE FASHION TRYON =>', out);
    expect(out).toMatch(/(virtual try[- ]?on|try[- ]?on)[^.]*listed nahi/i);
    expect(out).toMatch(/repair[^.]*listed nahi/i);
    expect(out).not.toMatch(/Quick quiz|what are you shopping for/i);
  });
  it('elec price dump stripped, open-box completed beside bulk', () => {
    const out = repair(
      'open-box ya refurbished items par discount milta hai kya, aur office ke liye corporate/bulk pricing hai kya?',
      'Bulk/wholesale rate yahan listed nahi hai, is liye main kam rate ka wada nahi kar sakta. Konsa product aur kitni quantity chahiye, bata dein — listed price se total bata dunga aur team se confirm karwa dunga. Pricing fixed listed hai: Wireless Headphones USD 89.99, Noise-Cancelling Headphones USD 149.99, Bluetooth Speaker USD 49.99, Smart Speaker USD 79.99, USB-C Cable USD 12.99.',
      ELEC);
    console.log('LIVE ELEC OPENBOX =>', out);
    expect(out).toMatch(/(open[- ]?box|refurbished)[^.]*listed nahi/i);
    expect(out).toMatch(/(corporate|bulk)[^.]*listed nahi/i);
    expect(out).not.toMatch(/Pricing fixed listed|89\.99|149\.99|12\.99/);
  });
});
