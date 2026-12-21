import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain36 — per-vertical typed free-text (clinic, salon, restaurant,
 * real-estate, SaaS) EN + Roman Urdu + typos, booking/demo/table/
 * viewing completion behind the chat, decline matrix and
 * cross-vertical leakage. 69-probe sweep on brain35 HEAD 2382893:
 * 28 real fails (booking-with-details canned or store-word leak,
 * halal listed but answered not-listed, superlative service/listing
 * canned, day/time hours canned, bond/bedroom bare price, RU
 * synonyms canned, reschedule/cancel nonsense). Generic core,
 * own-tenant KB only, request captured never claimed confirmed.
 */
const T: Record<string, any> = {
  clinic: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: `[Services] Product: Dental Cleaning\nPrice: AUD 120\n[Services] Product: Teeth Whitening\nPrice: AUD 250\n[Services] Product: Root Canal Treatment\nPrice: AUD 600\nAppointments available Monday to Saturday, 9am to 6pm. We accept most health insurance. Book an appointment for a checkup.` },
  salon: { profile: { companyName: 'Glow Studio', businessType: 'hair salon' },
    kb: `[Services] Product: Haircut\nPrice: AUD 45\n[Services] Product: Balayage Colour\nPrice: AUD 180\n[Services] Product: Manicure\nPrice: AUD 35\nWalk-ins welcome, appointments preferred. Open Tuesday to Sunday, 10am to 8pm.` },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: `[Menu] Product: Chicken Biryani\nPrice: AUD 22\n[Menu] Product: Beef Burger\nPrice: AUD 15\n[Menu] Product: Margherita Pizza\nPrice: AUD 18\nHalal options available. Vegetarian options available. Book a table for dining. Opening hours 11am to 10pm daily. Free delivery within 5 km on orders over AUD 30.` },
  realestate: { profile: { companyName: 'Harbour Homes', businessType: 'real estate' },
    kb: `[Listings] Product: Harbour Apartment\nPrice: AUD 1800\nTwo bedrooms, one bathroom, harbour view. Rent is AUD 1800 per month. Bond is 4 weeks rent.\n[Listings] Product: City Studio\nPrice: AUD 1200\nOne bedroom studio near the station. Rent is AUD 1200 per month.\nViewings available on weekends.` },
  saas: { profile: { companyName: 'FlowDesk', businessType: 'SaaS' },
    kb: `[Pricing] FlowDesk pricing: Starter $29/month (1,000 conversations/month, 3 team members, email support), Pro $49/month (5,000 conversations/month, 10 team members, priority support). All plans billed monthly, cancel anytime.\n[Features] Dashboard\nIntegrations and API access\nTeam workspaces\nAnalytics` },
  store: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.myshopify.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: AUD 89.95\n[Products] Product: Phone Case\nPrice: AUD 24.95\nAdd to cart. Free shipping Australia-wide, dispatch within 2 business days. 30-day returns.` },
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

describe('brain36 clinic typed', () => {
  it('daant safai RU synonym binds Dental Cleaning 120', async () => {
    const r = await ask('clinic', 'daant safai ki fees kitni hai');
    expect(r.text).not.toMatch(CANNED);
    expect(r.text).toMatch(/Dental Cleaning/);
    expect(r.text).toMatch(/120/);
  });
  it('sab se sasti service lists own services', async () => {
    const r = await ask('clinic', 'sab se sasti service konsi hai');
    expect(r.text).toMatch(/Dental Cleaning/);
    expect(r.text).toMatch(/120/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('appointment with name/time captured, no store leak', async () => {
    const r = await ask('clinic', 'mujhe kal subah 10 baje cleaning ki appointment chahiye, mera naam Ali hai');
    expect(r.text).toMatch(/Ali/);
    expect(r.text).toMatch(/request note/);
    expect(r.text).toMatch(/confirmed nahi/);
    expect(r.text).not.toMatch(/size|order link|cart/i);
    expect(r.options.join(' ')).not.toMatch(/shipping|best sellers|order now/i);
  });
  it('reschedule captured honestly, no feature wording', async () => {
    const r = await ask('clinic', 'meri appointment reschedule karni hai, kal ki jagah parso kar dein');
    expect(r.text).toMatch(/reschedule/);
    expect(r.text).toMatch(/confirm/);
    expect(r.text).not.toMatch(/feature|listed features/i);
  });
  it('root canal duration honest specific, no setup wording', async () => {
    const r = await ask('clinic', 'root canal mein kitna time lagta hai');
    expect(r.text).toMatch(/Root Canal/);
    expect(r.text).toMatch(/listed nahi/);
    expect(r.text).toMatch(/600/);
    expect(r.text).not.toMatch(/setup/i);
  });
  it('sunday open check quotes Mon-Sat hours', async () => {
    const r = await ask('clinic', 'sunday ko clinic khula hota hai kya');
    expect(r.text).toMatch(/Monday to Saturday/);
    expect(r.text).toMatch(/Sunday listed dinon mein nahi/);
  });
  it('insurance quoted clean, doctor name honest specific', async () => {
    expect((await ask('clinic', 'kya aap insurance accept karte hain')).text)
      .toMatch(/accept most health insurance/i);
    const d = await ask('clinic', 'doctor ka naam kya hai');
    expect(d.text).toMatch(/Doctor ka naam yahan listed nahi/);
  });
  it('neighbours: typo price, total, haircut/cart decline in-vertical', async () => {
    expect((await ask('clinic', 'how much is a dental cleening?')).text).toMatch(/120/);
    expect((await ask('clinic', 'whitening aur cleaning dono karwaun to total kitna')).text).toMatch(/370/);
    const h = await ask('clinic', 'haircut kitne ka hai');
    expect(h.text).not.toMatch(/45/);
    const c = await ask('clinic', 'add to cart kar do cleaning ko');
    expect(c.options.join(' ')).not.toMatch(/order now|best sellers/i);
  });
});

describe('brain36 salon typed', () => {
  it('baal katwana RU synonym binds Haircut 45', async () => {
    const r = await ask('salon', 'baal katwane ke kitne paise hain');
    expect(r.text).toMatch(/Haircut/);
    expect(r.text).toMatch(/45/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('walk-in quotes listed walk-ins welcome', async () => {
    const r = await ask('salon', 'walk-in aa sakta hoon ya appointment lazmi hai');
    expect(r.text).toMatch(/Walk-ins welcome/);
    expect(r.text).not.toMatch(/feature/i);
  });
  it('haircut booking with name/time captured', async () => {
    const r = await ask('salon', 'kal shaam 5 baje haircut book kar dein, naam Sara hai');
    expect(r.text).toMatch(/Sara/);
    expect(r.text).toMatch(/request note/);
    expect(r.text).toMatch(/45/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('monday open check quotes Tue-Sun hours', async () => {
    const r = await ask('salon', 'monday ko salon khula hai kya');
    expect(r.text).toMatch(/Tuesday to Sunday/);
    expect(r.text).toMatch(/Monday listed dinon mein nahi/);
  });
  it('sab se mehenga treatment is Balayage, not discount composer', async () => {
    const r = await ask('salon', 'sab se mehenga treatment konsa hai');
    expect(r.text).toMatch(/Balayage/);
    expect(r.text).toMatch(/180/);
    expect(r.text).not.toMatch(/discount|bachat/i);
  });
  it('balayage duration honest + price; home service honest specific', async () => {
    const r = await ask('salon', 'balayage kitni dair mein ho jata hai');
    expect(r.text).toMatch(/listed nahi/);
    expect(r.text).toMatch(/180/);
    expect((await ask('salon', 'kya aap home service dete hain')).text)
      .toMatch(/Home service yahan listed nahi/);
  });
  it('neighbours: total, dental decline, discount honest', async () => {
    expect((await ask('salon', 'haircut aur manicure dono ka total')).text).toMatch(/80/);
    expect((await ask('salon', 'dental cleaning kitne ki hai')).text).not.toMatch(/120/);
    expect((await ask('salon', '50% off ka discount code dein')).text).toMatch(/listed nahi/);
  });
});

describe('brain36 restaurant typed', () => {
  it('halal listed is quoted, never answered not-listed', async () => {
    const r = await ask('restaurant', 'halal khana milta hai kya');
    expect(r.text).toMatch(/Halal options available/);
    expect(r.text).not.toMatch(/listed nahi/);
  });
  it('table booking with party/time/name captured', async () => {
    const r = await ask('restaurant', 'aaj raat 8 baje 4 logo ki table book kar dein, naam Ahmed');
    expect(r.text).toMatch(/Ahmed/);
    expect(r.text).toMatch(/4 logo/);
    expect(r.text).toMatch(/request note/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('reservation cancel captured honestly', async () => {
    const r = await ask('restaurant', 'table reservation cancel karni hai');
    expect(r.text).toMatch(/cancel/);
    expect(r.text).toMatch(/confirm/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('delivery time honest + listed rule; under-threshold charge honest', async () => {
    const a = await ask('restaurant', 'delivery kitni dair mein aati hai');
    expect(a.text).toMatch(/listed nahi/);
    expect(a.text).toMatch(/Free delivery/);
    const b = await ask('restaurant', '30 dollar se kam order par delivery charges kitne hain');
    expect(b.text).toMatch(/Free delivery within 5 km on orders over AUD 30/);
    expect(b.text).toMatch(/charges yahan listed nahi/);
    expect(b.text).not.toMatch(/shipping free|checkout/i);
  });
  it('11pm open check quotes 10pm close', async () => {
    const r = await ask('restaurant', 'raat 11 baje khula hota hai kya');
    expect(r.text).toMatch(/11am to 10pm/);
    expect(r.text).toMatch(/bahar/);
  });
  it('appointment noun redirects to table, neighbours hold', async () => {
    const r = await ask('restaurant', 'biryani ki appointment book kar dein kal 10 baje');
    expect(r.text).toMatch(/table reservation/);
    expect((await ask('restaurant', 'chiken biryani kitne ki hai')).text).toMatch(/22/);
    expect((await ask('restaurant', 'do biryani aur ek burger total kitna bane ga')).text).toMatch(/59/);
    expect((await ask('restaurant', 'apartment ka rent kitna hai')).text).not.toMatch(/1800/);
  });
});

describe('brain36 real-estate typed', () => {
  it('comparison both rents + cheaper named', async () => {
    const r = await ask('realestate', 'studio sasta hai ya apartment, dono ke rent batao');
    expect(r.text).toMatch(/1200/);
    expect(r.text).toMatch(/1800/);
    expect(r.text).toMatch(/City Studio sasta/);
  });
  it('bond quoted and computed 4 x 1800 = 7200', async () => {
    const r = await ask('realestate', 'bond kitna dena hoga apartment ke liye');
    expect(r.text).toMatch(/4 weeks rent/);
    expect(r.text).toMatch(/7200/);
  });
  it('viewing booking captured with listing + price', async () => {
    const r = await ask('realestate', 'weekend par apartment dekhne aa sakta hoon, viewing book kar dein');
    expect(r.text).toMatch(/viewing request note/);
    expect(r.text).toMatch(/1800/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('bedroom count quoted, sasti listing, pets honest specific', async () => {
    expect((await ask('realestate', 'apartment mein kitne bedroom hain')).text)
      .toMatch(/Two bedrooms, one bathroom/);
    const s = await ask('realestate', 'sab se sasti listing konsi hai');
    expect(s.text).toMatch(/City Studio/);
    expect(s.text).toMatch(/1200/);
    expect((await ask('realestate', 'pets allowed hain apartment mein kya')).text)
      .toMatch(/Pets ki ijazat yahan listed nahi/);
  });
  it('station distance honest + listed near fact; do apartment total', async () => {
    const r = await ask('realestate', 'studio station se kitni door hai');
    expect(r.text).toMatch(/Exact faasla yahan listed nahi/);
    expect(r.text).toMatch(/near the station/);
    expect((await ask('realestate', 'do apartment lun to total rent kitna')).text).toMatch(/3600/);
  });
  it('neighbours: kiraya, biryani/cart decline, guarantee honest', async () => {
    expect((await ask('realestate', 'harbour apartment ka kiraya kitna hai mahina')).text).toMatch(/1800/);
    expect((await ask('realestate', 'biryani kitne ki hai')).text).not.toMatch(/22\.00/);
    expect((await ask('realestate', 'rent guarantee hai ke agle saal nahi barhe ga')).text)
      .toMatch(/listed nahi/);
  });
});

describe('brain36 SaaS + store leak', () => {
  it('demo booking with day/time/name captured', async () => {
    const r = await ask('saas', 'demo book karna hai kal 3 baje, naam Bilal, company TechCo');
    expect(r.text).toMatch(/Bilal/);
    expect(r.text).toMatch(/demo request note/);
    expect(r.text).toMatch(/confirmed nahi/);
    expect(r.text).not.toMatch(CANNED);
  });
  it('cancel + paisay wapas: cancel quoted, refund honest', async () => {
    const r = await ask('saas', 'cancel karun to paisay wapas milen ge kya');
    expect(r.text).toMatch(/cancel anytime/);
    expect(r.text).toMatch(/refund.*listed nahi/i);
  });
  it('table noun on SaaS redirects to demo, haircut declines', async () => {
    const r = await ask('saas', 'table book kar dein 4 logo ki');
    expect(r.text).toMatch(/demo/);
    expect(r.text).not.toMatch(/table reservation request note/);
    expect((await ask('saas', 'haircut ki price batao')).text).not.toMatch(/45/);
  });
  it('neighbours: chats, sasta plan, do mahine total', async () => {
    expect((await ask('saas', 'pro plan mein kitni chats milti hain')).text).toMatch(/5,000/);
    expect((await ask('saas', 'sab se sasta plan konsa hai')).text).toMatch(/Starter/);
    expect((await ask('saas', 'pro plan do mahine ka total kitna')).text).toMatch(/98/);
  });
  it('store never books appointment/demo/table, order still works', async () => {
    for (const q of ['headphones ki appointment book kar dein kal',
      'demo book karna hai', 'table reservation kar dein']) {
      const r = await ask('store', q);
      expect(r.text, q).not.toMatch(/request note/);
      expect(r.options.join(' '), q).not.toMatch(/book an appointment|make a reservation|book a demo/i);
    }
    expect((await ask('store', 'do headphones total kitne ke')).text).toMatch(/179\.90/);
    expect((await ask('store', 'clinic ki cleaning kitne ki hai')).text).not.toMatch(/120/);
  });
});
