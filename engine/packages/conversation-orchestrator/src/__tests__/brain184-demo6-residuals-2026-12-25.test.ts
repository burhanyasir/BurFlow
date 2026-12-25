import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { analyzeFreeShipping, freeShippingSentence } from '../advanced-sales';

/**
 * Brain184 (demo-tenants-6 report 2026-12-25, residuals after
 * Brain179/180/182): asal dentist/consultant/restaurant KB shapes
 * (Service:/Dish: blocks, EUR-code delivery policy) par verify:
 * 1. Restaurant delivery typed par sirf "free on orders over
 *    EUR 30", asal charge EUR 2.95 chhod diya; chip par
 *    charge+threshold sahi lekin akhir mein "Shipping details
 *    are not listed" contradiction. EUR code + € symbol dono.
 * 2. EU nouns naye verticals: ES "limpieza dental" (Teeth
 *    Cleaning GBP 65, Service: shape — Brain179 clinic fixture
 *    Product: shape tha), ES "pizza margarita" (EUR 12.50,
 *    Dish: shape), FR "consultation stratégique" (USD 150).
 * 3. Consultant services list raw "Service:" prefix + booking
 *    policy dump.
 * Fashion/WagBreeze guards: purani binding/free-shipping na toote.
 */
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[White Filling] Service: White Filling\nPrice: GBP 120.00\nDetails: Tooth-coloured composite filling, price per tooth.',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
  '[Implant Consultation] Service: Implant Consultation\nPrice: GBP 75.00\nDetails: Assessment and treatment plan for dental implants.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time. Please arrive 10 minutes early.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot. If you have difficulty breathing or swelling that is spreading, go to A&E or call emergency services immediately.',
].join('\n\n');
const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Operations Review] Service: Operations Review\nPrice: USD 899.00\nDetails: Two week review of business operations and processes with recommendations.',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200.00\nDetails: Four consultation hours per month plus email support, billed monthly.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50\nDetails: Tomato, mozzarella and pepperoni.',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14.00\nDetails: Pasta with tomato and garlic sauce, vegetarian.',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9.00\nDetails: Romaine lettuce, parmesan and croutons.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Table reservations can be requested through this chat; our team confirms the reservation. Groups of more than 8 people should book at least one day ahead.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');
// Same delivery policy, € symbol shape.
const RESTAURANT_KB_EURO = RESTAURANT_KB.replace(
  'Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30.',
  'Delivery within Berlin costs €2.95 per order. Delivery is free on orders over €30.',
);
// Mixed shapes: € charge + EUR threshold, EUR charge + € threshold.
const RESTAURANT_KB_MIX1 = RESTAURANT_KB.replace('costs EUR 2.95', 'costs €2.95');
const RESTAURANT_KB_MIX2 = RESTAURANT_KB.replace('over EUR 30', 'over €30');
const FASHION_KB = [
  '[DEMO Modehaus Test Fashion Store] Demo store, not a real shop. Europe shipping EUR 4.95, free over EUR 75. Size exchange within 30 days.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: Default | Price: EUR 149.95',
].join('\n\n');
const WAGBREEZE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
const FASHION: any = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;
function expectNoUnconditionalFree(text: string) {
  for (const sentence of text.split(/(?<=[.!])\s+/)) {
    if (/free (shipping|delivery|postage)|shipping is free|delivery is free/i.test(sentence)) {
      expect(sentence, `unconditional free claim: "${sentence}"`)
        .toMatch(/over|above|orders? of|minimum|eligible|qualifying/i);
    }
  }
}

