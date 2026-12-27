import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Hunt1153 Team BRAIN: venue internet (non-Wi-Fi wording) is
 * the same typed amenity facet as hunt0753 Wi-Fi. Reproduced
 * on base 4880de8b (typed probes): restaurant "Do you have
 * internet?" / "Is there internet here?" / "Is the internet
 * free?" / RU "internet hai kya yahan?" / bare chip
 * "Internet" -> false-honest or generic canned beside a
 * listed "Free Wi-Fi is available for all guests" line;
 * coworking "internet speed kya hai?" / "How fast is the
 * internet?" canned beside listed gigabit Wi-Fi; password
 * asks canned; price+internet dropped the internet half,
 * parking+internet dropped it too. A listed internet line
 * sometimes quoted via other shapes, a listed no-internet
 * negative quoted. Guards already passing: named-product
 * internet need (speaker), router stock, ISP plans list,
 * Internet Explorer. Class: internet noun crossed with a
 * venue/availability shape binds the tenant's own listed
 * Wi-Fi/internet amenity line (incl. listed negative),
 * facet-named honest when unpublished, never generic canned,
 * never a product's internet requirement, an ISP plan/
 * provider ask, a router stock ask, or browser support
 * dressed as venue internet; free/password/speed sub-facets
 * honest when the listed line lacks them.
 */
