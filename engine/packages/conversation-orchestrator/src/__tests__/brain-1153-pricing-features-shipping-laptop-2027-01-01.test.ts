import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';
import { extractProductCards } from '../advanced-sales';

/**
 * Brain 11:53 PKT 2027-01-01 live defects (backend d5a8034 via
 * PR #263, live-probe-ship263-2027-01-01.log):
 * 1. HOME typed pricing+trial existence -> only "no trial, Free
 *    $0" + a booking note; plan prices dropped.
 * 2. HOME features/visitor tracking -> add-to-cart/bought
 *    false-declined as "listed nahi" though visitor tracking
 *    incl. those signals is the main product (widget emits
 *    add_to_cart, dashboard shows purchase/bought rows).
 * 3. FURN shipping answered (GBP 29) AND "Shipping charges
 *    yahan listed nahi hain" in the same answer.
 * 4. ELEC "laptop ki price" -> Laptop Stand US$39.99
 *    (accessory misbind; no laptop listed).
 * Consultant/restaurant not-listed + booking answers were
 * honest live — pinned, not changed.
 */
// Homepage tenant: crawl-shaped KB; the BurFlow product
// supplement (plans/trial/analytics) is appended by the brain
// for this identity, exactly as live.
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[How it works] BurFlow scans your website, learns your products, pricing and policies, and answers visitors from that knowledge. It captures leads and booking requests and shows visitor behaviour in the dashboard.',
].join('\n\n');
// A different SaaS tenant with different plan names/prices and a
// listed trial: proves pricing quotes KB records, never
// hardcoded BurFlow facts, and no BurFlow supplement leaks in.
const SAAS_LISTED = [
  '[Acme] Acme is a SaaS analytics tool.',
  '[Pricing] Free plan $0/month. Growth plan $79/month. Pro plan $149/month. Enterprise plan $299/month.',
  '[Free trial] A 14-day free trial is available on paid plans.',
  '[Analytics] Analytics dashboard: time on page, entry pages, exit pages and top journeys.',
].join('\n\n');
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 499',
  '[Shipping] Shipping charge GBP 29. Delivery estimate 7-10 days.',
].join('\n\n');
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95',
  '[Shipping] Shipping charge EUR 4.95, free on orders over EUR 75. Delivery estimate 3-5 days.',
].join('\n\n');
// Live electronics demo: a Laptop Stand is listed, no laptop.
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop Stand] Product: Laptop Stand\nPrice: US$39.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$89.99',
  '[Phone Case] Product: Phone Case\nPrice: US$19.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Laptop] Product: Laptop\nPrice: US$899.99`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
].join('\n\n');
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'saas' };
const SAAS_P = { companyName: 'Acme', businessType: 'saas' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const BOOKING_NOTE = /Aana hai to naam|naam aur din\/time|appointment request|booking request note/i;
const repair = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;

describe('brain1153 home typed pricing + free trial existence', () => {
  const MSG = 'BurFlow ke plans aur pricing kya hai, free trial milta hai kya?';
  it('exact live: all four canonical plans + no trial, NO booking note', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME PRICING1153 =>', o.responseText);
    expect(o.responseText).toMatch(/Free[^.]*\$0/);
    expect(o.responseText).toMatch(/Starter[^.]*\$29/);
    expect(o.responseText).toMatch(/Pro[^.]*\$49/);
    expect(o.responseText).toMatch(/Advanced[^.]*\$99/);
    expect(o.responseText).toMatch(/no trial|trial nahi|koi trial nahi/i);
    expect(o.responseText).not.toMatch(/Growth|Enterprise/);
    expect(o.responseText).not.toMatch(BOOKING_NOTE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant reversed: trial first, pricing second — both halves', async () => {
    const o = await ask('free trial milta hai kya, aur BurFlow ke plans ki pricing kya hai?', HOME, HOME_P);
    console.log('HOME PRICING1153 REV =>', o.responseText);
    expect(o.responseText).toMatch(/Starter[^.]*\$29/);
    expect(o.responseText).toMatch(/Advanced[^.]*\$99/);
    expect(o.responseText).toMatch(/no trial|trial nahi/i);
    expect(o.responseText).not.toMatch(BOOKING_NOTE);
  });
  it('variant english: plans/pricing + trial existence', async () => {
    const o = await ask('what are the BurFlow plans and pricing, and is there a free trial?', HOME, HOME_P);
    console.log('HOME PRICING1153 EN =>', o.responseText);
    expect(o.responseText).toMatch(/Starter[^.]*\$29/);
    expect(o.responseText).toMatch(/Advanced[^.]*\$99/);
    expect(o.responseText).toMatch(/no trial/i);
    expect(o.responseText).not.toMatch(BOOKING_NOTE);
  });
  it('listed variant other SaaS: KB prices + listed trial quoted, nothing hardcoded', async () => {
    const o = await ask('plans aur pricing kya hai, free trial milta hai kya?', SAAS_LISTED, SAAS_P);
    console.log('SAAS PRICING1153 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/Growth[^.]*\$79/);
    expect(o.responseText).toMatch(/Enterprise[^.]*\$299/);
    expect(o.responseText).toMatch(/14[- ]day free trial|free trial[^.]*14/i);
    expect(o.responseText).not.toMatch(/Starter|\$29(?!\d)|\$99(?!\d)/);
  });
});

describe('brain1153 home features + visitor tracking signals', () => {
  const MSG = 'BurFlow ki main features kya hain, visitor tracking kaise kaam karta hai?';
  it('exact live: tracking signals incl. add-to-cart + bought, no false not-listed', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME FEATURES1153 =>', o.responseText);
    expect(o.responseText).toMatch(/add[- ]to[- ]cart/i);
    expect(o.responseText).toMatch(/bought|purchase|khareed/i);
    expect(o.responseText).not.toMatch(/(add[- ]to[- ]cart|bought)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/time on page|kitni der|kitni dair/i);
    expect(o.responseText).toMatch(/entry|exit|kis page se|page from/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant english: how visitor tracking works names the signals', async () => {
    const o = await ask('what are the main features, and how does visitor tracking work?', HOME, HOME_P);
    console.log('HOME FEATURES1153 EN =>', o.responseText);
    expect(o.responseText).toMatch(/add[- ]to[- ]cart/i);
    expect(o.responseText).toMatch(/bought|purchase/i);
    expect(o.responseText).not.toMatch(/(add[- ]to[- ]cart|bought)[^.]*not listed/i);
  });
  it('guard other SaaS: no BurFlow supplement leak — unlisted cart signals stay honest', async () => {
    const o = await ask('visitor tracking kaise kaam karta hai, add-to-cart aur bought signals dikhte hain kya?', SAAS_LISTED, SAAS_P);
    console.log('SAAS TRACKING1153 GUARD =>', o.responseText);
    expect(o.responseText).not.toMatch(/add[- ]to[- ]cart[^.]*\b(dikhta|dikhte|shows?|included|listed hai)\b/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain1153 furn shipping answered + not-listed contradiction', () => {
  const MSG = 'sofa ki price aur delivery charges kya hain?';
  it('exact live: sofa price + GBP 29 shipping, NO shipping not-listed decline', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN SHIPPING1153 =>', o.responseText);
    expect(o.responseText).toMatch(/799/);
    expect(o.responseText).toMatch(/GBP\s?29|£\s?29/);
    expect(o.responseText).not.toMatch(/shipping[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant fashion: dress price + EUR 4.95 shipping, no contradiction', async () => {
    const o = await ask('dress ki price aur delivery charges kya hain?', FASHION, FASHION_P);
    console.log('FASHION SHIPPING1153 =>', o.responseText);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/4\.95/);
    expect(o.responseText).not.toMatch(/shipping[^.]*listed nahi/i);
  });
  it('variant english furn: sofa price + delivery charges', async () => {
    const o = await ask('what is the sofa price and what are the delivery charges?', FURN, FURN_P);
    console.log('FURN SHIPPING1153 EN =>', o.responseText);
    expect(o.responseText).toMatch(/799/);
    expect(o.responseText).toMatch(/29/);
    expect(o.responseText).not.toMatch(/shipping[^.]*not listed/i);
  });
});

describe('brain1153 elec laptop vs laptop-stand accessory misbind', () => {
  const MSG = 'laptop ki price aur warranty kitni milti hai?';
  it('exact live: no laptop listed — honest decline, stand only as labelled alternative', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC LAPTOP1153 =>', o.responseText);
    expect(o.responseText).toMatch(/laptop[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Laptop Stand ki price/i);
    expect(o.responseText).toMatch(/2-year warranty|2 saal/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed variant: real laptop binds its own price, not the stand', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC LAPTOP1153 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/899\.99/);
    expect(o.responseText).not.toMatch(/laptop[^.]*listed nahi/i);
  });
  it('guard: laptop stand ask still binds the stand', async () => {
    const o = await ask('laptop stand ki price kya hai?', ELEC, ELEC_P);
    console.log('ELEC STAND1153 GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/39\.99/);
    expect(o.responseText).not.toMatch(/listed nahi/i);
  });
  it('variant accessory class: phone ask must not bind phone case', async () => {
    const o = await ask('phone ki price kya hai?', ELEC, ELEC_P);
    console.log('ELEC PHONE1153 =>', o.responseText);
    expect(o.responseText).toMatch(/phone[^.]*listed nahi/i);
    // Labelled alternative offer is honest; quoting the case
    // amount as the phone price is the misbind.
    expect(o.responseText).not.toMatch(/19\.99/);
  });
  it('variant english: laptop price + warranty', async () => {
    const o = await ask('what is the laptop price and how much warranty is included?', ELEC, ELEC_P);
    console.log('ELEC LAPTOP1153 EN =>', o.responseText);
    expect(o.responseText).toMatch(/laptop[^.]*(not listed|listed nahi)/i);
    expect(o.responseText).not.toMatch(/Laptop Stand[^.]*39\.99/);
  });
});

describe('brain1153 consultant/restaurant honest not-listed — pin, do not break', () => {
  it('cons: session price honestly not listed, booking request taken, no invented price', async () => {
    const o = await ask('consulting session ki price aur booking kaise hoti hai?', CONS, CONS_P);
    console.log('CONS1153 =>', o.responseText);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/consulting session[^.]*USD\s?150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('rest: menu honestly not listed, table request taken', async () => {
    const o = await ask('menu mein kya hai aur table booking kaise hoti hai?', REST, REST_P);
    console.log('REST1153 =>', o.responseText);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).toMatch(/table/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1153 live reply shapes repaired at final verifier', () => {
  it('home pricing: plans completed beside trial quote, booking note stripped', () => {
    const kb = [
      '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
      '[Trial] Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
    ].join('\n\n');
    const out = repair(
      'BurFlow ke plans aur pricing kya hai, free trial milta hai kya?',
      'Ji, trial ke baray mein ye listed hai: Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial. Aana hai to naam aur din/time bhej dein, main request note kar dunga — team confirm karegi.',
      kb);
    console.log('LIVE HOME PRICING1153 =>', out);
    expect(out).toMatch(/Starter[^.]*\$29/);
    expect(out).toMatch(/Pro[^.]*\$49/);
    expect(out).toMatch(/Advanced[^.]*\$99/);
    expect(out).toMatch(/no trial/i);
    expect(out).not.toMatch(BOOKING_NOTE);
  });
  it('home features: false add-to-cart/bought decline replaced by listed signals', () => {
    const kb = [
      '[Analytics] Analytics dashboard: conversation volume, traffic sources, time on page, entry pages, exit pages and top journeys.',
      '[Visitor tracking] Visitor tracking shows how many visitors came, which page they came from and went to, how long they stayed, add-to-cart actions and purchases (bought), in aggregate after consent.',
    ].join('\n\n');
    const out = repair(
      'BurFlow ki main features kya hain, visitor tracking kaise kaam karta hai?',
      'Ji — visitor/analytics ke baray mein yahan ye listed hai: Analytics dashboard: conversation volume, average confidence, qualification rate, handoff rate, conversation stage distribution, top objections, traffic sources, time on page, entry pages, exit pages and top journeys. Yani visitor kitni der page par ruka (time on page) dikhta hai. Kis page se aaya aur kis page par gaya, ye entry/exit pages aur top journeys se pata chalta hai. Add-to-cart ya bought (khareed) signals yahan listed nahi hain, is liye main un ka wada nahi karunga — team se confirm kar dein. Aur kuch janna hai to bata dein.',
      kb);
    console.log('LIVE HOME FEATURES1153 =>', out);
    expect(out).toMatch(/add[- ]to[- ]cart/i);
    expect(out).toMatch(/bought|purchase/i);
    expect(out).not.toMatch(/(add[- ]to[- ]cart|bought)[^.]*listed nahi/i);
  });
  it('furn: shipping decline stripped beside answered GBP 29', () => {
    const out = repair(
      'sofa ki price aur delivery charges kya hain?',
      'Shipping charge GBP 29 hai. Dinon ka listed andaza ye hai: delivery ka listed andaza 7-10 din hai. Fabric Sofa ki price £799.00 listed hai. Shipping charges yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.',
      FURN);
    console.log('LIVE FURN1153 =>', out);
    expect(out).toMatch(/GBP\s?29/);
    expect(out).toMatch(/799/);
    expect(out).not.toMatch(/shipping[^.]*listed nahi/i);
  });
  it('elec: laptop-stand misbind replaced by honest laptop decline + warranty kept', () => {
    const out = repair(
      'laptop ki price aur warranty kitni milti hai?',
      'Warranty ke baray mein yahan ye listed hai: All electronics include a 2-year warranty covering manufacturing defects. Laptop Stand ki price US$39.99 listed hai.',
      ELEC);
    console.log('LIVE ELEC1153 =>', out);
    expect(out).toMatch(/laptop[^.]*listed nahi/i);
    expect(out).not.toMatch(/Laptop Stand ki price/i);
    expect(out).toMatch(/2-year warranty/i);
  });
});

describe('brain1153 visual: pricing chip decline preamble + plan list', () => {
  it('repair: not-listed preamble stripped beside the answered plan list', () => {
    const kb = '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.';
    const out = completeCompoundAnswer(
      'What are the plans and their monthly prices?',
      'The plans and their monthly prices are not listed here, so I will not invent a price — the team will confirm. Here are the plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month. Want help choosing, or shall I book a demo?',
      kb, 'en').text;
    console.log('LIVE CHIP PRICING1153 =>', out);
    expect(out).toMatch(/Starter \$29\/month/);
    expect(out).toMatch(/Advanced \$99\/month/);
    expect(out).not.toMatch(/not listed/i);
  });
  it('repair: shipping singular-charge answer + decline contradiction stripped', () => {
    const out = repair(
      'sofa ki price aur delivery charges kya hain?',
      'Shipping charge GBP 29 hai. Fabric Sofa ki price £799.00 listed hai. Shipping charges yahan listed nahi hain, is liye main andaza nahi lagaunga — team confirm kar degi.',
      '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799');
    console.log('LIVE FURN1153 NOLISTKB =>', out);
    expect(out).toMatch(/GBP\s?29/);
    expect(out).not.toMatch(/shipping[^.]*listed nahi/i);
  });
});

describe('brain1153 visual: WagBreeze widget cards per-unit price + CTA title', () => {
  const WAG_CARDS = [
    '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
    '[Dog Cooling Vest — 2-Pack] Product: Dog Cooling Vest — 2-Pack\nPrice: A$99.95\nDetails: Two vests — that works out to A$49.98 per vest.\nURL: https://wagbreeze.store/products/dog-cooling-vest-2-pack',
    '[Shop the Cooling Vest] Shop the Cooling Vest A$59.95 — add to cart and keep your dog cool all summer.',
    '[2-pack value] Dog Cooling Vest 2-Pack A$99.95 for two vests — A$49.98 per vest.',
  ].join('\n\n');
  it('no card carries the per-unit amount as its price; pack card is A$99.95', () => {
    const cards = extractProductCards(WAG_CARDS, 96);
    console.log('CARDS1153 =>', JSON.stringify(cards.map((c: any) => [c.title, c.price])));
    expect(cards.some((c: any) => /49\.98/.test(c.price || ''))).toBe(false);
    const pack = cards.find((c: any) => /2-pack/i.test(c.title));
    expect(pack?.price).toMatch(/99\.95/);
  });
  it('no card title is a CTA label ("Shop the ...")', () => {
    const cards = extractProductCards(WAG_CARDS, 96);
    expect(cards.some((c: any) => /^shop the\b/i.test(c.title.trim()))).toBe(false);
  });
});
