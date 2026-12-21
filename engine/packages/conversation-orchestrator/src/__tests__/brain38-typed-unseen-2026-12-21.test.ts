import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain38 — typed free-text unseen hunt on brain37 HEAD 819d62e.
 * 28 single probes + 6 multi-turn sequences across clinic/salon/
 * store/restaurant/gym(services)/vet(pet-booking): parking, card
 * payment, total+discount, urgent pain, people-quantity total,
 * "3 to 5" delivery window, 30-day returns, home-delivery area
 * (misread as Christmas), trial workout, joining fee, annual-vs-
 * monthly, vet emergency + checkup booking, bare cancel, time
 * change, name correction (final capture used the OLD name),
 * rebook after cancel, add-service, membership capture — canned
 * or wrong although own KB lists them. Generic core, own-KB only,
 * capture-not-confirm. Honest declines (kids treatment, ladies
 * section, warranty, COD, kids menu) stay honest.
 */
const T: Record<string, any> = {
  clinic: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: `[Services] Product: Dental Cleaning\nPrice: AUD 120\n[Services] Product: Teeth Whitening\nPrice: AUD 250\n[Services] Product: Root Canal\nPrice: AUD 600\nAppointments available Monday to Saturday, 9am to 6pm. Book an appointment for a checkup. We accept card and cash payments. Free parking available behind the clinic.` },
  salon: { profile: { companyName: 'Glow Studio', businessType: 'hair salon' },
    kb: `[Services] Product: Haircut\nPrice: AUD 45\n[Services] Product: Facial Treatment\nPrice: AUD 90\n[Services] Product: Swedish Massage\nPrice: AUD 70\nWalk-ins welcome, appointments preferred. Open Tuesday to Sunday, 10am to 8pm.` },
  store: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.myshopify.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: AUD 89.95\n[Products] Product: Phone Case\nPrice: AUD 24.95\nAdd to cart. Free shipping Australia-wide. Delivery within 3 to 5 business days. 30-day returns on unused items.` },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: `[Menu] Product: Chicken Biryani\nPrice: AUD 22\n[Menu] Product: Beef Burger\nPrice: AUD 18\nBook a table for dining. Opening hours 11am to 10pm daily. Halal options available. Home delivery available within 5km.` },
  gym: { profile: { companyName: 'PowerFit Gym', businessType: 'gym fitness' },
    kb: `[Plans] Product: Monthly Membership\nPrice: AUD 60\n[Plans] Product: Annual Membership\nPrice: AUD 550\n[Services] Product: Personal Training Session\nPrice: AUD 50\nOpen daily 5am to 11pm. Free trial workout for new members. No joining fee this month.` },
  vet: { profile: { companyName: 'HappyPaws Vet', businessType: 'veterinary clinic' },
    kb: `[Services] Product: Dog Vaccination\nPrice: AUD 85\n[Services] Product: Cat Desexing\nPrice: AUD 220\n[Services] Product: Pet Checkup\nPrice: AUD 65\nAppointments Monday to Friday, 8am to 6pm. Emergency care available during opening hours.` },
};
const CANNED = /ye tafseel mere paas|don't have that in the details|temporarily unavailable/i;
async function ask(v: string, message: string, turns: any[] = []) {
  const t = T[v];
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb, getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: t.profile } as any);
  return out.responseText as string;
}
async function seq(v: string, msgs: string[]) {
  const turns: any[] = []; const outs: string[] = [];
  for (const m of msgs) { const r = await ask(v, m, turns); outs.push(r); turns.push({ message: m, response: r }); }
  return outs;
}

describe('brain38 typed unseen', () => {
  it('parking, card payment, total+discount, urgent quoted/captured', async () => {
    expect(await ask('clinic', 'parking hai kya clinic ke paas, gaari kahan khari karun'))
      .toMatch(/Free parking available behind the clinic/);
    const pay = await ask('clinic', 'payment card se kar sakte hain ya cash hi chalega');
    expect(pay).toMatch(/accept card and cash/);
    expect(pay).not.toMatch(/Card se payment yahan listed nahi/);
    const tot = await ask('clinic', 'cleaning aur whitening dono karwaun to total kitna hoga, koi discount milega');
    expect(tot).toMatch(/370/);
    expect(tot).toMatch(/discount yahan listed nahi/);
    const urg = await ask('clinic', 'mera daant bohat dard kar raha hai, aaj hi dikhana hai urgent hai');
    expect(urg).toMatch(/appointment ki request/);
    expect(urg).not.toMatch(CANNED);
  });
  it('people-quantity total, delivery window, returns, home delivery area', async () => {
    expect(await ask('salon', 'do logo ka haircut karwana hai, total kitna bane ga')).toMatch(/90/);
    expect(await ask('store', 'headphones ki delivery kitne din mein ho jayegi')).toMatch(/3-5 din/);
    expect(await ask('store', 'agar product pasand na aye to wapas kar sakte hain kya'))
      .toMatch(/30-day returns on unused items/);
    const home = await ask('restaurant', 'ghar par delivery ho jayegi kya, kitni door tak');
    expect(home).toMatch(/Home delivery available within 5km/);
    expect(home).not.toMatch(/Christmas/);
  });
  it('gym trial/joining/comparison and vet emergency/booking', async () => {
    const join = await ask('gym', 'monthly membership kitni hai aur joining fee bhi hai kya');
    expect(join).toMatch(/No joining fee this month/);
    expect(join).toMatch(/60/);
    expect(await ask('gym', 'trial workout free hai kya naye logo ke liye'))
      .toMatch(/Free trial workout for new members/);
    const cmp = await ask('gym', 'saal wali membership sasti parti hai ya monthly wali');
    expect(cmp).toMatch(/720/);
    expect(cmp).toMatch(/550/);
    expect(cmp).toMatch(/Annual Membership sasti/);
    expect(await ask('vet', 'emergency mein raat ko vet mil jayega kya'))
      .toMatch(/Emergency care available during opening hours/);
    const book = await ask('vet', 'mere dog ko kal checkup ke liye lana hai, appointment book kar dein, naam Ahmed hai');
    expect(book).toMatch(/appointment request note/);
    expect(book).toMatch(/Ahmed/);
    expect(book).toMatch(/confirmed nahi/);
  });
  it('honest neighbours stay honest, no invented facts', async () => {
    expect(await ask('clinic', 'bachon ka ilaaj bhi hota hai kya yahan')).toMatch(CANNED);
    expect(await ask('store', 'headphones par warranty kitni hai')).toMatch(/Warranty yahan listed nahi/);
    expect(await ask('store', 'cash on delivery available hai kya')).toMatch(/Cash on delivery yahan listed nahi/);
    expect(await ask('vet', 'kuttay ki vaccination kitne ki hai')).toMatch(/85/);
    expect(await ask('restaurant', 'biryani halal hai kya')).toMatch(/Halal options available/);
  });
});

describe('brain38 multi-turn amend', () => {
  it('time change, name correction, bare cancel + rebook, add service', async () => {
    const ch = await seq('clinic', ['appointment chahiye kal 10 baje, naam Ali hai',
      'time change kar dein, kal 10 ki bajaye parso 11 baje kar dein']);
    expect(ch[1]).toMatch(/reschedule ki request note/);
    expect(ch[1]).toMatch(/parso 11 baje/);
    expect(ch[1]).toMatch(/rescheduled confirm nahi/);
    const nm = await seq('clinic', ['appointment chahiye', 'mera naam Ali hai',
      'nahi naam Ahmed hai, galti ho gayi', 'kal 10 baje']);
    expect(nm[3]).toMatch(/naam Ahmed/);
    expect(nm[3]).not.toMatch(/naam Ali/);
    const cx = await seq('clinic', ['appointment chahiye kal 10 baje naam Ali',
      'cancel kar do', 'phir se book kar do parso 12 baje, naam Ali hi hai']);
    expect(cx[1]).toMatch(/cancel ki request note/);
    expect(cx[1]).toMatch(/cancelled confirm nahi/);
    expect(cx[2]).toMatch(/appointment request note/);
    expect(cx[2]).toMatch(/parso 12 baje/);
    const add = await seq('salon', ['haircut book karna hai kal 5 baje naam Sara',
      'facial bhi add kar dein usi time par']);
    expect(add[1]).toMatch(/Facial Treatment bhi/);
    expect(add[1]).toMatch(/90/);
    expect(add[1]).not.toMatch(CANNED);
  });
  it('membership choice then capture; store quantity neighbour', async () => {
    const gym = await seq('gym', ['membership lena hai',
      'monthly wala, kal se shuru karna hai, naam Bilal hai']);
    expect(gym[0]).toMatch(/Monthly Membership/);
    expect(gym[0]).not.toMatch(CANNED);
    expect(gym[1]).toMatch(/Monthly Membership ki request note/);
    expect(gym[1]).toMatch(/Bilal/);
    expect(gym[1]).toMatch(/confirmed nahi/);
    const store = await seq('store', ['headphones chahiye', 'do adad chahiye, total kitna hoga']);
    expect(store[1]).toMatch(/179\.90/);
  });
});
