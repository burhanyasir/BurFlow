import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain37 — brain36 residuals: education vertical (first probe),
 * bare booking asks + multi-turn slot-filling, split-shift /
 * per-day hours, wider Roman-Urdu service synonyms. 41-probe
 * sweep on brain36 HEAD 30332d0 (education 16, multi-turn 10
 * sequences, split/per-day hours 8, RU synonyms 7): education
 * fees/online/certificate/trial canned or wrong not-listed,
 * every slot turn canned, Saturday/Sunday per-day hours answered
 * not-listed, 9pm dinner hours answered outside, facial/malish/
 * rang canned, paon-nakhun answered not-listed though pedicure
 * listed. Generic core, own-KB only, capture-not-confirm.
 */
const T: Record<string, any> = {
  education: { profile: { companyName: 'BrightPath Academy', businessType: 'education academy' },
    kb: `[Courses] Product: IELTS Preparation\nPrice: AUD 450\n[Courses] Product: Web Development Bootcamp\nPrice: AUD 1200\n[Courses] Product: Kids Coding\nPrice: AUD 300\nBatches run Monday to Friday, morning batch 9am to 11am and evening batch 6pm to 8pm. Classes available online and on campus. Certificate issued on completion of the course. Admission open for the January intake. Free trial class available for new students. Book counselling to choose a course.` },
  clinic: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: `[Services] Product: Dental Cleaning\nPrice: AUD 120\n[Services] Product: Teeth Whitening\nPrice: AUD 250\nAppointments available Monday to Saturday, 9am to 6pm. Book an appointment for a checkup.` },
  clinicSplit: { profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: `[Services] Product: Dental Cleaning\nPrice: AUD 120\nOpen Monday to Friday, 9am to 1pm and 4pm to 8pm. Saturday 10am to 2pm. Sunday closed. Book an appointment for a checkup.` },
  salon: { profile: { companyName: 'Glow Studio', businessType: 'hair salon' },
    kb: `[Services] Product: Haircut\nPrice: AUD 45\n[Services] Product: Facial Treatment\nPrice: AUD 90\n[Services] Product: Swedish Massage\nPrice: AUD 70\n[Services] Product: Pedicure\nPrice: AUD 40\n[Services] Product: Hair Colouring\nPrice: AUD 120\nWalk-ins welcome, appointments preferred. Open Tuesday to Sunday, 10am to 8pm.` },
  salonSplit: { profile: { companyName: 'Glow Studio', businessType: 'hair salon' },
    kb: `[Services] Product: Haircut\nPrice: AUD 45\nOpen Tuesday to Friday 10am to 7pm, Saturday 9am to 5pm, Sunday 11am to 4pm, Monday closed.` },
  restaurant: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: `[Menu] Product: Chicken Biryani\nPrice: AUD 22\nBook a table for dining. Opening hours 11am to 10pm daily.` },
  restaurantSplit: { profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: `[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOpening hours Monday to Sunday, lunch 11am to 3pm and dinner 5pm to 10pm. Book a table for dining.` },
  store: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.myshopify.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: AUD 89.95\nAdd to cart. Free shipping Australia-wide.` },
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
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}
async function seq(v: string, msgs: string[]) {
  const turns: any[] = []; const outs: string[] = [];
  for (const m of msgs) {
    const r = await ask(v, m, turns);
    outs.push(r.text);
    turns.push({ message: m, response: r.text });
  }
  return outs;
}

describe('brain37 education typed', () => {
  it('course fees bind by title token and abbreviation prefix', async () => {
    const a = await ask('education', 'IELTS course ki fees kitni hai');
    expect(a.text).toMatch(/IELTS Preparation/);
    expect(a.text).toMatch(/450/);
    expect(a.text).not.toMatch(CANNED);
    expect((await ask('education', 'ielts prep ki fees batao pls')).text).toMatch(/450/);
    expect((await ask('education', 'web development bootcamp ka price batao')).text).toMatch(/1200/);
  });
  it('counselling and trial booking captured with own label, not confirmed', async () => {
    const a = await ask('education', 'admission lena hai, kal counselling book kar dein, mera naam Zain hai');
    expect(a.text).toMatch(/counselling request note/);
    expect(a.text).toMatch(/Zain/);
    expect(a.text).toMatch(/confirmed nahi/);
    const b = await ask('education', 'trial class book karni hai parso shaam 6 baje, naam Fatima');
    expect(b.text).toMatch(/trial class request note/);
    expect(b.text).toMatch(/Fatima/);
  });
  it('batch timings, online/campus, certificate, free trial quoted from KB', async () => {
    expect((await ask('education', 'batch timings kya hain, subah wala batch kitne baje hota hai')).text)
      .toMatch(/morning batch 9am to 11am/);
    const o = await ask('education', 'classes online hoti hain ya campus par aana parega');
    expect(o.text).toMatch(/online and on campus/);
    expect(o.text).not.toMatch(CANNED);
    const c = await ask('education', 'course ke end par certificate milta hai kya');
    expect(c.text).toMatch(/Certificate issued on completion/);
    expect(c.text).not.toMatch(/listed nahi/);
    expect((await ask('education', 'free trial class milti hai kya naye students ko')).text)
      .toMatch(/Free trial class available/);
  });
  it('scholarship and refund honest specific, no discount/return wording', async () => {
    const s = await ask('education', 'scholarship milti hai kya, kitni discount milegi fees mein');
    expect(s.text).toMatch(/Scholarship yahan listed nahi/);
    const r = await ask('education', 'fees wapas milti hain agar course chor dun to, refund policy kya hai');
    expect(r.text).toMatch(/refund.*listed nahi/i);
    expect(r.text).not.toMatch(/return\/refund/);
  });
  it('sasta course, total fees, duration unit-neutral', async () => {
    const s = await ask('education', 'sab se sasta course konsa hai');
    expect(s.text).toMatch(/Kids Coding/);
    expect(s.text).toMatch(/300/);
    expect(s.text).not.toMatch(/listed product/);
    expect((await ask('education', 'kids coding aur IELTS dono ki total fees kitni bane gi')).text)
      .toMatch(/750/);
    const d = await ask('education', 'course kitne mahine ka hai, duration kitni hai IELTS ki');
    expect(d.text).toMatch(/duration.*listed nahi/i);
    expect(d.text).toMatch(/450/);
    expect(d.text).not.toMatch(/minutes ka andaza/);
  });
  it('cross-vertical table/appointment redirect, no foreign capture or price leak', async () => {
    const t = await ask('education', 'table book kar dein 4 logo ki kal raat 8 baje');
    expect(t.text).toMatch(/table book nahi hoti/);
    expect(t.text).not.toMatch(/table reservation request note/);
    const a = await ask('education', 'appointment book kar dein kal 10 baje cleaning ke liye');
    expect(a.text).toMatch(/appointment book nahi hoti/);
    expect(a.text).not.toMatch(/120/);
  });
});

describe('brain37 multi-turn slot-filling', () => {
  it('bare appointment -> name -> day/time captures, never confirmed', async () => {
    const outs = await seq('clinic', ['appointment chahiye', 'mera naam Ali hai', 'kal subah 10 baje']);
    expect(outs[0]).toMatch(/apna naam bata dein/);
    expect(outs[0]).not.toMatch(CANNED);
    expect(outs[1]).toMatch(/naam Ali/);
    expect(outs[1]).toMatch(/din aur time/);
    expect(outs[2]).toMatch(/appointment request note/);
    expect(outs[2]).toMatch(/Ali/);
    expect(outs[2]).toMatch(/confirmed nahi/);
  });
  it('bare ask then time+service captures with service price', async () => {
    const outs = await seq('clinic', ['appointment chahiye', 'kal subah 10 baje cleaning ke liye']);
    expect(outs[1]).toMatch(/Dental Cleaning/);
    expect(outs[1]).toMatch(/request note/);
    expect(outs[1]).toMatch(/120/);
  });
  it('filler ok/yes never captured as name, missing slot re-asked', async () => {
    const outs = await seq('clinic', ['mujhe appointment chahiye', 'ok', 'Ali', 'kal 10 baje']);
    expect(outs[1]).toMatch(/apna naam bata dein/);
    expect(outs[1]).not.toMatch(/naam Ok|naam ok/);
    expect(outs[2]).toMatch(/naam Ali/);
    expect(outs[3]).toMatch(/request note/);
    const yes = await seq('clinic', ['appointment chahiye', 'yes']);
    expect(yes[1]).toMatch(/apna naam bata dein/);
    expect(yes[1]).not.toMatch(CANNED);
  });
  it('negated cancel mid-flow captures cancellation', async () => {
    const outs = await seq('clinic',
      ['appointment chahiye kal 10 baje', 'nahi rehne do, cancel kar do appointment']);
    expect(outs[0]).toMatch(/request note/);
    expect(outs[1]).toMatch(/cancel ki request/);
    expect(outs[1]).toMatch(/cancelled confirm nahi/);
    expect(outs[1]).not.toMatch(CANNED);
  });
  it('topic switch mid-slot answers price, slot stays pending', async () => {
    const outs = await seq('clinic',
      ['appointment chahiye', 'pehle ye batao cleaning ki price kitni hai', 'mera naam Ali hai, kal 10 baje']);
    expect(outs[1]).toMatch(/120/);
    expect(outs[2]).toMatch(/request note/);
    expect(outs[2]).toMatch(/Ali/);
  });
  it('salon, education admission and restaurant party slot-fill', async () => {
    const salon = await seq('salon', ['haircut book karna hai', 'naam Sara hai, kal shaam 5 baje']);
    expect(salon[0]).toMatch(/Haircut/);
    expect(salon[0]).not.toMatch(CANNED);
    expect(salon[1]).toMatch(/request note/);
    expect(salon[1]).toMatch(/Sara/);
    const edu = await seq('education',
      ['admission chahiye', 'mera naam Zain hai', 'kal counselling ke liye aa jaunga']);
    expect(edu[0]).toMatch(/admission ki request/);
    expect(edu[2]).toMatch(/admission request note/);
    expect(edu[2]).toMatch(/Zain/);
    const rest = await seq('restaurant',
      ['table book karni hai', '4 log hain, aaj raat 8 baje, naam Ahmed']);
    expect(rest[0]).toMatch(/table reservation ki request/);
    expect(rest[1]).toMatch(/4 logo/);
    expect(rest[1]).toMatch(/Ahmed/);
    expect(rest[1]).toMatch(/request note/);
  });
  it('noun+details without verb captures; contact turn noted, not re-asked', async () => {
    const outs = await seq('clinic',
      ['kal 10 baje appointment, naam Ali', 'phone number 0400 123 456 hai']);
    expect(outs[0]).toMatch(/request note/);
    expect(outs[0]).toMatch(/Ali/);
    expect(outs[1]).toMatch(/Contact bhi note/);
    expect(outs[1]).not.toMatch(/phone number listed nahi/);
  });
  it('neighbours: store bare booking never captures, clinic cart no store chips', async () => {
    const s = await ask('store', 'appointment chahiye');
    expect(s.text).not.toMatch(/request note|apna naam bata dein/);
    const c = await ask('clinic', 'add to cart kar do cleaning ko');
    expect(c.options.join(' ')).not.toMatch(/order now|best sellers/i);
    expect((await ask('clinic', 'how much is a dental cleening?')).text).toMatch(/120/);
  });
});

describe('brain37 split-shift and per-day hours', () => {
  it('split-shift clinic: gap outside, evening inside, Saturday own hours, Sunday closed', async () => {
    const gap = await ask('clinicSplit', 'dopahar 2 baje clinic khula hota hai kya');
    expect(gap.text).toMatch(/bahar/);
    expect(gap.text).toMatch(/4pm to 8pm/);
    const eve = await ask('clinicSplit', 'shaam 5 baje khula hai kya clinic');
    expect(eve.text).toMatch(/andar aata hai/);
    const sat = await ask('clinicSplit', 'saturday ko kitne baje tak khula hai');
    expect(sat.text).toMatch(/Saturday ko listed timings 10am to 2pm/);
    expect(sat.text).not.toMatch(/listed dinon mein nahi/);
    const sun = await ask('clinicSplit', 'sunday ko khula hai kya');
    expect(sun.text).toMatch(/Sunday ko band listed/);
  });
  it('per-day salon: Sunday own hours, Saturday evening outside its own close', async () => {
    const sun = await ask('salonSplit', 'sunday ko salon kitne baje khulta hai, timings kya hain');
    expect(sun.text).toMatch(/Sunday ko listed timings 11am to 4pm/);
    expect(sun.text).not.toMatch(/listed dinon mein nahi/);
    const sat = await ask('salonSplit', 'saturday shaam 6 baje khula hota hai kya salon');
    expect(sat.text).toMatch(/bahar/);
    expect(sat.text).toMatch(/9am to 5pm/);
    expect(sat.text).not.toMatch(/listed dinon mein nahi/);
  });
  it('split restaurant lunch/dinner: 4pm gap outside, 9pm inside', async () => {
    const gap = await ask('restaurantSplit', 'dopahar 4 baje khana milta hai kya, khula hota hai');
    expect(gap.text).toMatch(/bahar/);
    const night = await ask('restaurantSplit', 'raat 9 baje khula hai kya');
    expect(night.text).toMatch(/andar aata hai/);
    expect(night.text).toMatch(/5pm to 10pm/);
  });
  it('neighbours: plain day-range and daily close verdicts hold', async () => {
    const sun = await ask('clinic', 'sunday ko clinic khula hota hai kya');
    expect(sun.text).toMatch(/Monday to Saturday/);
    expect(sun.text).toMatch(/Sunday listed dinon mein nahi/);
    const mon = await ask('salon', 'monday ko salon khula hai kya');
    expect(mon.text).toMatch(/Monday listed dinon mein nahi/);
  });
});

describe('brain37 Roman-Urdu service synonyms', () => {
  it('facial, chehre ki safai, malish, paon nakhun, baalon rang bind own-KB titles', async () => {
    expect((await ask('salon', 'facial karwana hai, kitne ka hai')).text).toMatch(/Facial Treatment/);
    expect((await ask('salon', 'facial karwana hai, kitne ka hai')).text).toMatch(/90/);
    expect((await ask('salon', 'chehre ki safai karwani hai, price batao')).text).toMatch(/90/);
    const malish = await ask('salon', 'jism ki malish karwani hai, kitne paise lagen ge');
    expect(malish.text).toMatch(/Swedish Massage/);
    expect(malish.text).toMatch(/70/);
    const paon = await ask('salon', 'paon ke nakhun saaf karwane hain, kitne ke hain');
    expect(paon.text).toMatch(/Pedicure/);
    expect(paon.text).toMatch(/40/);
    expect(paon.text).not.toMatch(/listed nahi/);
    const rang = await ask('salon', 'baalon mein rang karwana hai, kitna kharcha aayega');
    expect(rang.text).toMatch(/Hair Colouring/);
    expect(rang.text).toMatch(/120/);
  });
  it('synonym total keeps multi-item composer; neighbours hold', async () => {
    expect((await ask('salon', 'facial aur massage dono ka total kitna bane ga')).text).toMatch(/160/);
    expect((await ask('salon', 'baal katwane ke kitne paise hain')).text).toMatch(/45/);
    expect((await ask('salon', 'dental cleaning kitne ki hai')).text).not.toMatch(/120\.00/);
    expect((await ask('clinic', 'daant safai ki fees kitni hai')).text).toMatch(/120/);
  });
});
