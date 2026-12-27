import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup1032 Team1 BRAIN: venue-parking availability facet.
 * Candidate from integrate-0953 (reproduced hunt-0953):
 * "parking hai kya yahan?" / "Yahan parking hai?" beside a
 * listed "Free parking is available behind the restaurant"
 * answered the quantity honest "Parking kitni hai yahan
 * listed nahi hai" — the compound facet keyed `parking hai`
 * with a quantity label and a kbRe requiring `\d+ parking` /
 * `parking spaces|available` adjacent, so "parking is
 * available" / "free parking" never bound. EN "Do you have
 * parking?" and RU gaari-khari/muft/sahulat shapes quoted.
 * Class: parking availability (EN + Roman Urdu, chip +
 * typed) is a typed venue-amenity facet for every business
 * type, like hunt0753 Wi-Fi — bind the tenant's own listed
 * parking line (incl. a listed negative / paid line),
 * facet-named availability honest when truly unpublished,
 * quantity label only on a real quantity ask, never a
 * product's parking noun (sensor/brake/toy) dressed as venue
 * parking, never invented free/spaces/charges.
 */
const REST_KB = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays.',
  '[Amenities] Free Wi-Fi is available for all guests. Free parking is available behind the restaurant.',
].join('\n\n');
const CAFE_KB = [
  '[DEMO Luna Test Cafe] DEMO test cafe. Coffee and cakes, prices in pounds sterling, located in London, United Kingdom.',
  '[Flat White] Item: Flat White\nPrice: GBP 3.80\nDetails: Double shot with steamed milk.',
  '[Facilities] Paid parking is available on the street outside for GBP 2 per hour.',
].join('\n\n');
const HOTEL_KB = [
  '[DEMO Palm Test Hotel] DEMO test hotel. Rooms from GBP 120 per night, check-in from 3pm, check-out by 11am.',
  '[Deluxe Room] Room: Deluxe Room\nPrice: GBP 120.00 per night\nDetails: King bed, sleeps 2.',
  '[Amenities] The hotel car park has 40 parking spaces for guests.',
].join('\n\n');
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Opening hours] The clinic is open Monday to Saturday, 9am to 6pm. Closed on Sundays.',
].join('\n\n');
const NOPE_KB = [
  '[DEMO Quiet Test Library Cafe] DEMO test cafe. Coffee and books, prices in euros.',
  '[Espresso] Item: Espresso\nPrice: EUR 2.50\nDetails: Single shot.',
  '[House rules] There is no parking at the cafe, so please arrive by bicycle or tram.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.

[Parking Sensor] Product: Parking Sensor
Price: USD 29.99
Details: Ultrasonic rear parking sensor for cars.

[Shipping policy] Shipping costs USD 6.99 flat per order.`;
const REST: any = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
const CAFE: any = { companyName: 'DEMO Luna', businessType: 'cafe', industry: 'Cafe' };
const HOTEL: any = { companyName: 'DEMO Palm', businessType: 'hotel', industry: 'Hotel' };
const DENT: any = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const ELEC: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'Electronics store' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details|live stock/i;

describe('sup1032 venue parking availability facet', () => {
  it('restaurant RU parking hai kya yahan quotes listed free parking', async () => {
    const out = await ask('parking hai kya yahan?', REST_KB, REST);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).toMatch(/behind the restaurant/i);
    expect(out.responseText).not.toMatch(/kitni hai yahan listed nahi|not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant RU yahan parking hai quotes listed free parking', async () => {
    const out = await ask('Yahan parking hai?', REST_KB, REST);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('restaurant EN do you have parking quotes listed line (guard)', async () => {
    const out = await ask('Do you have parking?', REST_KB, REST);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('bare chip Parking quotes listed line (chip+typed parity)', async () => {
    const out = await ask('Parking', REST_KB, REST);
    console.log('P4 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant RU parking available hai kya quotes listed line', async () => {
    const out = await ask('parking available hai kya?', REST_KB, REST);
    console.log('P5 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('restaurant car park hai kya quotes listed parking line', async () => {
    const out = await ask('car park hai kya yahan?', REST_KB, REST);
    console.log('P6 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('is parking free quotes listed free line', async () => {
    const out = await ask('Is parking free?', REST_KB, REST);
    console.log('P7 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe paid parking: parking hai kya quotes paid line, free never invented', async () => {
    const out = await ask('parking hai kya yahan?', CAFE_KB, CAFE);
    console.log('P8 =>', out.responseText);
    expect(out.responseText).toMatch(/paid parking/i);
    expect(out.responseText).toMatch(/2 per hour/i);
    expect(out.responseText).not.toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('cafe is parking free: paid line quoted, not promised free', async () => {
    const out = await ask('Is parking free here?', CAFE_KB, CAFE);
    console.log('P9 =>', out.responseText);
    expect(out.responseText).toMatch(/paid parking|2 per hour/i);
    expect(out.responseText).not.toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe parking charges kitne quotes listed rate', async () => {
    const out = await ask('parking ke charges kitne hain?', CAFE_KB, CAFE);
    console.log('P10 =>', out.responseText);
    expect(out.responseText).toMatch(/2 per hour/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('hotel parking hai kya quotes 40 spaces line', async () => {
    const out = await ask('parking hai kya yahan?', HOTEL_KB, HOTEL);
    console.log('P11 =>', out.responseText);
    expect(out.responseText).toMatch(/40 parking spaces/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('hotel quantity ask parking kitni hai quotes 40 spaces (quantity guard)', async () => {
    const out = await ask('parking kitni hai yahan?', HOTEL_KB, HOTEL);
    console.log('P12 =>', out.responseText);
    expect(out.responseText).toMatch(/40/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('hotel EN how many parking spaces quotes 40', async () => {
    const out = await ask('How many parking spaces do you have?', HOTEL_KB, HOTEL);
    console.log('P13 =>', out.responseText);
    expect(out.responseText).toMatch(/40/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('dental parking unlisted: availability-named honest, no quantity label, no canned', async () => {
    const out = await ask('parking hai kya yahan?', DENT_KB, DENT);
    console.log('P14 =>', out.responseText);
    expect(out.responseText).toMatch(/parking/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/parking kitni hai/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/free parking/i);
  });
  it('dental EN parking unlisted: parking-named honest, no canned', async () => {
    const out = await ask('Do you have parking?', DENT_KB, DENT);
    console.log('P15 =>', out.responseText);
    expect(out.responseText).toMatch(/parking/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('listed no-parking negative is quoted, not honest-declined', async () => {
    const out = await ask('parking hai kya yahan?', NOPE_KB, CAFE);
    console.log('P16 =>', out.responseText);
    expect(out.responseText).toMatch(/no parking/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound price + parking hai kya keeps both halves', async () => {
    const out = await ask('Margherita Pizza ki price kya hai aur parking hai kya?', REST_KB, REST);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).not.toMatch(/parking kitni hai yahan listed nahi/i);
  });
  it('compound EN price + parking keeps both halves', async () => {
    const out = await ask('What is the price of the Margherita Pizza, and do you have parking?', REST_KB, REST);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/free parking/i);
  });
  it('guard parking sensor product ask quotes product, never venue parking', async () => {
    const out = await ask('parking sensor hai kya?', ELEC_KB, ELEC);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/sensor/i);
    expect(out.responseText).not.toMatch(/free parking|behind/i);
    expect(out.responseText).not.toMatch(/parking kitni hai/i);
  });
  it('guard electronics bare parking ask never invents venue parking from product', async () => {
    const out = await ask('Do you have parking?', ELEC_KB, ELEC);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/free parking|parking is available/i);
    expect(out.responseText).toMatch(/parking/i);
  });
  it('guard gaari kahan khari karun still quotes listed line', async () => {
    const out = await ask('gaari kahan khari karun?', REST_KB, REST);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/parking/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('quantity ask beside free-only line quotes line, count honest', async () => {
    const out = await ask('parking kitni hai yahan?', REST_KB, REST);
    console.log('P17 =>', out.responseText);
    expect(out.responseText).toMatch(/free parking/i);
    expect(out.responseText).toMatch(/tadaad|how many/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound wifi + parking keeps both amenity halves', async () => {
    const out = await ask('wifi hai kya yahan aur parking hai kya?', REST_KB, REST);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/free parking/i);
  });
  it('guard typo product price + parking compound keeps parking half', async () => {
    const out = await ask('Margherita piza ki price kya hai aur parking hai kya?', REST_KB, REST);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/free parking/i);
  });
  it('guard wifi ask unchanged beside parking line', async () => {
    const out = await ask('wifi hai kya yahan?', REST_KB, REST);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
});
