import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { venueLocationAskOf, listedVenueLocationLine } from '../advanced-sales';

/**
 * Sup1232 Team BRAIN: venue location/address half dropped in
 * every compound (probed real on base 51d3f78e). Singles bind
 * ("Clinic ka address kya hai?" quotes the listed street), but
 * compound completion had NO location topic, so hours+location,
 * price+location and parking+location all shipped one half
 * (EN + RU, dentist/restaurant/salon); hours+address with an
 * unlisted address shipped generic canned losing BOTH halves.
 * Same round: the timingHours topic only knew "kab khulta", so
 * "clinic kab khulti hai" beside a price dropped the hours
 * half. Class: location/address is a typed compound facet
 * bound to the tenant's own listed address line (located-at /
 * street-address evidence), else a location-named honest —
 * never a delivery-address change, email address, origin /
 * where-to-buy or tracking half. Generic core, not WagBreeze.
 */
const DENT_KB = `[Bright Dental] Dental clinic in Melbourne.

[Checkup] Service: Dental Checkup
Price: A$80
Details: Full examination and clean.

[Hours] Open Monday to Friday 9am to 5pm, Saturday 9am to 1pm.
[Location] Located at 12 Collins Street, Melbourne VIC 3000.
[Parking] Free parking is available for patients.`;
const DENT_NOLOC = DENT_KB.replace('[Location] Located at 12 Collins Street, Melbourne VIC 3000.\n', '');
const DENT_NOHOURS = DENT_KB.replace('[Hours] Open Monday to Friday 9am to 5pm, Saturday 9am to 1pm.\n', '');
const REST_KB = `[Taste Restaurant] Restaurant in Perth.

[Delivery] Delivery fee is A$5. Minimum order is A$25. Delivery takes 30 to 45 minutes.
[Hours] Open daily 11am to 10pm.
[Location] Located at 5 Hay Street, Perth WA 6000.`;
const SALON_KB = `[Glow Salon] Hair salon in Brisbane.

[Hair Colour] Service: Hair Colour
Price: AUD 90
Details: Full colour service, about 90 minutes.

[Booking] Book online or call us. Walk-ins welcome subject to availability.
[Location] Located at 22 Queen Street, Brisbane QLD 4000.`;
const PET_KB = `[Wag Test Pet Store] Pet store in Sydney, Australia, prices in Australian dollars.

[Dog Cooling Vest] Product: Dog Cooling Vest
Price: A$59.95
Details: Soak in water, wring out and wear. Sizes XS to XL.

[Shipping] Free shipping Australia-wide. Delivery in 7 to 17 days.`;

const profiles: any = {
  dent: { companyName: 'Bright Dental', businessType: 'dentist', industry: 'Dental clinic' },
  rest: { companyName: 'Taste', businessType: 'restaurant', industry: 'Restaurant' },
  salon: { companyName: 'Glow Salon', businessType: 'salon', industry: 'Hair salon' },
  pet: { companyName: 'Wag Test', businessType: 'ecommerce', industry: 'Pet store' },
};
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|tafseel mere paas/i;

describe('sup1232 venue location compound facet', () => {
  it('EN hours + location: both halves, listed street quoted once', async () => {
    const out = await ask('What are your opening hours and where are you located?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/9am to 5pm/i);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect((out.responseText.match(/Collins Street/gi) || []).length).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU kab khulti + location kahan: dono halves', async () => {
    const out = await ask('Clinic kab khulti hai aur location kahan hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/9am to 5pm/i);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU address + timing: dono halves', async () => {
    const out = await ask('Address kya hai aur timing kya hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect(out.responseText).toMatch(/9am to 5pm/i);
  });
  it('RU price + clinic kahan: price aur address dono', async () => {
    const out = await ask('Checkup ka price kitna hai aur clinic kahan hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/\$80/);
    expect(out.responseText).toMatch(/12 Collins Street/i);
  });
  it('EN price + where is the clinic: both halves', async () => {
    const out = await ask('How much is a checkup and where is the clinic?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/80/);
    expect(out.responseText).toMatch(/12 Collins Street/i);
  });
  it('RU price + kab khulti: hours half not dropped', async () => {
    const out = await ask('Checkup ka price kitna hai aur clinic kab khulti hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/\$80/);
    expect(out.responseText).toMatch(/9am to 5pm/i);
  });
  it('EN hours + address, address unlisted: hours quoted + location honest, no canned', async () => {
    const out = await ask('What are your hours and address?', DENT_NOLOC, profiles.dent);
    expect(out.responseText).toMatch(/9am to 5pm/i);
    expect(out.responseText).toMatch(/address|location/i);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/Collins/i);
  });
  it('RU hours unlisted + address listed: honest hours + quoted address', async () => {
    const out = await ask('Opening hours aur address bata dein', DENT_NOHOURS, profiles.dent);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/9am/i);
  });
  it('RU restaurant kab khulta + kahan hai: dono halves', async () => {
    const out = await ask('Restaurant kab khulta hai aur kahan hai?', REST_KB, profiles.rest);
    expect(out.responseText).toMatch(/11am to 10pm/i);
    expect(out.responseText).toMatch(/5 Hay Street/i);
  });
  it('EN location + parking: both halves', async () => {
    const out = await ask('Where are you located and is parking available?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect(out.responseText).toMatch(/parking/i);
  });
  it('RU location + parking: dono halves', async () => {
    const out = await ask('Location kahan hai aur parking hai kya?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect(out.responseText).toMatch(/parking/i);
  });
  it('guard: delivery address change keeps its own facet, no venue location', async () => {
    const out = await ask('Mera delivery address change karna hai, order ho gaya hai', PET_KB, profiles.pet);
    expect(out.responseText).toMatch(/address change/i);
    expect(out.responseText).not.toMatch(/store ka address|listed address is/i);
  });
  it('guard: single address ask still quotes once', async () => {
    const out = await ask('Clinic ka address kya hai?', DENT_KB, profiles.dent);
    expect(out.responseText).toMatch(/12 Collins Street/i);
    expect((out.responseText.match(/Collins Street/gi) || []).length).toBe(1);
  });
  it('guards: ask detector excludes delivery/email/origin/buy/tracking shapes', () => {
    expect(venueLocationAskOf('What are your opening hours and where are you located?')).toBe(true);
    expect(venueLocationAskOf('clinic kahan hai?')).toBe(true);
    expect(venueLocationAskOf('address kya hai?')).toBe(true);
    expect(venueLocationAskOf('mera delivery address change karna hai')).toBe(false);
    expect(venueLocationAskOf('support email address kya hai?')).toBe(false);
    expect(venueLocationAskOf('vest kahan milega?')).toBe(false);
    expect(venueLocationAskOf('mera order kahan hai?')).toBe(false);
    expect(venueLocationAskOf('product kahan se aata hai?')).toBe(false);
    expect(venueLocationAskOf('shipping address mein galti ho gayi')).toBe(false);
  });
  it('guards: listed line binder needs street evidence, never delivery/email lines', () => {
    expect(listedVenueLocationLine(DENT_KB)).toMatch(/12 Collins Street/i);
    expect(listedVenueLocationLine(PET_KB)).toBeNull();
    expect(listedVenueLocationLine('Enter your delivery address at checkout. Email us at help@example.com.')).toBeNull();
  });
});
