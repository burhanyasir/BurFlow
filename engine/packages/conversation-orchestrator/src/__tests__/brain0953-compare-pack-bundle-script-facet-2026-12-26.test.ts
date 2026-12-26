import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0953 (09:53 PKT 2026-12-26 live probe + visual, PR #230
 * 709ea4c, base f7d62687 local stack): 10P/7Pa/11F.
 *  #7 WAG vest-vs-harness compare collapsed, harness priced
 *     A$59.95 (vest price; harness record A$79.95), no farq.
 *  #5 WAG 5 vests cheapest A$299.75 vs 2x2-pack+single 259.85.
 *  #6 WAG negation mat->fountain bound bundle A$109.95 only.
 *  Script: #3 ایڈوانسڈ/گفتگو, #11 ڈینم/جیکٹ, #14 کیبل,
 *     #19 دانت سفید whitening bound Checkup £45 + booking push;
 *     visual اسٹارٹر/گفتگو Starter $29+3,000 dropped.
 *  #15 FURN negation oak->walnut+delivery+assembly: negated
 *     Oak first, assembly GBP49 + total £507 dropped.
 *  #1 team facet, #4 WooCommerce facet drops; visual Advanced
 *     team-members misread as price + annual 20% dropped.
 *  Guards already local-fixed: #10/#13/#26 grand total,
 *     #17/#23/#27 script, #9 negation sibling, #12 compare.
 * Typed/class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Annual billing] Annual billing: Starter $278/year, Pro $470/year, Advanced $950/year, billed annually. Annual billing saves about 20% versus monthly billing.',
  '[Setup and install] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. There is no native Shopify app and no native Shopify integration; Shopify sites add the widget with the embed snippet. The embed script works on any website including WordPress, WooCommerce, Shopify, Wix and custom sites.',
].join('\n\n');
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Cat Water Fountain + Cat Litter Trapping Mat Bundle] Product: Cat Water Fountain + Cat Litter Trapping Mat Bundle\nPrice: AUD 109.95\nVariant: Default | Price: AUD 109.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const WAG_LIVE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95 - AUD 119.90\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 119.90 | Availability: In stock',
  '[Cat Water Fountain + Cat Litter Trapping Mat Bundle] Product: Cat Water Fountain + Cat Litter Trapping Mat Bundle\nPrice: AUD 109.95\nVariant: Default | Price: AUD 109.95 | Availability: In stock',
  '[Cat Water Fountain — Automatic Pet Water Dispenser] Product: Cat Water Fountain — Automatic Pet Water Dispenser\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const FASH_KB = `[DEMO Maison Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Cotton T-Shirt] Product: Cotton T-Shirt