const REST_KB = [
  '[DEMO Bella Test Restaurant] DEMO test restaurant. Italian food, prices in euros, located in Amsterdam, Netherlands.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and basil.',
  '[Amenities] Free Wi-Fi is available for all guests. Free parking is available behind the restaurant.',
].join('\n\n');
const CAFE_NET_KB = [
  '[DEMO Luna Test Cafe] DEMO test cafe. Coffee and cakes, prices in pounds sterling, located in London, United Kingdom.',
  '[Flat White] Item: Flat White\nPrice: GBP 3.80\nDetails: Double shot with steamed milk.',
  '[Facilities] Free high-speed internet is available for customers working on laptops.',
].join('\n\n');
const COWORK_KB = [
  '[DEMO Hub Test Coworking] DEMO test coworking space in Berlin, Germany. Hot desks and meeting rooms.',
  '[Hot Desk] Plan: Hot Desk\nPrice: EUR 149.00 per month\nDetails: Shared desk, locker included.',
  '[Facilities] Gigabit Wi-Fi and free coffee are included with every plan.',
].join('\n\n');
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Opening hours] The clinic is open Monday to Saturday, 9am to 6pm. Closed on Sundays.',
].join('\n\n');
const NOPE_KB = [
  '[DEMO Quiet Test Library Cafe] DEMO test cafe. Coffee and books, prices in euros.',
  '[Espresso] Item: Espresso\nPrice: EUR 2.50\nDetails: Single shot.',
  '[House rules] There is no internet access here, so guests can read in peace.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars.

[Smart Speaker] Product: Smart Speaker
Price: USD 59.99
Details: Wi-Fi 6 and Bluetooth 5.3 connectivity. Requires an internet connection for voice control.

[Wi-Fi Router] Product: Wi-Fi Router
Price: USD 79.99
Details: Dual-band gigabit router.`;
const ISP_KB = `[DEMO Fiber Test] DEMO internet service provider.

[Home Fiber 100] Plan: Home Fiber 100
Price: USD 39.00 per month
Details: 100 Mbps fibre internet for homes.

[Home Fiber 500] Plan: Home Fiber 500
Price: USD 59.00 per month
Details: 500 Mbps fibre internet.`;
const REST: any = { companyName: 'DEMO Bella', businessType: 'restaurant', industry: 'Restaurant' };
const CAFE: any = { companyName: 'DEMO Luna', businessType: 'cafe', industry: 'Cafe' };
const COWORK: any = { companyName: 'DEMO Hub', businessType: 'coworking', industry: 'Coworking space' };
const DENT: any = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const ELEC: any = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'Electronics store' };
const ISP: any = { companyName: 'DEMO Fiber', businessType: 'internet-service', industry: 'Internet service provider' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details|live stock/i;

describe('hunt1153 venue internet (non-Wi-Fi wording) typed facet', () => {
  it('restaurant EN do you have internet quotes listed free wifi line', async () => {
    const out = await ask('Do you have internet?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/guests/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant is there internet here quotes listed line', async () => {
    const out = await ask('Is there internet here?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant is the internet free quotes listed free line', async () => {
    const out = await ask('Is the internet free?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('restaurant RU internet hai kya yahan quotes listed line', async () => {
    const out = await ask('internet hai kya yahan?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('bare chip Internet quotes listed line (chip+typed parity)', async () => {
    const out = await ask('Internet', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('coworking RU internet speed kya hai quotes gigabit line, no invented Mbps', async () => {
    const out = await ask('internet speed kya hai?', COWORK_KB, COWORK);
    expect(out.responseText).toMatch(/gigabit/i);
    expect(out.responseText).not.toMatch(/\d+\s?mbps/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('coworking how fast is the internet quotes gigabit line', async () => {
    const out = await ask('How fast is the internet?', COWORK_KB, COWORK);
    expect(out.responseText).toMatch(/gigabit/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe do you offer internet quotes listed internet line', async () => {
    const out = await ask('Do you offer internet?', CAFE_NET_KB, CAFE);
    expect(out.responseText).toMatch(/free high-speed internet/i);
    expect(out.responseText).not.toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe RU internet free hai kya quotes listed internet line', async () => {
    const out = await ask('internet free hai kya?', CAFE_NET_KB, CAFE);
    expect(out.responseText).toMatch(/free high-speed internet/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('cafe laptop working + internet quotes listed working line', async () => {
    const out = await ask('Can I work on my laptop here, is there internet?', CAFE_NET_KB, CAFE);
    expect(out.responseText).toMatch(/internet/i);
    expect(out.responseText).toMatch(/laptops|working/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('dental internet unlisted: internet-named honest, no canned, no invented internet', async () => {
    const out = await ask('Do you have internet in the waiting room?', DENT_KB, DENT);
    expect(out.responseText).toMatch(/internet/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/free wi-?fi|free internet/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('internet password unlisted beside listed free wifi: quote line, password honest', async () => {
    const out = await ask('What is the internet password?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/password/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU internet ka password: quote line, password honest', async () => {
    const out = await ask('internet ka password kya hai?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).toMatch(/password/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('listed no-internet negative is quoted, not honest-declined', async () => {
    const out = await ask('Do you have internet?', NOPE_KB, CAFE);
    expect(out.responseText).toMatch(/no internet/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound price + internet keeps both halves', async () => {
    const out = await ask('Margherita Pizza price and do you have internet?', REST_KB, REST);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound parking + internet keeps both halves', async () => {
    const out = await ask('parking hai aur internet hai kya?', REST_KB, REST);
    expect(out.responseText).toMatch(/parking/i);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: named product internet need quotes spec, never venue honest', async () => {
    const out = await ask('Does the smart speaker need internet?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/requires an internet connection/i);
    expect(out.responseText).not.toMatch(/internet is not listed|internet yahan listed nahi/i);
  });
  it('guard: RU speaker mein internet chahiye quotes spec', async () => {
    const out = await ask('speaker mein internet chahiye kya?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/requires an internet connection/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: ISP internet plans ask lists plans, never venue amenity quote', async () => {
    const out = await ask('Do you offer internet plans?', ISP_KB, ISP);
    expect(out.responseText).toMatch(/home fiber|100 mbps/i);
    expect(out.responseText).not.toMatch(/on internet, this is listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: internet provider ask is provider-named, wifi line never dressed as provider', async () => {
    const out = await ask('Which internet provider do you use?', REST_KB, REST);
    expect(out.responseText).toMatch(/provider/i);
    expect(out.responseText).not.toMatch(/free wi-?fi is available for all guests/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: router stock ask keeps stock honest, no venue internet quote', async () => {
    const out = await ask('Do you have internet routers in stock?', ELEC_KB, ELEC);
    expect(out.responseText).toMatch(/router/i);
    expect(out.responseText).toMatch(/stock/i);
    expect(out.responseText).not.toMatch(/on internet, this is listed/i);
  });
  it('guard: Internet Explorer stays browser support, no venue quote', async () => {
    const out = await ask('Do you support Internet Explorer?', REST_KB, REST);
    expect(out.responseText).toMatch(/internet explorer|browsers/i);
    expect(out.responseText).not.toMatch(/free wi-?fi is available for all guests/i);
  });
  it('wifi wording still quotes (hunt0753 parity)', async () => {
    const out = await ask('wifi hai kya?', REST_KB, REST);
    expect(out.responseText).toMatch(/free wi-?fi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
