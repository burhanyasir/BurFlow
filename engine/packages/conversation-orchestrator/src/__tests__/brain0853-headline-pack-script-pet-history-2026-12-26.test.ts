import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

/**
 * Brain0853 (08:53 PKT 2026-12-26 live probe + visual, PR #230
 * 709ea4c, base 7494839c local stack):
 *  #7 WAG negation fountain->XL mat: headline A$89.95 beside
 *     own quoted record A$64.95 in one answer.
 *  #5 WAG 3 vests cheapest quoted 3 x A$59.95 = A$179.85,
 *     pack+single A$159.90 is cheapest.
 *  #8/#18/#24 Urdu-script hammock/walnut/session prices
 *     dropped; #14 Arabic headphones + #28 Arabic pizza
 *     already bind on the local stack (guards).
 *  #9 FASH shirt-vs-jacket compare asked "pet dog hai ya
 *     billi" — pet template on a fashion tenant.
 *  Visual: homepage widget with restored poisoned history
 *     (Growth $99/Pro $249/Advanced $449/Enterprise $899)
 *     repeated the wrong ladder; deterministic listed-plan
 *     answers must override history. #3 Arabic Starter
 *     bound Free $0 locally, conversations facet dropped.
 * Partials: #6 exchange vest->harness bind, #13 negation
 * sibling dump + "konsa wala", #25 label-noise tail.
 * Typed/class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
].join('\n\n');
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Refund policy] Refund policy — WagBreeze Australia Refund policy Wrong-size exchange If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
].join('\n\n');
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

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const FASH_KB = `[DEMO Maison Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping costs EUR 4.95 flat per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const FURN_KB = `[DEMO Oakline Test Furniture Store] DEMO test store. Furniture, prices in pounds sterling, located in London, United Kingdom.

[Walnut Dining Table] Product: Walnut Dining Table
Price: GBP 429.00
Variant: Default | Price: GBP 429.00 | Availability: In stock

[Oak Dining Table] Product: Oak Dining Table
Price: GBP 349.00
Variant: Default | Price: GBP 349.00 | Availability: In stock

[Shipping policy] Delivery within the United Kingdom costs GBP 29 flat per order. Delivery is free on orders over GBP 500.`;
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
].join('\n\n');
const REST_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Tiramisu] Dish: Tiramisu
Price: EUR 6.50
Details: Espresso-soaked ladyfingers with mascarpone.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const FASH: any = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion', industry: 'Fashion store' };
const FURN: any = { companyName: 'DEMO Oakline Test Furniture Store', businessType: 'furniture', industry: 'Furniture store' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const POISON = [{ message: 'pricing?', response: 'Our plans are: Free $0/month, Starter $29/month, Growth $99/month, Pro $249/month, Advanced $449/month, Enterprise $899/month.', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }];

describe('brain0853 #7 headline price equals bound record price', () => {
  it('exact ask full path: XL mat A$64.95, never A$89.95', async () => {
    const out = await ask('mujhe cat water fountain nahi chahiye, XL pet cooling mat ki price batao?', WAG_KB, WAG);
    console.log('H1 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/89\.95/);
  });
  it('completer: wrong RU headline A$89.95 beside bound record is corrected, not appended beside', () => {
    const res = compoundTwoQuestionCompletion(
      'mujhe cat water fountain nahi chahiye, XL pet cooling mat ki price batao?',
      WAG_KB, 'roman-urdu' as any,
      'XL Pet Cooling Mat ki listed price A$89.95 hai.');
    console.log('H2 =>', JSON.stringify(res));
    const finalText = res?.replace || `XL Pet Cooling Mat ki listed price A$89.95 hai. ${res?.append || ''}`;
    expect(finalText).toMatch(/64\.95/);
    expect(finalText).not.toMatch(/89\.95/);
  });
  it('completer: wrong EN headline corrected to bound record', () => {
    const res = compoundTwoQuestionCompletion(
      'I do not want the cat water fountain, what is the price of the XL pet cooling mat?',
      WAG_KB, 'english' as any,
      'The XL Pet Cooling Mat is listed at A$89.95.');
    console.log('H3 =>', JSON.stringify(res));
    const finalText = res?.replace || `The XL Pet Cooling Mat is listed at A$89.95. ${res?.append || ''}`;
    expect(finalText).toMatch(/64\.95/);
    expect(finalText).not.toMatch(/89\.95/);
  });
  it('guard completer: correct headline A$64.95 untouched, no duplicate quote', () => {
    const res = compoundTwoQuestionCompletion(
      'mujhe cat water fountain nahi chahiye, XL pet cooling mat ki price batao?',
      WAG_KB, 'roman-urdu' as any,
      'XL Pet Cooling Mat ki listed price A$64.95 hai.');
    console.log('H4 =>', JSON.stringify(res));
    expect(res?.replace || '').not.toMatch(/89\.95/);
    expect(res?.append || '').not.toMatch(/Product: XL Pet Cooling Mat/);
  });
});

describe('brain0853 #5 pack+single cheapest composition', () => {
  it('exact 3 vests cheapest: 2-pack + single = A$159.90, never A$179.85', async () => {
    const out = await ask('mujhe 3 cooling vest chahiye, delivery samet sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
    expect(out.responseText).toMatch(/free shipping|shipping free/i);
  });
  it('variant 7 vests: 3 packs + single = A$359.80', async () => {
    const out = await ask('7 cooling vest ka sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/359\.80/);
    expect(out.responseText).not.toMatch(/419\.65/);
  });
  it('variant EN 3 vests cheapest total including delivery', async () => {
    const out = await ask('I need 3 cooling vests, what is the cheapest total including delivery?', WAG_KB, WAG);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
});

describe('brain0853 script nouns bind listed prices', () => {
  it('exact #8 Urdu-script hammock+delivery: A$79.95 + free shipping', async () => {
    const out = await ask('ڈاگ کار ہیمک کی قیمت کتنی ہے اور ڈیلیوری مفت ہے کیا؟', WAG_KB, WAG);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('exact #18 Urdu-script walnut table: £429', async () => {
    const out = await ask('والنٹ ڈائننگ ٹیبل کی قیمت کتنی ہے؟', FURN_KB, FURN);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/429/);
    expect(out.responseText).not.toMatch(/درج نہیں|listed nahi|not listed/i);
  });
  it('exact #24 Urdu-script strategy session: US$150', async () => {
    const out = await ask('اسٹریٹجی کنسلٹیشن سیشن کی قیمت کتنی ہے؟', CONS_KB, CONS);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/درج نہیں|listed nahi|not listed/i);
  });
  it('guard #14 Arabic headphones US$89.99 (brain0753)', async () => {
    const out = await ask('كم سعر سماعات الرأس اللاسلكية؟', ELEC_KB, ELEC);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).not.toMatch(/149\.99/);
  });
  it('guard #28 Arabic pepperoni pizza €15.50 (brain0653)', async () => {
    const out = await ask('كم سعر بيتزا البيبروني؟', REST_KB, REST);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
  });
  it('variant Urdu-script pepperoni pizza €15.50', async () => {
    const out = await ask('پیپرونی پیزا کی قیمت کتنی ہے؟', REST_KB, REST);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
  });
  it('variant Arabic strategy session US$150', async () => {
    const out = await ask('كم سعر جلسة الاستشارة الاستراتيجية؟', CONS_KB, CONS);
    console.log('S7 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
  });
  it('variant Urdu-script oak table £349, never walnut £429', async () => {
    const out = await ask('اوک ڈائننگ ٹیبل کی قیمت کتنی ہے؟', FURN_KB, FURN);
    console.log('S8 =>', out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).not.toMatch(/429/);
  });
});

describe('brain0853 #9 compare template never assumes pet vertical', () => {
  it('exact FASH shirt-vs-jacket: prices, no pet wording', async () => {
    const out = await ask('linen shirt aur denim jacket mein se sardi ke liye konsa zyada garam rahega, dono ki price bhi batao?', FASH_KB, FASH);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/pet|dog hai ya billi/i);
  });
  it('variant EN fashion compare: no pet wording', async () => {
    const out = await ask('which is better for winter, the linen shirt or the denim jacket?', FASH_KB, FASH);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/\bpet\b/i);
  });
  it('guard WAG vest-vs-mat compare keeps pet wording', async () => {
    const out = await ask('cooling vest aur cooling mat mein se konsa behtar rahega?', WAG_KB, WAG);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/pet/i);
  });
});

describe('brain0853 pricing history override + Arabic Starter facet', () => {
  it('exact #3 Arabic Starter fresh: $29 + 3,000 conversations, never $0 bind', async () => {
    const out = await ask('كم سعر خطة ستارتر وكم محادثة تشمل؟', HOME_KB, HOME);
    console.log('V1 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/3,?000/);
    expect(out.responseText).not.toMatch(/\$0\.00/);
  });
  it('visual chip poisoned history: listed ladder, never Growth/$249/$449/$899', async () => {
    const out = await ask('What are your pricing plans?', HOME_KB, HOME, POISON);
    console.log('V2 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro \$49/);
    expect(out.responseText).toMatch(/Advanced \$99/);
    expect(out.responseText).not.toMatch(/Growth|249|449|899/);
  });
  it('visual Arabic typed poisoned history: Starter $29 + 3,000, no wrong ladder', async () => {
    const out = await ask('كم سعر خطة ستارتر وكم محادثة تشمل؟', HOME_KB, HOME, POISON);
    console.log('V3 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/3,?000/);
    expect(out.responseText).not.toMatch(/Growth|249|449|899/);
  });
  it('visual compare poisoned history: Pro $49 vs Advanced $99 exact', async () => {
    const out = await ask('Pro aur Advanced plan mein asal farq kya hai, choti shop ke liye konsa plan behtar rahega?', HOME_KB, HOME, POISON);
    console.log('V4 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/99/);
    expect(out.responseText).not.toMatch(/249|449|not fully confident/i);
  });
});

describe('brain0853 partials #6/#13/#25', () => {
  it('#6 exchange: 30-day exchange, never harness bind/price', async () => {
    const out = await ask('agar vest ka size ghalat aa jaye to exchange kaise hoga, kitne din ke andar kar sakta hun?', WAG_KB, WAG);
    console.log('X1 =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).not.toMatch(/Harness/i);
  });
  it('#13 negation cable->headphones: US$89.99 only, no sibling, no konsa wala', async () => {
    const out = await ask('mujhe USB-C cable nahi chahiye, sirf wireless headphones ki price aur delivery charge batao?', ELEC_KB, ELEC);
    console.log('X2 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).not.toMatch(/149\.99/);
    expect(out.responseText).not.toMatch(/konsa wala/i);
    expect(out.responseText).toMatch(/6\.99|100/);
  });
  it('#25 pizza-vs-tiramisu: prices + sasta, no label-noise tail', async () => {
    const out = await ask('pepperoni pizza aur tiramisu mein konsa sasta hai, dono ki price batao?', REST_KB, REST);
    console.log('X3 =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
    expect(out.responseText).toMatch(/6\.50/);
    expect(out.responseText).not.toMatch(/sasta ki tafseel/i);
  });
});