Price: EUR 19.95
Variant: M | Price: EUR 19.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping costs EUR 4.95 flat per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones
Price: USD 149.99
Variant: Black | Price: USD 149.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock
Variant: 3-Pack | Price: USD 29.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const FURN_KB = `[DEMO Oakline Test Furniture Store] DEMO test store. Furniture, prices in pounds sterling, located in London, United Kingdom.

[Walnut Dining Table] Product: Walnut Dining Table
Price: GBP 429.00
Variant: Default | Price: GBP 429.00 | Availability: In stock

[Oak Dining Table] Product: Oak Dining Table
Price: GBP 349.00
Variant: Default | Price: GBP 349.00 | Availability: In stock

[Assembly service] Assembly service costs GBP 49 per item. Our team can assemble your furniture at home.

[Shipping policy] Delivery within the United Kingdom costs GBP 29 flat per order. Delivery is free on orders over GBP 500.`;
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: Professional whitening treatment, one visit.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm.',
].join('\n\n');
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
].join('\n\n');
const REST_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Tiramisu] Dish: Tiramisu
Price: EUR 6.50
Details: Espresso-soaked ladyfingers with mascarpone.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion', industry: 'Fashion store' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const FURN: any = { companyName: 'DEMO Oakline Test Furniture Store', businessType: 'furniture', industry: 'Furniture store' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain0953 #7 vest-vs-harness compare never collapses/wrong-prices', () => {
  it('exact: vest A$59.95 vs harness A$79.95, farq A$20, vest sasta', async () => {
    const out = await ask('cooling vest aur cooling vest harness ki price mein kitna farq hai, konsa sasta hai?', WAG_KB, WAG);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/20\.00|farq A\$20/);
    expect(out.responseText).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('variant EN: cooling vest vs cooling vest harness price difference', async () => {
    const out = await ask('what is the price difference between the cooling vest and the cooling vest harness, which is cheaper?', WAG_KB, WAG);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('variant reversed order harness vs vest', async () => {
    const out = await ask('cooling vest harness aur cooling vest mein konsa sasta hai, dono ki price batao?', WAG_KB, WAG);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('live-shape titles: vest vs harness compare still both prices + farq', async () => {
    const out = await ask('cooling vest aur cooling vest harness ki price mein kitna farq hai, konsa sasta hai?', WAG_LIVE_KB, WAG);
    console.log('C5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/20\.00|farq/);
    expect(out.responseText).not.toMatch(/Harness[^.]*59\.95/);
  });
  it('guard #12 elec headphones compare exact', async () => {
    const out = await ask('wireless headphones aur noise-cancelling headphones ki price mein kitna farq hai?', ELEC_KB, ELEC);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).toMatch(/149\.99/);
    expect(out.responseText).toMatch(/60\.00/);
  });
});

describe('brain0953 #5 pack composition qty 5 + guards', () => {
  it('exact 5 vests cheapest samet: A$259.85, never A$299.75', async () => {
    const out = await ask('mujhe 5 cooling vest chahiye, delivery samet sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).not.toMatch(/299\.75/);
  });
  it('variant 6 vests: 3 packs A$299.85', async () => {
    const out = await ask('6 cooling vest ka sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/299\.85/);
    expect(out.responseText).not.toMatch(/359\.70/);
  });
  it('guard 3 vests A$159.90 / 4 vests A$199.90', async () => {
    const a = await ask('mujhe 3 cooling vest chahiye, delivery samet sab se sasta total kitna hoga?', WAG_KB, WAG);
    const b = await ask('4 cooling vest ka sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P3 =>', a.responseText, '||', b.responseText);
    expect(a.responseText).toMatch(/159\.90/);
    expect(b.responseText).toMatch(/199\.90/);
  });
});

describe('brain0953 #6 negation fountain binds single, not bundle', () => {
  it('exact: single fountain A$79.95, bundle not sole answer', async () => {
    const out = await ask('mujhe cooling mat nahi chahiye, cat water fountain ki price batao?', WAG_KB, WAG);
    console.log('B1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/Bundle ki price A\$109\.95 hai\.?$/);
  });
  it('variant plain fountain price: single first', async () => {
    const out = await ask('cat water fountain ki price kya hai?', WAG_KB, WAG);
    console.log('B2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('variant EN negation mat -> fountain', async () => {
    const out = await ask('I do not want a cooling mat, what is the price of the cat water fountain?', WAG_KB, WAG);
    console.log('B3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('live-shape bundle-first: negation fountain binds single A$79.95', async () => {
    const out = await ask('mujhe cooling mat nahi chahiye, cat water fountain ki price batao?', WAG_LIVE_KB, WAG);
    console.log('B5 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('guard bundle ask still binds bundle A$109.95', async () => {
    const out = await ask('cat water fountain bundle ki price kya hai?', WAG_KB, WAG);
    console.log('B4 =>', out.responseText);
    expect(out.responseText).toMatch(/109\.95/);
  });
});

describe('brain0953 script nouns', () => {
  it('exact #3 Urdu Advanced: $99 + 25,000', async () => {
    const out = await ask('ایڈوانسڈ پلان کی قیمت کتنی ہے اور اس میں کتنی گفتگو شامل ہے؟', HOME_KB, HOME);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/99/);
    expect(out.responseText).toMatch(/25,?000/);
    expect(out.responseText).not.toMatch(/shamil hai ya extra|Trial:|team se connect/i);
  });
  it('visual Urdu Starter: $29 + 3,000', async () => {
    const out = await ask('اسٹارٹر پلان کی قیمت کیا ہے اور اس میں کتنی گفتگو شامل ہیں؟', HOME_KB, HOME);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/3,?000/);
    expect(out.responseText).not.toMatch(/shamil hai ya extra|Trial:|team se connect/i);
  });
  it('exact #11 Urdu denim jacket €79.95', async () => {
    const out = await ask('ڈینم جیکٹ کی قیمت کتنی ہے؟', FASH_KB, FASH);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('exact #14 Urdu USB cable US$12.99', async () => {
    const out = await ask('یو ایس بی کیبل کی قیمت کتنی ہے؟', ELEC_KB, ELEC);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.99/);
  });
  it('exact #19 Urdu whitening £299, never checkup £45, no booking push', async () => {
    const out = await ask('دانت سفید کرنے کی قیمت کتنی ہے؟', DENT_KB, DENT);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/45\.00/);
    expect(out.responseText).not.toMatch(/naam aur time bhej|book karna hai to/i);
  });
  it('variant Roman whitening price £299 no push', async () => {
    const out = await ask('danton ki whitening ki price kitni hai?', DENT_KB, DENT);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/299/);
    expect(out.responseText).not.toMatch(/45\.00/);
    expect(out.responseText).not.toMatch(/naam aur time bhej|book karna hai to/i);
  });
  it('guards #17 Arabic walnut £429 / #23 Arabic session US$150 / #27 Urdu pizza €15.50', async () => {
    const a = await ask('كم سعر طاولة الجوز؟', FURN_KB, FURN);
    const b = await ask('كم سعر جلسة الاستشارة الاستراتيجية؟', CONS_KB, CONS);
    const c = await ask('پیپرونی پیزا کی قیمت کتنی ہے؟', REST_KB, REST);
    console.log('S7 =>', a.responseText, '||', b.responseText, '||', c.responseText);
    expect(a.responseText).toMatch(/429/);
    expect(b.responseText).toMatch(/150/);
    expect(c.responseText).toMatch(/15\.50/);
  });
});

describe('brain0953 #15 negation walnut + delivery + assembly total', () => {
  it('exact: walnut £429 + delivery £29 + assembly £49 = £507, no negated Oak first/konsa', async () => {
    const out = await ask('mujhe oak table nahi chahiye, walnut table delivery aur assembly samet total kitna parega?', FURN_KB, FURN);
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/429/);
    expect(out.responseText).toMatch(/507/);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(/konsa wala/i);
  });
  it('variant EN walnut with delivery and assembly total', async () => {
    const out = await ask('I do not want the oak table, what is the walnut table total including delivery and assembly?', FURN_KB, FURN);
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/507/);
    expect(out.responseText).not.toMatch(/not listed here|confirm with the team/i);
  });
  it('variant walnut delivery samet only: £458 (429+29)', async () => {
    const out = await ask('walnut table delivery samet total kitna parega?', FURN_KB, FURN);
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/458/);
  });
});

describe('brain0953 #1/#4/visual HOME facets', () => {
  it('exact #1 Starter vs Pro: prices, conv, team 5 vs 20, farq $20, no overclaim', async () => {
    const out = await ask('Starter aur Pro plan mein asal farq kya hai, team members aur conversations dono batao?', HOME_KB, HOME);
    console.log('H1 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/3,?000/);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).toMatch(/5 team|team[^.]*\b5\b/i);
    expect(out.responseText).toMatch(/20 team|team[^.]*\b20\b/i);
    expect(out.responseText).not.toMatch(/koi feature farq .*listed nahi/i);
  });
  it('exact #4 WooCommerce + setup time: both facets, no duplicate setup, no demo push', async () => {
    const out = await ask('kya BurFlow WooCommerce store par bhi chalta hai aur setup mein kitni dair lagti hai?', HOME_KB, HOME);
    console.log('H2 =>', out.responseText);
    expect(out.responseText).toMatch(/woocommerce/i);
    expect(out.responseText).toMatch(/10 minutes|10 minute/i);
    expect((out.responseText.match(/under 10 minutes/gi) || []).length).toBeLessThanOrEqual(1);
  });
  it('visual Advanced facets: $99 + 25,000 + 50 team + annual saving', async () => {
    const out = await ask('Advanced plan mein kitni conversations aur kitne team members milte hain, aur annual billing par kitni bachat hogi?', HOME_KB, HOME);
    console.log('H3 =>', out.responseText);
    expect(out.responseText).toMatch(/25,?000/);
    expect(out.responseText).toMatch(/50 team|team[^.]*\b50\b/i);
    expect(out.responseText).toMatch(/20%|950|238/);
    expect(out.responseText).not.toMatch(/price listed nahi/i);
  });
  it('variant EN Advanced team members only: 50', async () => {
    const out = await ask('how many team members does the Advanced plan include?', HOME_KB, HOME);
    console.log('H4 =>', out.responseText);
    expect(out.responseText).toMatch(/50/);
    expect(out.responseText).not.toMatch(/included in the price|Trial:|confirm with the team/i);
  });
});

describe('brain0953 guards grand-total / negation sibling', () => {
  it('#10 2 jackets mila ke grand total €159.90 explicit free delivery', async () => {
    const out = await ask('2 denim jacket lun to delivery mila ke total kitna hoga?', FASH_KB, FASH);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/grand total|delivery samet|mila ke/i);
  });
  it('#13 3 cables samet grand total US$36.98', async () => {
    const out = await ask('3 USB-C cable lun to delivery samet grand total kitna hoga?', ELEC_KB, ELEC);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/36\.98/);
  });
  it('#26 4 pizza samet grand total €62 explicit', async () => {
    const out = await ask('4 pepperoni pizza lun to delivery samet grand total kitna hoga?', REST_KB, REST);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/62\.00|€62/);
    expect(out.responseText).toMatch(/grand total|delivery samet/i);
  });
  it('#9 negation jacket->linen shirt, no cotton sibling/konsa', async () => {
    const out = await ask('mujhe denim jacket nahi chahiye, linen shirt ki price aur delivery time batao?', FASH_KB, FASH);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).not.toMatch(/19\.95/);
    expect(out.responseText).not.toMatch(/konsa wala/i);
  });
});
