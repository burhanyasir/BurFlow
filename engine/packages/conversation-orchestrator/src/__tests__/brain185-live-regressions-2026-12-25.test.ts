import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { parseShippingScope } from '../advanced-sales';

/**
 * Brain185 (live probe 12:46 PKT 2026-12-25, PR223 live):
 * 1. REGRESSION WagBreeze chip "Do you ship to Australia?" ->
 *    "shipping is listed only for Estimated delivery addresses":
 *    Brain180 place-first scope parse ne timing phrase
 *    "Estimated delivery" ko shipping scope samajh liya, halanke
 *    asal scope Australia + free shipping hai. Timing words
 *    (estimated/dispatch/delivery time) scope nahi ban sakte;
 *    asal place scope wapas aaye. Fashion/Electronics conditional
 *    scope (Europe/US + charge + threshold) na toote.
 * 2. French "Quel est le prix du clavier mécanique ?" electronics
 *    par decline, jabke Brain182 test "Combien coûte le clavier
 *    mécanique ?" chhoti fixture par pass tha. Fixture yahan asal
 *    demo-stores script KB hai (7 products, Availability lines,
 *    shipping+warranty policy blocks) aur asal live wording.
 * 3. French "consultation stratégique prix ?" consultant par
 *    English decline: Brain184 test "Combien coûte une
 *    consultation stratégique ?" tha; bare telegraphic "prix ?"
 *    (bina "quel est le"/"combien coûte") EU price pattern mein
 *    hi nahi tha. Asal demo-tenants script KB fixture hai.
 */
const WAGBREEZE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nEstimated delivery is 5-7 business days.',
  '[Shipping policy] Estimated delivery time is 5-7 business days. Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
// Timing sentence AFTER the policy sentence (order must not matter).
const WAGBREEZE_KB2 = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Estimated dispatch is 1-3 business days. Estimated delivery is 5-7 business days.',
].join('\n\n');
// Exact demo-stores script KB (VoltEdge electronics).
const ELECTRONICS_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones
Price: USD 149.99
Variant: Black | Price: USD 149.99 | Availability: In stock

[Bluetooth Speaker] Product: Bluetooth Speaker
Price: USD 49.99
Variant: Default | Price: USD 49.99 | Availability: In stock

[Smart Speaker] Product: Smart Speaker
Price: USD 79.99
Variant: Default | Price: USD 79.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock
Variant: 3-Pack | Price: USD 29.99 | Availability: In stock

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
// Exact demo-stores script KB (Modehaus fashion).
const FASHION_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Leather Jacket] Product: Leather Jacket
Price: EUR 149.95
Variant: M | Price: EUR 149.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
// Exact demo-tenants script KB (NorthPeak consultant).
const CONSULTANT_KB = `[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant, written summary included.

[Discovery Call] Service: Discovery Call
Price: USD 0.00
Details: Free 30 minute introductory call to understand your goals, no obligation.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels with a written action plan, delivered in 7 days.

[Operations Review] Service: Operations Review
Price: USD 899.00
Details: Two week review of business operations and processes with recommendations.

[Monthly Advisory] Service: Monthly Advisory
Price: USD 1200.00
Details: Four consultation hours per month plus email support, billed monthly.

[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.`;

// Free line carries no scope; scope sits in the neighbouring
// "We ship to Australia only" sentence, timing sentence first —
// live chip garble was "Free shipping is listed for Estimated
// only" / "only for Estimated delivery addresses" (same root).
const WAGBREEZE_KB3 = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nEstimated delivery is 5-7 business days.',
  '[Shipping policy] Estimated delivery time is 5-7 business days. Shipping is free. We ship to Australia only. Orders dispatched within 1-3 business days.',
].join('\n\n');
// Asal live KB chunk shape: knowledge upload normalizer
// (ContentNormalizer.buildSections) blank lines DROP kar deta
// hai, section content single-newline lines join hota hai, phir
// chunk dump "[filename] <lines>" shape mein brain ko milta hai.
// Blank-line block split par sirf pehla Product:/Service: dikhta
// tha — Mechanical Keyboard (7th product) invisible, decline.
const liveShape = (kb: string, label: string) =>
  `[${label}] ` + kb.split('\n').filter((l) => l.trim()).join('\n');
const ELECTRONICS_LIVE = liveShape(ELECTRONICS_KB, 'demo-store-catalogue.txt');
const FASHION_LIVE = liveShape(FASHION_KB, 'demo-store-catalogue.txt');
const CONSULTANT_LIVE = liveShape(CONSULTANT_KB, 'demo-catalogue.txt');
const DENTIST_KB = `[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.

[Dental Checkup] Service: Dental Checkup
Price: GBP 45.00
Details: Full examination with X-rays if needed, 30 minutes.

[Teeth Cleaning] Service: Teeth Cleaning
Price: GBP 65.00
Details: Scale and polish with the hygienist, 45 minutes.

[Teeth Whitening] Service: Teeth Whitening
Price: GBP 299.00
Details: In-chair whitening, one session.

[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm.`;
const RESTAURANT_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant for BurFlow evaluation. This is a demo restaurant, not a real place. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const DENTIST_LIVE = liveShape(DENTIST_KB, 'demo-catalogue.txt');
const RESTAURANT_LIVE = liveShape(RESTAURANT_KB, 'demo-catalogue.txt');

