import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain39 — under-probed verticals (real-estate depth, home
 * services, insurance, legal, automotive, hotel) typed free-text
 * EN + Roman Urdu. 44-probe sweep on ship-stack3 HEAD 819d62e
 * (brain38 not included): 34 real fails — lease answered with the
 * bond line, available/apply/bills canned, weekly rent and
 * zamanat half-answered, nal band / garam pani / callout / brake
 * pad canned, warranty garanti-denied though listed, service
 * area / emergency / quote / loan car / same-day canned,
 * insurance classified generic so premium/excess/flood/claim/
 * waiting all canned and policy cancel got faulty-item wording,
 * consultation duration not-listed though 45 minutes listed,
 * "9 baje" / "8 baje" / "2 raat" parsed as purchase quantity
 * (9x drain clearing), hotel check-in/breakfast/pool canned,
 * cancel-policy captured as an appointment cancel, capacity
 * quoted the wrong room. Generic core, own-KB only,
 * capture-not-confirm.
 */
const T: Record<string, any> = {
  realestate: { profile: { companyName: 'Harbour Homes', businessType: 'real estate' },
    kb: `[Listings] Product: Harbour Apartment\nPrice: AUD 1800\nTwo bedrooms, one bathroom, harbour view. Rent is AUD 1800 per month. Bond is 4 weeks rent. Pets allowed. Parking included. Lease term is 12 months. Available from 1 February. Furnished with sofa and beds.\n[Listings] Product: City Studio\nPrice: AUD 1200\nOne bedroom studio near the station. Rent is AUD 1200 per month. Bond is 4 weeks rent.\nViewings available on weekends. Apply online after viewing.` },
  home: { profile: { companyName: 'FixFast Plumbing', businessType: 'plumbing home services' },
    kb: `[Services] Product: Callout Visit\nPrice: AUD 80\n[Services] Product: Blocked Drain Clearing\nPrice: AUD 220\n[Services] Product: Hot Water System Repair\nPrice: AUD 450\nLicensed plumbers. Same-day emergency service available. We service homes within 20 km of the city. 12-month workmanship warranty on all jobs. Free quotes over the phone.` },
  insurance: { profile: { companyName: 'ShieldCover', businessType: 'insurance' },
    kb: `[Plans] Product: Home Insurance\nPrice: AUD 65\nHome Insurance is AUD 65 per month. Covers fire, theft and storm damage. Flood cover is not included.\n[Plans] Product: Car Insurance\nPrice: AUD 95\nCar Insurance is AUD 95 per month. Standard excess is AUD 500 per claim. Claims can be lodged online or by phone. Waiting period is 14 days for new policies.` },
  legal: { profile: { companyName: 'Harbour Legal', businessType: 'law firm legal services' },
    kb: `[Services] Product: Initial Consultation\nPrice: AUD 150\n[Services] Product: Conveyancing\nPrice: AUD 1200\n[Services] Product: Will Preparation\nPrice: AUD 350\nFirst consultation is 45 minutes. We handle property, wills and family matters. Office open Monday to Friday, 9am to 5pm.` },
  auto: { profile: { companyName: 'City Auto Care', businessType: 'automotive car service' },
    kb: `[Services] Product: Full Car Service\nPrice: AUD 299\n[Services] Product: Brake Pad Replacement\nPrice: AUD 180\n[Services] Product: Roadworthy Inspection\nPrice: AUD 99\nLoan car available while your car is serviced. Same-day service for bookings before 10am. Open Monday to Saturday, 8am to 5pm.` },
  hotel: { profile: { companyName: 'Palm Bay Hotel', businessType: 'hotel accommodation' },
    kb: `[Rooms] Product: Deluxe Room\nPrice: AUD 220\nDeluxe Room is AUD 220 per night, sleeps 2 guests. Breakfast included.\n[Rooms] Product: Family Room\nPrice: AUD 320\nFamily Room is AUD 320 per night, sleeps 4 guests. Breakfast included.\nCheck-in from 2pm, check-out by 10am. Free cancellation up to 48 hours before arrival. Pool and free wifi for guests.` },
  store: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.myshopify.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: AUD 89.95\nAdd to cart. Free shipping Australia-wide.` },
  clinic: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: `[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday, 9am to 6pm. We accept most health insurance. Book an appointment for a checkup.` },
};
const CANNED = /ye tafseel mere paas|don't have that in the details|temporarily unavailable/i;

async function ask(v: string, message: string) {
  const t = T[v];
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb, getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: t.profile } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

describe('brain39 real-estate depth', () => {
  it('lease term, available date, apply process, furnished quoted', async () => {
    const lease = await ask('realestate', 'harbour apartment ki lease kitne mahine ki hai');
    expect(lease.text).toMatch(/Lease term is 12 months/);
    expect(lease.text).not.toMatch(/Bond is 4 weeks/);
    expect((await ask('realestate', 'apartment kab se available hai, move in kab kar sakte hain')).text)
      .toMatch(/Available from 1 February/);
    expect((await ask('realestate', 'apply kaise karna hai apartment ke liye, process kya hai')).text)
      .toMatch(/Apply online after viewing/);
    expect((await ask('realestate', 'apartment furnished hai kya, sofa bed hai')).text)
      .toMatch(/Furnished with sofa and beds/);
  });
  it('weekly rent computed from monthly, zamanat = bond computed', async () => {
    const w = await ask('realestate', 'kiraya haftay ka kitna bane ga harbour apartment ka');
    expect(w.text).toMatch(/415\.38/);
    expect(w.text).toMatch(/per month/);
    const z = await ask('realestate', 'zamanat kitni deni paregi city studio ki');
    expect(z.text).toMatch(/Bond is 4 weeks rent/);
    expect(z.text).toMatch(/4800/);
  });
  it('bills honest specific; viewing capture neighbour holds', async () => {
    const b = await ask('realestate', 'bijli paani ke bill rent mein included hain kya');
    expect(b.text).toMatch(/Bills\/utilities yahan listed nahi/);
    expect(b.text).not.toMatch(CANNED);
    const v = await ask('realestate', 'saturday ko viewing book kar dein harbour apartment ki, mera naam Ahmed hai');
    expect(v.text).toMatch(/viewing request note/);
    expect(v.text).toMatch(/confirmed nahi/);
  });
});

describe('brain39 home services', () => {
  it('RU synonyms bind own-KB titles: nal band, garam pani, callout', async () => {
    expect((await ask('home', 'nal band ho gaya hai, kholne ke kitne paise lagen ge')).text).toMatch(/220/);
    expect((await ask('home', 'garam pani nahi aa raha, hot water system theek karne ka kharcha')).text).toMatch(/450/);
    expect((await ask('home', 'ghar aane ki callout fees kitni hai plumber ki')).text).toMatch(/80/);
  });
  it('warranty, service area, emergency, free quote quoted', async () => {
    const w = await ask('home', 'kaam ki guarantee/warranty milti hai kya');
    expect(w.text).toMatch(/12-month workmanship warranty/);
    expect(w.text).not.toMatch(/garanti ka wada nahi/);
    expect((await ask('home', 'aap kis area mein service dete hain, kitni door tak aate hain')).text)
      .toMatch(/within 20 km/);
    expect((await ask('home', 'raat ko emergency mein plumber aa sakta hai kya, pipe phat gaya hai')).text)
      .toMatch(/Same-day emergency service/);
    const q = await ask('home', 'quote free hai kya phone par, pehle estimate bata dein');
    expect(q.text).toMatch(/Free quotes over the phone/);
    expect(q.text).not.toMatch(/phone number listed nahi/);
  });
  it('booking with clock time captures, never quantity total', async () => {
    const b = await ask('home', 'kal subah 9 baje plumber bhej dein blocked drain ke liye, naam Bilal, ghar ka address 12 Rose Street');
    expect(b.text).toMatch(/request note/);
    expect(b.text).toMatch(/Bilal/);
    expect(b.text).toMatch(/220/);
    expect(b.text).not.toMatch(/1980|Nau Blocked/);
  });
});

describe('brain39 insurance', () => {
  it('premium binds ghar/car, total neighbour holds', async () => {
    expect((await ask('insurance', 'ghar ki insurance ka mahina premium kitna hai')).text)
      .toMatch(/Home Insurance.*65.*per month/);
    expect((await ask('insurance', 'car insurance aur home insurance dono ka total mahina kitna bane ga')).text)
      .toMatch(/160/);
  });
  it('excess, flood not-included, claim process, waiting period quoted', async () => {
    expect((await ask('insurance', 'claim karne par excess kitna dena parega car insurance mein')).text)
      .toMatch(/excess is AUD 500/);
    expect((await ask('insurance', 'flood ka nuqsan cover hota hai kya home insurance mein')).text)
      .toMatch(/Flood cover is not included/);
    expect((await ask('insurance', 'claim kaise karna hota hai, process bata dein')).text)
      .toMatch(/lodged online or by phone/);
    expect((await ask('insurance', 'policy lene ke baad waiting period kitna hota hai')).text)
      .toMatch(/Waiting period is 14 days/);
  });
  it('policy cancel honest, no faulty-item wording', async () => {
    const c = await ask('insurance', 'meri policy cancel karni hai, paisay wapas milen ge kya');
    expect(c.text).toMatch(/refund ka wada nahi/);
    expect(c.text).not.toMatch(/faulty|damaged item/);
  });
});

describe('brain39 legal and automotive', () => {
  it('consultation duration quoted from after-list line; visa honest with own areas', async () => {
    const d = await ask('legal', 'consultation kitni dair ki hoti hai, kitna time milta hai');
    expect(d.text).toMatch(/45 minutes/);
    expect(d.text).not.toMatch(/listed nahi hai, is liye main andaza/);
    const v = await ask('legal', 'visa ka case karte hain kya aap, immigration lawyer hai');
    expect(v.text).toMatch(/Visa\/immigration ka kaam yahan listed nahi/);
    expect(v.text).toMatch(/property, wills and family/);
    expect((await ask('legal', 'wasiyat banwani hai, will preparation ki price batao')).text).toMatch(/350/);
  });
  it('brake pad binds, loan car and same-day quoted, tyre honest', async () => {
    expect((await ask('auto', 'brake pad badalne ka kharcha batao')).text).toMatch(/180/);
    expect((await ask('auto', 'service ke doran loan car milti hai kya, dusri gari')).text)
      .toMatch(/Loan car available/);
    expect((await ask('auto', 'aaj hi service ho jayegi kya agar subah le aaun gari')).text)
      .toMatch(/Same-day service for bookings before 10am/);
    const t = await ask('auto', 'tyre badalna hai, naye tyre ki price kitni hai');
    expect(t.text).toMatch(/Tyre service yahan listed nahi/);
    expect(t.text).not.toMatch(CANNED);
  });
  it('car service booking with 8 baje captures, never 8x total', async () => {
    const b = await ask('auto', 'kal subah 8 baje car service book kar dein, naam Usman hai');
    expect(b.text).toMatch(/request note/);
    expect(b.text).toMatch(/Usman/);
    expect(b.text).not.toMatch(/2392|Aath Full/);
  });
});

describe('brain39 hotel', () => {
  it('nights total in nights wording, check-in/out, breakfast, pool quoted', async () => {
    const n = await ask('hotel', 'deluxe room 3 raaton ka total kitna bane ga');
    expect(n.text).toMatch(/3 raaton ka total A\$660/);
    expect(n.text).not.toMatch(/Teen Deluxe Room/);
    expect((await ask('hotel', 'check in kitne baje hota hai aur check out kab hai')).text)
      .toMatch(/Check-in from 2pm, check-out by 10am/);
    expect((await ask('hotel', 'nashta included hai kya room ke price mein')).text)
      .toMatch(/Breakfast included/);
    expect((await ask('hotel', 'pool hai kya hotel mein aur wifi free hai')).text)
      .toMatch(/Pool and free wifi/);
  });
  it('cancel policy quoted not captured; capacity binds asked room; extra bed honest', async () => {
    const c = await ask('hotel', 'booking cancel karni pare to policy kya hai, paisay wapas');
    expect(c.text).toMatch(/Free cancellation up to 48 hours/);
    expect(c.text).not.toMatch(/cancel ki request/);
    const cap = await ask('hotel', 'family room mein kitne log so sakte hain');
    expect(cap.text).toMatch(/sleeps 4 guests/);
    expect(cap.text).not.toMatch(/sleeps 2/);
    expect((await ask('hotel', 'extra bed lag sakta hai kya room mein, uska charge')).text)
      .toMatch(/Extra bed yahan listed nahi/);
  });
  it('room booking captures with room label, never 2-room quantity', async () => {
    const b = await ask('hotel', 'kal se 2 raat ke liye deluxe room book kar dein, naam Hira hai');
    expect(b.text).toMatch(/room booking request note/);
    expect(b.text).toMatch(/Hira/);
    expect(b.text).not.toMatch(/Do Deluxe Room ka total/);
  });
});

describe('brain39 neighbours', () => {
  it('store quantity still totals; clinic insurance note still quoted', async () => {
    expect((await ask('store', '2 headphones ka total kitna bane ga')).text).toMatch(/179\.90/);
    expect((await ask('clinic', 'insurance accept karte hain kya')).text)
      .toMatch(/accept most health insurance/);
  });
});
