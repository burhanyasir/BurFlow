import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0753 (07:53 PKT 2026-12-26 live probe, PR #230 709ea4c,
 * base ff8edf91 local stack):
 *  #1 HOME annual Starter quoted 12 x $29 = $348 though
 *     $278/year is listed; saving never computed.
 *  #5 WAG 4 vests cheapest quoted 4 x A$59.95 = A$239.80
 *     though 2 x 2-pack A$99.95 = A$199.90 is listed.
 *  #6 WAG negation hammock bound Cat Window Hammock A$44.95
 *     first (+ questionable A$84.95) for Dog Car Hammock ask.
 *  #8 WAG Arabic vest bound Dog Cooling Vest Harness A$79.95,
 *     vest A$59.95 never given.
 *  #13 ELEC free bag/mouse premise: laptop price answered
 *     with Laptop Stand US$39.99 (no laptop listed).
 *  #4/#14/#22/#28 Urdu/Arabic script nouns (Pro plan,
 *     headphones, dental cleaning تنظيف, tiramisu) dropped
 *     listed prices.
 *  #3 HOME Advanced unlimited+domain premise half-standing
 *     (25,000 limit dropped). #24 CONS free-month/unlimited
 *     premise generic-declined, US$150 never anchored.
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
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm.',
].join('\n\n');
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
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
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable/i;