const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const ELECTRONICS: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const FASHION: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
const CONSULTANT: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const DENTIST: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const RESTAURANT: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const EN_DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess|don't have .* listed here/i;
function expectNoUnconditionalFree(text: string) {
  for (const sentence of text.split(/(?<=[.!])\s+/)) {
    if (/free (shipping|delivery|postage)|shipping is free|delivery is free/i.test(sentence)) {
      expect(sentence, `unconditional free claim: "${sentence}"`)
        .toMatch(/over|above|orders? of|minimum|eligible|qualifying/i);
    }
  }
}

describe('brain185 unit: timing words are never a shipping scope', () => {
  for (const line of [
    'Estimated delivery is 5-7 business days.',
    'Estimated delivery time is 5-7 business days.',
    'Estimated shipping time is 5-7 business days.',
    'Estimated dispatch is 1-3 business days.',
    'Dispatch delivery is 1-3 business days.',
    'Expected delivery is 5-7 business days.',
    'Standard delivery takes 3-5 business days.',
    'Express shipping takes 1-2 business days.',
    'Tracked delivery is available.',
    'Delivery time is 5-7 business days.',
  ]) {
    it(`"${line}" -> no scope`, () => {
      expect(parseShippingScope(line)).toBeUndefined();
    });
  }
  it('timing + real place in one line -> real place wins', () => {
    expect(parseShippingScope('Estimated delivery to Australia takes 5-7 days.')).toBe('Australia');
    expect(parseShippingScope('Estimated delivery. Europe shipping EUR 4.95, free over EUR 75.')).toBe('Europe');
    expect(parseShippingScope('Estimated delivery time: shipping in Australia is free.')).toBe('Australia');
    expect(parseShippingScope('Estimated delivery — free shipping Australia-wide.')).toBe('Australia');
  });
  it('real place-first scopes still parse', () => {
    expect(parseShippingScope('UK delivery is GBP 29.')).toBe('UK');
    expect(parseShippingScope('Europe shipping EUR 4.95, free over EUR 75.')).toBe('Europe');
    expect(parseShippingScope('New Zealand shipping is NZD 9.95.')).toBe('New Zealand');
    expect(parseShippingScope('Free shipping Australia-wide.')).toBe('Australia');
    expect(parseShippingScope('Shipping within Europe costs EUR 4.95 per order.')).toBe('Europe');
    expect(parseShippingScope('Shipping within the United States costs USD 6.99 flat per order.')).toBe('United States');
  });
});