describe('brain184 restaurant delivery: charge + threshold, chip and typed', () => {
  for (const [kbName, kb] of [
    ['EUR code', RESTAURANT_KB], ['euro symbol', RESTAURANT_KB_EURO],
    ['mixed € charge', RESTAURANT_KB_MIX1], ['mixed € threshold', RESTAURANT_KB_MIX2],
  ] as const) {
    it(`${kbName} unit: analyzeFreeShipping conditional 2.95/30`, () => {
      const fact = analyzeFreeShipping(kb);
      expect(fact.kind).toBe('conditional');
      expect(fact.charge).toMatch(/2\.95/);
      expect(fact.threshold).toMatch(/30/);
      const sentence = freeShippingSentence(fact) || '';
      expect(sentence).toMatch(/2\.95/);
      expect(sentence).toMatch(/30/);
      expectNoUnconditionalFree(sentence);
    });
    for (const msg of ['Do you deliver?', 'what is the delivery charge?', 'How much is delivery?', 'Is delivery free?', 'delivery cost?']) {
      it(`${kbName}: "${msg}" -> 2.95 + free over 30, no contradiction`, async () => {
        const out = await ask(msg, kb, RESTAURANT);
        console.log(`REST ${kbName} "${msg}" =>`, out.responseText);
        expect(out.responseText).toMatch(/2\.95/);
        expect(out.responseText).toMatch(/30/);
        expect(out.responseText).not.toMatch(/not listed/i);
        expectNoUnconditionalFree(out.responseText);
      });
    }
  }
  it('combined time+fee ask keeps 30-45 + 2.95 + threshold', async () => {
    const out = await ask('How long does delivery take and what is the delivery fee?', RESTAURANT_KB, RESTAURANT);
    console.log('REST time+fee =>', out.responseText);
    expect(out.responseText).toMatch(/30\s*-\s*45/);
    expect(out.responseText).toMatch(/2\.95/);
    expect(out.responseText).toMatch(/over EUR 30|over €30/);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('delivery time ask keeps charge + 30-45 minutes', async () => {
    const out = await ask('How long does delivery take?', RESTAURANT_KB, RESTAURANT);
    console.log('REST time =>', out.responseText);
    expect(out.responseText).toMatch(/30\s*-\s*45/);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
});

describe('brain184 EU nouns on new verticals (Service:/Dish: shapes)', () => {
  it('es limpieza dental -> Teeth Cleaning GBP 65, Spanish reply', async () => {
    const out = await ask('¿Cuánto cuesta una limpieza dental?', DENTIST_KB, DENTIST);
    console.log('ES-LIMPIEZA =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(/45|299|450/);
    expect(out.responseText).toMatch(/precio indicado/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es pizza margarita -> Margherita Pizza EUR 12.50, Spanish reply', async () => {
    const out = await ask('¿Cuánto cuesta la pizza margarita?', RESTAURANT_KB, RESTAURANT);
    console.log('ES-PIZZA =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).not.toMatch(/15\.50/);
    expect(out.responseText).toMatch(/precio indicado/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es bare pizza -> both pizzas + cual, no silent bind', async () => {
    const out = await ask('¿Cuánto cuesta la pizza?', RESTAURANT_KB, RESTAURANT);
    console.log('ES-PIZZA-AMB =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/15\.50/);
    expect(out.responseText).toMatch(/cuál/i);
  });
  it('es pizza de pepperoni -> Pepperoni EUR 15.50 only', async () => {
    const out = await ask('¿Cuánto cuesta la pizza de pepperoni?', RESTAURANT_KB, RESTAURANT);
    console.log('ES-PEP =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
    expect(out.responseText).not.toMatch(/12\.50/);
  });
  it('fr consultation stratégique -> Strategy Consultation USD 150, French reply', async () => {
    const out = await ask('Combien coûte une consultation stratégique ?', CONSULTANT_KB, CONSULTANT);
    console.log('FR-CONSULT =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/499|899|1200/);
    expect(out.responseText).toMatch(/prix indiqué/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es consulta de estrategia -> Strategy Consultation USD 150', async () => {
    const out = await ask('¿Cuánto cuesta una consulta de estrategia?', CONSULTANT_KB, CONSULTANT);
    console.log('ES-CONSULT =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/499|899/);
  });
  it('de Strategieberatung -> Strategy Consultation USD 150', async () => {
    const out = await ask('Was kostet eine Strategieberatung?', CONSULTANT_KB, CONSULTANT);
    console.log('DE-CONSULT =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/499|899/);
  });
  it('cross-leak: limpieza on restaurant declines, no GBP 65', async () => {
    const out = await ask('¿Cuánto cuesta una limpieza dental?', RESTAURANT_KB, RESTAURANT);
    console.log('X-LIMPIEZA =>', out.responseText);
    expect(out.responseText).not.toMatch(/65/);
    expect(out.responseText).toMatch(/No tengo ese precio/i);
  });
  it('cross-leak: pizza margarita on dentist declines, no 12.50', async () => {
    const out = await ask('¿Cuánto cuesta la pizza margarita?', DENTIST_KB, DENTIST);
    console.log('X-PIZZA =>', out.responseText);
    expect(out.responseText).not.toMatch(/12\.50/);
    expect(out.responseText).toMatch(/No tengo ese precio/i);
  });
  it('cross-leak: consultation stratégique on dentist no USD 150 strategy', async () => {
    const out = await ask('Combien coûte une consultation stratégique ?', DENTIST_KB, DENTIST);
    console.log('X-CONSULT =>', out.responseText);
    expect(out.responseText).not.toMatch(/150/);
    expect(out.responseText).not.toMatch(/Strategy/i);
    // Implant Consultation GBP 75 is a different service — the
    // strategy qualifier matches nothing here, so decline in
    // French instead of silently binding the sole consultation.
    expect(out.responseText).not.toMatch(/75/);
    expect(out.responseText).toMatch(/Je n'ai pas ce prix/i);
  });
});

describe('brain184 consultant services list clean', () => {
  for (const msg of ['What services do you offer?', 'what services do you offer?']) {
    it(`"${msg}" -> services + prices, no Service: prefix, no policy dump`, async () => {
      const out = await ask(msg, CONSULTANT_KB, CONSULTANT);
      console.log(`SERVICES "${msg}" =>`, out.responseText);
      expect(out.responseText).toMatch(/Strategy Consultation/);
      expect(out.responseText).toMatch(/150/);
      expect(out.responseText).toMatch(/Marketing Audit/);
      expect(out.responseText).not.toMatch(/Service:/);
      expect(out.responseText).not.toMatch(/24 hours notice|Payment is by invoice|reschedule/i);
    });
  }
});

describe('brain184 fashion/WagBreeze guards', () => {
  it('es chaqueta vaquera still Denim EUR 79.95', async () => {
    const out = await ask('¿Cuánto cuesta la chaqueta vaquera?', FASHION_KB, FASHION);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/149\.95/);
  });
  it('wagbreeze shipping asal free, no invented charge', async () => {
    const out = await ask('How much is shipping?', WAGBREEZE_KB, STORE);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/2\.95|4\.95/);
  });
  it('dentist EN checkup still GBP 45', async () => {
    const out = await ask('How much is a dental checkup?', DENTIST_KB, DENTIST);
    console.log('DENT-EN =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
  });
  it('restaurant EN margherita still EUR 12.50', async () => {
    const out = await ask('How much is the margherita pizza?', RESTAURANT_KB, RESTAURANT);
    console.log('REST-EN =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
  });
});
