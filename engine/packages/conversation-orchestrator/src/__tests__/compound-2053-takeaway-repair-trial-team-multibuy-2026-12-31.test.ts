import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 20:53 PKT 2026-12-31 live defects (classes):
 * (1) Takeaway-by-phone + pickup-time + delivery-radius:
 *     garbled halves ("home door tak ki price", echo
 *     declines), menu dump, duplicate shipping charge,
 *     stray listed hours. Each facet honest listed/decline
 *     once, no dump, no duplicate shipping.
 * (2) Multi-buy qty-1: "1 cooling vest aur 1 cat hammock"
 *     bound the vest to the 2-pack A$99.95, total A$169.90
 *     instead of A$129.90, garble label prefixes, no buy
 *     link. Qty-1 binds the single form, exact total
 *     equation, clean titles, listed buy links.
 * (3) Catalogue-dump suppression generalisation: repair/
 *     loaner, mattress trial/firmness, team-size/remote
 *     compounds all appended "Yahan listed services ye
 *     hain..." dumps beside garbled/dropped halves — those
 *     facet classes complete by name and never carry dumps.
 */
const REST = [
  '[DEMO Test Restaurant] Restaurant in Berlin, prices in euros.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50',
  '[Delivery] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30.',
  '[Hours] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Takeaway] Takeaway orders can be placed by phone. Pickup is ready within 20 minutes. Delivery radius is 5 km from the restaurant.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 199.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 79.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 99.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 14.99',
].join('\n\n');
const ELEC_REPAIR = `${ELEC}\n\n[Repairs] Repair service is available for laptops. Repairs take 5 business days. A loaner laptop is provided during repair.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 649',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 79',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 129',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
].join('\n\n');
const FURN_TRIAL = `${FURN}\n\n[Mattress trial] Mattresses come with 100 trial nights at home. Firmness options are soft, medium and firm.`;
const CONS = [
  '[DEMO Test Consultant] Consulting services, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call (free)\nPrice: USD 0',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_TEAM = `${CONS}\n\n[Team] Our team has 12 team members. Project work is done remotely, with onsite office days by arrangement.`;
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound2053 takeaway + pickup time + delivery radius', () => {
  it('rest exact: each facet once, Berlin scope kept, no dump/duplicate shipping/hours', async () => {
    const o = await ask('takeaway order phone par de sakte hain kya aur pickup mein kitna time lagta hai, aur home delivery kitni door tak hoti hai?', REST, REST_P);
    console.log('REST TAKEAWAY =>', o.responseText);
    expect(o.responseText).toMatch(/takeaway order phone par/i);
    expect(count(o.responseText, /takeaway order phone par de sakte hain ya nahi/gi)).toBe(1);
    expect(o.responseText).toMatch(/pickup ready honay mein kitna time/i);
    expect(o.responseText).toMatch(/delivery radius/i);
    expect(o.responseText).toMatch(/Berlin/);
    expect(count(o.responseText, /2\.95/g)).toBe(1);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(/home door tak ki price|listed hours|shipping charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed takeaway/pickup/radius quoted, no declines', async () => {
    const o = await ask('takeaway order phone par de sakte hain kya aur pickup mein kitna time lagta hai, aur home delivery kitni door tak hoti hai?', REST_LISTED, REST_P);
    console.log('REST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/takeaway|phone/i);
    expect(o.responseText).toMatch(/20 minutes|pickup ready/i);
    expect(o.responseText).toMatch(/5 km|radius/i);
    expect(o.responseText).not.toMatch(/pickup ready honay mein kitna time[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'can I order takeaway by phone, how long does pickup take, and how far do you deliver?',
    'phone par takeaway order ho jayega kya, collection ready honay mein kitna time lagega, aur delivery area kya hai?',
  ])('unseen neighbour, all halves clean: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('TAKEAWAY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/takeaway/i);
    expect(o.responseText).toMatch(/pickup|collection/i);
    expect(o.responseText).toMatch(/delivery radius|delivery area|how far|kitni door/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine hours ask keeps its hours', async () => {
    const o = await ask('opening hours kya hain, kab khulta hai?', REST, REST_P);
    console.log('REST HOURS GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/tuesday|12pm|hours|khulta/i);
  });
  it('guard: explicit menu ask keeps its menu', async () => {
    const o = await ask('menu mein kya kya hai, list bata dein?', REST, REST_P);
    console.log('REST MENU GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/pizza|menu|spaghetti/i);
  });
});

describe('compound2053 repair + loaner', () => {
  it('elec exact: repair + loaner named once, no smash/duration/echo/dump', async () => {
    const o = await ask('agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?', ELEC, ELEC_P);
    console.log('ELEC REPAIR =>', o.responseText);
    expect(o.responseText).toMatch(/repair service/i);
    expect(o.responseText).toMatch(/loaner/i);
    expect(count(o.responseText, /loaner[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(/smash repair|laptop stand ki duration|agar laptop kharab jaye/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed repair + timeframe + loaner quoted', async () => {
    const o = await ask('agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?', ELEC_REPAIR, ELEC_P);
    console.log('ELEC REPAIR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/5 business days|loaner/i);
    expect(o.responseText).not.toMatch(/repair service\/timeframe yahan listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'if my laptop breaks, do you offer a repair service, how many days does it take, and do I get a loaner during repair?',
    'laptop repair karte hain kya, repair mein kitne din lagein ge, aur temporary replacement milta hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('REPAIR NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/loaner|temporary replacement/i);
    expect(o.responseText).not.toMatch(/smash repair/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound2053 mattress trial + firmness', () => {
  it('furn exact: trial + firmness both named clean, no dump', async () => {
    const o = await ask('mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?', FURN, FURN_P);
    console.log('FURN TRIAL =>', o.responseText);
    expect(o.responseText).toMatch(/trial nights/i);
    expect(o.responseText).toMatch(/firmness soft ya hard choose/i);
    expect(o.responseText).not.toMatch(/firmness soft hard choose yahan/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed trial nights + firmness options quoted', async () => {
    const o = await ask('mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?', FURN_TRIAL, FURN_P);
    console.log('FURN TRIAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/100 trial nights|trial nights/i);
    expect(o.responseText).toMatch(/firmness|soft, medium/i);
    expect(o.responseText).not.toMatch(/trial nights\/test[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'do mattresses come with trial nights to test at home, and can I choose soft or hard firmness?',
    'ghar par test karne ke liye home trial milta hai kya, aur firmness choose kar sakte hain kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('TRIAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/firmness/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound2053 team size + remote mode', () => {
  it('cons exact: team size + remote named, no effectiveness garble/echo/dump', async () => {
    const o = await ask('mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?', CONS, CONS_P);
    console.log('CONS TEAM =>', o.responseText);
    expect(o.responseText).toMatch(/team\/staff ki tadaad|team size/i);
    expect(o.responseText).toMatch(/remote\/onsite/i);
    expect(o.responseText).not.toMatch(/kitna effective|hamari office kaam sab/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed team count + remote work quoted', async () => {
    const o = await ask('mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?', CONS_TEAM, CONS_P);
    console.log('CONS TEAM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/12 team members|team/i);
    expect(o.responseText).toMatch(/remote/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'how many people will work on my project team, and do you work onsite at our office or is it all remote?',
    'project team mein kitne log honge, aur kaam remote hoga ya office aa kar?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('TEAM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).toMatch(/remote/i);
    expect(o.responseText).not.toMatch(/kitna effective/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: group booking capacity is not team size', async () => {
    const o = await ask('kya 20 logon ki group booking par deposit dena hota hai, aur bill split kar ke alag alag pay kar sakte hain kya?', REST, REST_P);
    console.log('REST GROUP GUARD =>', o.responseText);
    expect(o.responseText).not.toMatch(/team\/staff ki tadaad/i);
  });
});

describe('compound2053 multi-buy qty-1 single binding', () => {
  it('wag exact: 1 vest + 1 hammock = 59.95 + 69.95 = 129.90 + both links', async () => {
    const o = await ask('1 cooling vest aur 1 cat hammock dono lene hain, total kitna hoga aur buy link bhej dein', WAG, WAG_P);
    console.log('WAG MULTI1 =>', o.responseText);
    expect(o.responseText).toContain('A$59.95');
    expect(o.responseText).toContain('A$69.95');
    expect(o.responseText).toContain('A$129.90');
    expect(o.responseText).not.toContain('A$169.90');
    expect(o.responseText).not.toMatch(/2-pack value|AEDT|Edit /i);
    expect(o.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('guard: 2 vests + 1 hammock still binds 2-pack 169.90', async () => {
    const o = await ask('mujhe 2 cooling vests aur 1 cat hammock khareedna hai, total batao aur buy link do', WAG, WAG_P);
    console.log('WAG MULTI2 GUARD =>', o.responseText);
    expect(o.responseText).toContain('A$169.90');
  });
  it('guard: 2 bandanas + 1 vest still binds bandana 2-pack 84.90', async () => {
    const o = await ask('mujhe 2 bandanas aur 1 cooling vest chahiye, total aur buy link do', WAG, WAG_P);
    console.log('WAG BANDANA GUARD =>', o.responseText);
    expect(o.responseText).toContain('A$84.90');
    expect(o.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
  });
  it.each([
    'I want 1 cooling vest and 1 cat hammock, what is the total and send buy links',
    'ek cooling vest aur ek cat hammock lena hai, total batao aur buy link do',
  ])('unseen neighbour qty-1 clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('MULTI NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('129.90');
    expect(o.responseText).not.toContain('169.90');
    expect(o.responseText).toMatch(/wagbreeze\.store\/products\//);
  });
});

describe('compound2053 live replies repaired', () => {
  it('live replies: garble/dump/duplicate stripped, facets + equation repaired', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['takeaway order phone par de sakte hain kya aur pickup mein kitna time lagta hai, aur home delivery kitni door tak hoti hai?',
        'Ghar delivery ho jayegi ya nahi — yahan ye listed hai: Delivery within Berlin costs EUR 2.95 per order. Us time par pickup ho jayega ya nahi yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed ye hai: Delivery is free on orders over EUR 30. Listed hours: We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Team se confirm kar dein — main team se connect kar dunga. home door tak ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. takeaway order phone yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Margherita Pizza EUR 12.50, Pepperoni Pizza EUR 15.50, Spaghetti Pomodoro EUR 14, Caesar Salad EUR 9, Tiramisu EUR 6.50. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga. Shipping charge EUR 2.95 hai — EUR 30 se zyada ke orders par shipping free hai.',
        REST, [/takeaway order phone par/i, /pickup ready/i, /delivery radius/i, /Berlin/], [DUMP, /home door tak ki price/i, /shipping charge/i, /listed hours/i]],
      ['agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?',
        'Smash repair ka timeframe yahan listed nahi hai, is liye main is ka price, guarantee, timeframe, excess, warranty ya wada confirm nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga. Laptop Stand ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga. agar laptop kharab jaye yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Wireless Headphones, Noise-Cancelling Headphones, Bluetooth Speaker, Smart Speaker, USB-C Cable. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        ELEC, [/repair service/i, /loaner/i], [DUMP, /smash repair/i, /duration/i]],
      ['mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?',
        'Firmness soft hard choose yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        FURN, [/trial nights/i, /firmness soft ya hard choose/i], [DUMP]],
      ['mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?',
        'Kitna effective hai is ka proof ya percentage yahan listed nahi hai, is liye main asar ka dawa invent nahi karunga. hamari office kaam sab yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        CONS, [/team\/staff ki tadaad/i, /remote\/onsite/i], [DUMP, /kitna effective/i]],
      ['1 cooling vest aur 1 cat hammock dono lene hain, total kitna hoga aur buy link bhej dein',
        'Edit 2-pack value Dog Cooling Vest A$99.95 + AEDT WagBreeze Australia Cat Window Hammock A$69.95 — total A$169.90 bane ga, listed prices ke hisaab se.',
        WAG, [/Dog Cooling Vest A\$59\.95/, /Cat Window Hammock A\$69\.95/, /total A\$129\.90/, /dog-cooling-vest/, /cat-window-hammock/], [/AEDT/, /169\.90/, /2-pack value/i]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR2053 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
      expect(count(out.text, /2\.95/g)).toBeLessThanOrEqual(1);
    }
  });
});