describe('brain185 WagBreeze chip regression: Australia scope + free', () => {
  for (const [kbName, kb] of [['timing first', WAGBREEZE_KB], ['timing after', WAGBREEZE_KB2], ['scope neighbour', WAGBREEZE_KB3]] as const) {
    for (const msg of ['Do you ship to Australia?', 'How much is shipping?', 'Is shipping free?']) {
      it(`${kbName}: "${msg}" -> yes Australia + free, no Estimated scope`, async () => {
        const out = await ask(msg, kb, STORE);
        console.log(`WAG185 ${kbName} "${msg}" =>`, out.responseText);
        expect(out.responseText).toMatch(/free/i);
        expect(out.responseText).not.toMatch(/Estimated delivery addresses|only for Estimated|listed for Estimated/i);
        expect(out.responseText).not.toMatch(/don't have delivery to Australia/i);
      });
    }
    it(`${kbName}: outside ask names Australia scope, not Estimated`, async () => {
      const out = await ask('Do you ship internationally?', kb, STORE);
      console.log(`WAG185 ${kbName} intl =>`, out.responseText);
      expect(out.responseText).toMatch(/Australia/);
      expect(out.responseText).not.toMatch(/Estimated delivery addresses|outside Estimated/i);
    });
  }
});

describe('brain185 conditional scope guards (exact script KBs)', () => {
  it('fashion "Do you ship to Europe?" -> EUR 4.95 + free over EUR 75', async () => {
    const out = await ask('Do you ship to Europe?', FASHION_KB, FASHION);
    console.log('FASH185 =>', out.responseText);
    expect(out.responseText).toMatch(/4\.95/);
    expect(out.responseText).toMatch(/75/);
    expect(out.responseText).not.toMatch(/don't have delivery to Europe/i);
    expectNoUnconditionalFree(out.responseText);
  });
  it('electronics "Do you ship to the US?" -> USD 6.99 + free over USD 100', async () => {
    const out = await ask('Do you ship to the US?', ELECTRONICS_KB, ELECTRONICS);
    console.log('ELEC185 ship =>', out.responseText);
    expect(out.responseText).toMatch(/6\.99/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(/don't have delivery to (the )?US/i);
    expectNoUnconditionalFree(out.responseText);
  });
  it('fashion outside scope still honest (Australia not Europe)', async () => {
    const out = await ask('Do you ship to Australia?', FASHION_KB, FASHION);
    console.log('FASH185 outside =>', out.responseText);
    expect(out.responseText).toMatch(/Europe/);
    expectNoUnconditionalFree(out.responseText);
  });
});

describe('brain185 fr clavier: exact live wording + exact script KB', () => {
  it('"Quel est le prix du clavier mécanique ?" -> USD 119.99 French', async () => {
    const out = await ask('Quel est le prix du clavier mécanique ?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('FR-CLAVIER185 =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/prix indiqué/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('"Combien coûte le clavier mécanique ?" still binds', async () => {
    const out = await ask('Combien coûte le clavier mécanique ?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('FR-CLAVIER185b =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('telegraphic "clavier mécanique prix ?" -> USD 119.99 French', async () => {
    const out = await ask('clavier mécanique prix ?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('FR-CLAVIER185c =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).toMatch(/prix indiqué/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('cross-leak: clavier on fashion KB, no 119.99', async () => {
    const out = await ask('Quel est le prix du clavier mécanique ?', FASHION_LIVE, FASHION);
    console.log('FR-CLAVIER185 leak =>', out.responseText);
    expect(out.responseText).not.toMatch(/119\.99/);
  });
});

describe('brain185 live chunk shape: later siblings visible (no blank lines)', () => {
  it('fr bare casque on live shape -> both headphones + lequel', async () => {
    const out = await ask('Combien coûte le casque ?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('FR-CASQUE185 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).toMatch(/149\.99/);
    expect(out.responseText).toMatch(/lequel/i);
  });
  it('es bare chaqueta on live shape -> both jackets + cual', async () => {
    const out = await ask('¿Cuánto cuesta la chaqueta?', FASHION_LIVE, FASHION);
    console.log('ES-CHAQUETA185 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/149\.95/);
    expect(out.responseText).toMatch(/cuál/i);
  });
  it('es limpieza dental on live shape -> Teeth Cleaning GBP 65', async () => {
    const out = await ask('¿Cuánto cuesta una limpieza dental?', DENTIST_LIVE, DENTIST);
    console.log('ES-LIMPIEZA185 =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
    expect(out.responseText).not.toMatch(/45|299/);
    expect(out.responseText).toMatch(/precio indicado/i);
  });
  it('es pizza de pepperoni on live shape -> EUR 15.50 only', async () => {
    const out = await ask('¿Cuánto cuesta la pizza de pepperoni?', RESTAURANT_LIVE, RESTAURANT);
    console.log('ES-PEP185 =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
    expect(out.responseText).not.toMatch(/12\.50/);
  });
  it('chunk-boundary + overlap duplicate keyboard still binds once', async () => {
    const kb = ELECTRONICS_LIVE + '\n\n[demo-store-catalogue.txt] [Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 119.99\nVariant: Default | Price: USD 119.99 | Availability: In stock';
    const out = await ask('Quel est le prix du clavier mécanique ?', kb, ELECTRONICS);
    console.log('FR-CLAVIER185 overlap =>', out.responseText);
    expect(out.responseText).toMatch(/119\.99/);
    expect(out.responseText).not.toMatch(/lequel/i);
  });
});

describe('brain185 fr consultation: bare "prix ?" telegraphic ask', () => {
  it('"consultation stratégique prix ?" -> USD 150 French', async () => {
    const out = await ask('consultation stratégique prix ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('FR-CONSULT185 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(/499|899|1200/);
    expect(out.responseText).toMatch(/prix indiqué/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('"Combien coûte une consultation stratégique ?" still binds', async () => {
    const out = await ask('Combien coûte une consultation stratégique ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('FR-CONSULT185b =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('"prix consultation stratégique ?" (price word first) -> USD 150', async () => {
    const out = await ask('prix consultation stratégique ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('FR-CONSULT185c =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('es telegraphic "consulta de estrategia precio ?" -> USD 150 Spanish', async () => {
    const out = await ask('consulta de estrategia precio ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('ES-CONSULT185 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/precio indicado/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('de telegraphic "Strategieberatung Preis ?" -> USD 150 German', async () => {
    const out = await ask('Strategieberatung Preis ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('DE-CONSULT185 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/angegebene Preis/i);
    expect(out.responseText).not.toMatch(EN_DECLINE);
  });
  it('cross-leak: consultation stratégique prix on electronics, no USD 150 strategy', async () => {
    const out = await ask('consultation stratégique prix ?', ELECTRONICS_LIVE, ELECTRONICS);
    console.log('FR-CONSULT185 leak =>', out.responseText);
    expect(out.responseText).not.toMatch(/150/);
    expect(out.responseText).not.toMatch(/Strategy Consultation/);
  });
  it('unknown telegraphic "bicicleta precio ?" honest Spanish decline, no invented price', async () => {
    const out = await ask('bicicleta precio ?', CONSULTANT_LIVE, CONSULTANT);
    console.log('ES-UNK185 =>', out.responseText);
    expect(out.responseText).not.toMatch(/150|499|899/);
    expect(out.responseText).toMatch(/No tengo ese precio/i);
  });
});