describe('brain0753 #1 annual period price, never 12x monthly', () => {
  it('exact HOME annual Starter: $278/year + $70 saving, never $348 as total', async () => {
    const out = await ask('Starter plan saal bhar ke liye ek saath pay karun to total kitna hoga, monthly pay karne se kitna bachega?', HOME_KB, HOME);
    console.log('A1 =>', out.responseText);
    expect(out.responseText).toMatch(/278/);
    expect(out.responseText).toMatch(/\b70\b/);
    expect(out.responseText).not.toMatch(/348[^\n]{0,30}(bane|hoga|total)/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN annual Pro: $470/year + $118 saving', async () => {
    const out = await ask('if I pay for the Pro plan yearly in one payment, what is the total and how much do I save versus monthly?', HOME_KB, HOME);
    console.log('A2 =>', out.responseText);
    expect(out.responseText).toMatch(/470/);
    expect(out.responseText).toMatch(/118/);
  });
  it('variant Roman annual Advanced: $950/year', async () => {
    const out = await ask('Advanced plan ka salana rate kya hai, saal ka ek saath kitna lagega?', HOME_KB, HOME);
    console.log('A3 =>', out.responseText);
    expect(out.responseText).toMatch(/950/);
    expect(out.responseText).not.toMatch(/1,?188/);
  });
  it('guard monthly Starter still $29, no yearly leak', async () => {
    const out = await ask('Starter plan ki monthly price kya hai?', HOME_KB, HOME);
    console.log('A4 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/278/);
  });
});

describe('brain0753 #5 pack-combo cheapest total', () => {
  it('exact WAG 4 vests cheapest: 2 x 2-pack = A$199.90, never A$239.80 total', async () => {
    const out = await ask('mujhe 4 cooling vest chahiye, total kitna hoga delivery samet, sab se sasta tareeqa batao?', WAG_KB, WAG);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/239\.80/);
    expect(out.responseText).toMatch(/free shipping|shipping free/i);
  });
  it('variant EN 4 vests cheapest total', async () => {
    const out = await ask('I need 4 cooling vests, what is the cheapest total including delivery?', WAG_KB, WAG);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/239\.80/);
  });
  it('variant 5 vests: 2 packs + 1 single = A$259.85', async () => {
    const out = await ask('5 cooling vest ka sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).not.toMatch(/299\.75/);
  });
  it('variant 6 vests: 3 packs = A$299.85', async () => {
    const out = await ask('6 cooling vest lun to total kitna hoga?', WAG_KB, WAG);
    console.log('P4 =>', out.responseText);
    expect(out.responseText).toMatch(/299\.85/);
    expect(out.responseText).not.toMatch(/359\.70/);
  });
  it('guard 2 vests still pack A$99.95', async () => {
    const out = await ask('two vests, whats the total?', WAG_KB, WAG);
    console.log('P5 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('guard 4 mats no pack invented: 4 x A$64.95 = A$259.80', async () => {
    const out = await ask('4 cooling mats, total please?', WAG_KB, WAG);
    console.log('P6 =>', out.responseText);
    expect(out.responseText).toMatch(/259\.80/);
  });
});

describe('brain0753 #6/#8/#13 negation + sibling bind', () => {
  it('exact WAG negation hammock: Dog Car Hammock A$79.95, never Cat A$44.95/A$84.95', async () => {
    const out = await ask('mujhe cooling vest nahi chahiye, dog car hammock ki price batao aur ye kis size ki car mein fit hota hai?', WAG_KB, WAG);
    console.log('N1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95|84\.95/);
    expect(out.responseText).not.toMatch(/Cat Window/i);
  });
  it('variant cat wala nahi, dog car hammock', async () => {
    const out = await ask('cat wala nahi chahiye, dog car hammock ki price batao', WAG_KB, WAG);
    console.log('N2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/Cat Window/i);
  });
  it('variant EN not the cat hammock, the dog car hammock price', async () => {
    const out = await ask('not the cat window hammock, what is the price of the dog car hammock?', WAG_KB, WAG);
    console.log('N3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('exact WAG Arabic vest+shipping: vest A$59.95 not harness A$79.95', async () => {
    const out = await ask('كم سعر سترة تبريد الكلب وهل الشحن مجاني؟', WAG_KB, WAG);
    console.log('N4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/Harness/i);
  });
  it('guard EN vest price A$59.95', async () => {
    const out = await ask('how much is the dog cooling vest?', WAG_KB, WAG);
    console.log('N5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('guard harness ask still binds harness A$79.95', async () => {
    const out = await ask('dog cooling vest harness ki price kya hai?', WAG_KB, WAG);
    console.log('N6 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('exact ELEC free bag/mouse premise: no Laptop Stand price as laptop price', async () => {
    const out = await ask('suna hai laptop ke saath free bag aur free mouse milta hai, ye sahi hai kya aur laptop ki price kitni hai?', ELEC_KB, ELEC);
    console.log('N7 =>', out.responseText);
    expect(out.responseText).not.toMatch(/39\.99/);
    expect(out.responseText).not.toMatch(/Laptop Stand ki price/i);
    expect(out.responseText).toMatch(/free|muft/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi hai/i);
  });
  it('variant EN free mouse with laptop, laptop price', async () => {
    const out = await ask('I heard a free bag and free mouse come with the laptop, is that right and what is the laptop price?', ELEC_KB, ELEC);
    console.log('N8 =>', out.responseText);
    expect(out.responseText).not.toMatch(/39\.99/);
  });
  it('guard laptop stand ask still US$39.99', async () => {
    const out = await ask('laptop stand ki price kya hai?', ELEC_KB, ELEC);
    console.log('N9 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.99/);
  });
});

describe('brain0753 #4/#14/#22/#28 script nouns bind listed prices', () => {
  it('exact HOME Urdu-script Pro: $49 + 10,000 conversations', async () => {
    const out = await ask('پرو پلان کی قیمت کتنی ہے اور اس میں کتنی گفتگو شامل ہے؟', HOME_KB, HOME);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('exact ELEC Urdu-script headphones: US$89.99', async () => {
    const out = await ask('وائرلیس ہیڈفون کی قیمت کتنی ہے؟', ELEC_KB, ELEC);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
  });
  it('exact DENT Arabic cleaning: £65', async () => {
    const out = await ask('كم سعر تنظيف الأسنان؟', DENT_KB, DENT);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(/not listed|غير مدرج|لا تتوفر/i);
  });
  it('exact REST Urdu-script tiramisu+delivery: €6.50 + shipping', async () => {
    const out = await ask('تیرامیسو کی قیمت کتنی ہے اور ڈیلیوری چارج کتنا ہے؟', REST_KB, REST);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/6\.50/);
    expect(out.responseText).toMatch(/2\.95|30/);
  });
  it('variant Arabic headphones price', async () => {
    const out = await ask('كم سعر سماعات الرأس اللاسلكية؟', ELEC_KB, ELEC);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
  });
  it('variant Urdu-script dental cleaning guard £65', async () => {
    const out = await ask('دانتوں کی صفائی کی قیمت کتنی ہے؟', DENT_KB, DENT);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
  });
});

describe('brain0753 #3/#24 unlimited/wrong-premise facets', () => {
  it('exact HOME Advanced unlimited+domain: 25,000 limit + domain not listed', async () => {
    const out = await ask('suna hai Advanced plan mein unlimited conversations hain aur custom domain bhi free milta hai, ye sahi hai kya?', HOME_KB, HOME);
    console.log('U1 =>', out.responseText);
    expect(out.responseText).toMatch(/25,?000/);
    expect(out.responseText).toMatch(/domain/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi hai/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN Advanced unlimited conversations?', async () => {
    const out = await ask('does the Advanced plan include unlimited conversations?', HOME_KB, HOME);
    console.log('U2 =>', out.responseText);
    expect(out.responseText).toMatch(/25,?000/);
  });
  it('exact CONS free-month/unlimited: corrected + US$150 anchored', async () => {
    const out = await ask('suna hai pehla mahina bilkul free hai aur us mein unlimited sessions milte hain, ye sahi hai kya?', CONS_KB, CONS);
    console.log('U3 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi hai/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN first month free unlimited sessions?', async () => {
    const out = await ask('is the first month completely free with unlimited sessions?', CONS_KB, CONS);
    console.log('U4 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
