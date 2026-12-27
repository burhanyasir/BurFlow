import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt0753 Team1 BRAIN: venue Wi-Fi + bring-my-dog typed facets.
 * Probe-verified candidate from integrate-0653, reproduced on base
 * a4ed1b95 (typed probes, 7 verticals):
 *  - Restaurant/cafe/coworking/hotel "Do you have Wi-Fi?" /
 *    "wifi hai kya yahan?" / "Is the wifi free?" / bare chip
 *    "Wi-Fi" -> false-honest "wifi details is not listed" or
 *    generic canned beside a listed free-Wi-Fi line. Only the
 *    laptop-working shape and a hotel hai/free/available shape
 *    ever read the line.
 *  - "Can I bring my dog?" / "Are dogs allowed?" / RU "kutta
 *    sath la sakta hoon?" -> generic canned decline beside a
 *    listed dogs-welcome line (restaurant, hotel, pet store);
 *    only terrace/dog-friendly and hotel room shapes worked.
 *  - Compound price + wifi -> price + false wifi honest;
 *    price + bring-dog -> price only, dog half dropped.
 *  - Named-product Wi-Fi spec ("Does the smart speaker have
 *    wifi?", RU "speaker mein wifi hai kya?") -> false-honest
 *    beside listed "Wi-Fi 6", while Bluetooth quoted fine.
 * Class: venue amenity (Wi-Fi) and pet-bring policy are typed
 * facets for every business type — bind the tenant's own listed
 * line (incl. a listed negative), facet-named honest when truly
 * unpublished, never generic canned, never a product's Wi-Fi
 * spec dressed as venue Wi-Fi or vice versa, never invented
 * free/password/speed/pet permission.
 */
const REST_KB = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays.',
  '[Amenities] Free Wi-Fi is available for all guests. Dogs are welcome on the terrace.',
].join('\n\n');
const CAFE_KB = [
  '[DEMO Luna Test Cafe] DEMO test cafe. Coffee and cakes, prices in pounds sterling, located in London, United Kingdom.',
  '[Flat White] Item: Flat White\nPrice: GBP 3.80\nDetails: Double shot with steamed milk.',
  '[Facilities] High-speed Wi-Fi is free for customers working on laptops.',
].join('\n\n');
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Opening hours] The clinic is open Monday to Saturday, 9am to 6pm. Closed on Sundays.',
].join('\n\n');
const HOTEL_KB = [
  '[DEMO Palm Test Hotel] DEMO test hotel. Rooms from GBP 120 per night, check-in from 3pm, check-out by 11am.',
  '[Deluxe Room] Room: Deluxe Room\nPrice: GBP 120.00 per night\nDetails: King bed, sleeps 2.',
  '[Amenities] Free Wi-Fi in all rooms. Pets are welcome in ground-floor rooms.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.

[Smart Speaker] Product: Smart Speaker
Price: USD 59.99
Details: Wi-Fi 6 and Bluetooth 5.3 connectivity.

[Shipping policy] Shipping costs USD 6.99 flat per order.`;
const PET_KB = [
  '[DEMO Wag Test Pet Store] DEMO test pet store. Dog and cat supplies, prices in Australian dollars.',
  '[Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDetails: Helps dogs stay cool on hot days.',
  '[Visiting] Dogs are welcome inside the store on a lead.',
].join('\n\n');
const COWORK_KB = [
  '[DEMO Hub Test Coworking] DEMO test coworking space in Berlin, Germany. Hot desks and meeting rooms.',
  '[Hot Desk] Plan: Hot Desk\nPrice: EUR 149.00 per month\nDetails: Shared desk, locker included.',
  '[Facilities] Gigabit Wi-Fi and free coffee are included with every plan.',
].join('\n\n');
const NOPE_KB = [
  '[DEMO Quiet Test Library Cafe] DEMO test cafe. Coffee and books, prices in euros.',
  '[Espresso] Item: Espresso\nPrice: EUR 2.50\nDetails: Single shot.',
  '[House rules] There is no Wi-Fi here, so guests can read in peace. Dogs are not allowed inside.',
].join('\n\n');
const REST: any = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
const CAFE: any = { companyName: 'DEMO Luna', businessType: 'cafe', industry: 'Cafe' };
const DENT: any = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const HOTEL: any = { companyName: 'DEMO Palm', businessType: 'hotel', industry: 'Hotel' };
const ELEC: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'Electronics store' };
const PET: any = { companyName: 'DEMO Wag', businessType: 'pet-store', industry: 'Pet store' };
const COWORK: any = { companyName: 'DEMO Hub', businessType: 'coworking', industry: 'Coworking space' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details|live stock/i;

describe('hunt0753 venue wifi + bring-my-dog typed facets', () => {
  it('restaurant EN do you have wifi quotes listed free wifi', async () => {
    const out = await ask('Do you have Wi-Fi?', REST_KB, REST);
    console.log('W1 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/guests/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant RU wifi hai kya yahan quotes listed line', async () => {
    const out = await ask('wifi hai kya yahan?', REST_KB, REST);
    console.log('W2 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('bare chip Wi-Fi quotes listed line (chip+typed parity)', async () => {
    const out = await ask('Wi-Fi', REST_KB, REST);
    console.log('W3 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe is the wifi free quotes listed free line', async () => {
    const out = await ask('Is the wifi free?', CAFE_KB, CAFE);
    console.log('W4 =>', out.responseText);
    expect(out.responseText).toMatch(/wi-?fi is free|free/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('coworking do you offer wifi quotes gigabit line, free not invented for wifi', async () => {
    const out = await ask('Do you offer wifi?', COWORK_KB, COWORK);
    console.log('W5 =>', out.responseText);
    expect(out.responseText).toMatch(/gigabit wi-?fi/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('coworking how fast is the wifi quotes gigabit line', async () => {
    const out = await ask('How fast is the wifi?', COWORK_KB, COWORK);
    console.log('W6 =>', out.responseText);
    expect(out.responseText).toMatch(/gigabit/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('hotel wifi in rooms quotes listed line', async () => {
    const out = await ask('Is wifi available in the rooms?', HOTEL_KB, HOTEL);
    console.log('W7 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi in all rooms/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('dental wifi unlisted: wifi-named honest, no canned, no invented wifi', async () => {
    const out = await ask('Do you have Wi-Fi in the waiting room?', DENT_KB, DENT);
    console.log('W8 =>', out.responseText);
    expect(out.responseText).toMatch(/wi-?fi/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('wifi password unlisted beside listed free wifi: quote line, password honest', async () => {
    const out = await ask('What is the wifi password?', REST_KB, REST);
    console.log('W9 =>', out.responseText);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/password/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
  });
  it('listed no-wifi negative is quoted, not honest-declined', async () => {
    const out = await ask('Do you have wifi?', NOPE_KB, CAFE);
    console.log('W10 =>', out.responseText);
    expect(out.responseText).toMatch(/no wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant can I bring my dog quotes terrace line', async () => {
    const out = await ask('Can I bring my dog?', REST_KB, REST);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/dogs are welcome on the terrace/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant RU kutta sath la sakta quotes terrace line', async () => {
    const out = await ask('kya main apna kutta sath la sakta hoon?', REST_KB, REST);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/terrace/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('bare chip Pets allowed quotes listed policy', async () => {
    const out = await ask('Pets allowed?', REST_KB, REST);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/terrace/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('hotel can I bring my dog quotes ground-floor line', async () => {
    const out = await ask('Can I bring my dog?', HOTEL_KB, HOTEL);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).toMatch(/pets are welcome/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('pet store bring dog inside quotes on-a-lead line, product line not bound', async () => {
    const out = await ask('Can I bring my dog into the store?', PET_KB, PET);
    console.log('D5 =>', out.responseText);
    expect(out.responseText).toMatch(/welcome inside the store on a lead/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe dog unlisted: pet-named honest, no canned, no invented permission', async () => {
    const out = await ask('can I bring my dog inside?', CAFE_KB, CAFE);
    console.log('D6 =>', out.responseText);
    expect(out.responseText).toMatch(/dog|pet/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/welcome|allowed inside/i);
  });
  it('dental RU dog andar aa sakta unlisted: pet-named honest', async () => {
    const out = await ask('mera dog andar aa sakta hai?', DENT_KB, DENT);
    console.log('D7 =>', out.responseText);
    expect(out.responseText).toMatch(/dog|pet|kutta/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('listed dogs-not-allowed negative is quoted', async () => {
    const out = await ask('Can I bring my dog?', NOPE_KB, CAFE);
    console.log('D8 =>', out.responseText);
    expect(out.responseText).toMatch(/dogs are not allowed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound price + wifi keeps both halves', async () => {
    const out = await ask('Margherita Pizza ki price kya hai aur wifi hai kya?', REST_KB, REST);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(/wifi ki tafseel yahan listed nahi/i);
  });
  it('compound price + bring dog keeps both halves', async () => {
    const out = await ask('What is the price of the Margherita Pizza, and can I bring my dog?', REST_KB, REST);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/terrace/i);
  });
  it('guard named-product wifi spec quotes Wi-Fi 6, never venue line', async () => {
    const out = await ask('Does the smart speaker have wifi?', ELEC_KB, ELEC);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/wi-?fi 6/i);
    expect(out.responseText).not.toMatch(/guests|terrace/i);
    expect(out.responseText).not.toMatch(/wifi details is not listed/i);
  });
  it('guard RU named-product wifi spec quotes Wi-Fi 6', async () => {
    const out = await ask('speaker mein wifi hai kya?', ELEC_KB, ELEC);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/wi-?fi 6/i);
    expect(out.responseText).not.toMatch(/wifi ki tafseel yahan listed nahi/i);
  });
  it('guard electronics bare wifi ask never invents venue wifi from product spec', async () => {
    const out = await ask('Do you have wifi?', ELEC_KB, ELEC);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/free wi-?fi|guests/i);
    expect(out.responseText).toMatch(/wi-?fi/i);
  });
  it('guard dog grooming service ask not hijacked by pet-bring facet', async () => {
    const out = await ask('dog grooming hai kya?', PET_KB, PET);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/grooming/i);
    expect(out.responseText).not.toMatch(/welcome inside/i);
  });
  it('guard terrace dog-friendly shape still quotes terrace line', async () => {
    const out = await ask('Is the terrace dog friendly?', REST_KB, REST);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/terrace/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard cooling vest price unchanged', async () => {
    const out = await ask('Cooling Vest ki price kya hai?', PET_KB, PET);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
});
