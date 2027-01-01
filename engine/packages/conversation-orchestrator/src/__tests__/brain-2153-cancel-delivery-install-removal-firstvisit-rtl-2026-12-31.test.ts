import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 21:53 PKT 2026-12-31 live defects (classes):
 * (1) HOME cancel: refund half answered, widget-after-cancel
 *     timing half dropped. Post-cancel access is its own
 *     facet: quote a listed access period, else decline it.
 * (2) WAG delivery compare: dispatch + estimate given, the
 *     Sydney-vs-Perth same-time half never addressed and the
 *     delivery line duplicated. City-compare is its own
 *     facet; the estimate ships once.
 * (3) ELEC installation: warranty ok, home installation
 *     misparsed as an installation CHARGE + services dump.
 *     Installation-service availability is its own facet,
 *     no charge assumed, no catalogue dump.
 * (4) FURN removal: delivery + assembly quoted, old-sofa
 *     removal dropped + sofa price dump. Removal facet
 *     honest, product dump suppressed.
 * (5) DENT first visit: insurance honest, first-visit half
 *     dropped + services dump. What-to-expect facet, no dump.
 * (6) HOME languages: 26 languages ok, Arabic RTL half not
 *     explicit + a price garble tail. RTL answered from KB
 *     or honestly declined; no price facet for language asks.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Cancellation] Cancel anytime. No lock-in contract.',
  '[Languages] The widget supports 26 languages.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[After cancellation] After cancellation, the widget stays active until the end of the current billing period.\n\n[RTL] Arabic is supported with full right-to-left (RTL) layout.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days. Delivery estimate is 7-17 business days after dispatch.',
].join('\n\n');
const WAG_CITY = `${WAG}\n\n[City delivery] Delivery to Sydney takes 2-4 business days. Delivery to Perth takes 5-8 business days.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 79.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_INSTALL = `${ELEC}\n\n[Installation] Home installation service is available for laptops and TVs, booked after purchase.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery within UK mainland costs GBP 29 per order.',
].join('\n\n');
const FURN_REMOVAL = `${FURN}\n\n[Removal] Old sofa removal and disposal service is available for GBP 39 when your new sofa is delivered.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[Root Canal] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_FIRST = `${DENT}\n\n[First visit] At your first visit, the dentist does a full examination and discusses treatment options with you.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('brain2153 cancel refund + widget-after-cancel timing', () => {
  it('home exact: refund + post-cancel widget timing both named, never invented', async () => {
    const o = await ask('agar plan cancel kar dun tu refund milta hai kya, aur cancel karne ke baad widget foran band ho jata hai ya month end tak chalta hai?', HOME, HOME_P);
    console.log('HOME CANCEL =>', o.responseText);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/cancel karne ke baad|after cancellation|post-cancel/i);
    expect(o.responseText).toMatch(/widget/i);
    expect(o.responseText).toMatch(/(cancel karne ke baad|after cancellation|post-cancel)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/month end tak chalta hai|foran band ho jata hai(?! ya)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed post-cancel access period quoted', async () => {
    const o = await ask('agar plan cancel kar dun tu refund milta hai kya, aur cancel karne ke baad widget foran band ho jata hai ya month end tak chalta hai?', HOME_LISTED, HOME_P);
    console.log('HOME CANCEL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/end of the current billing period|billing period/i);
    expect(o.responseText).not.toMatch(/(cancel karne ke baad|after cancellation)[^.]*listed nahi/i);
  });
  it.each([
    'if I cancel my plan do I get a refund, and does the widget stop immediately or stay active until the end of the month?',
    'subscription cancel karne ke baad access kab tak rehta hai, aur refund policy kya hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('CANCEL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/widget|access/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: plain cancel-anytime ask keeps its answer, no timing invented', async () => {
    const o = await ask('kya main kabhi bhi plan cancel kar sakta hoon, lock-in hai kya?', HOME, HOME_P);
    console.log('HOME CANCEL GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).not.toMatch(/month end tak|end of the current billing period/i);
  });
});

describe('brain2153 delivery days + city compare', () => {
  it('wag exact: days kept, Sydney/Perth compare addressed, no duplicate delivery line', async () => {
    const o = await ask('Australia mein delivery mein kitne din lagte hain, aur Sydney aur Perth dono mein same time hai kya?', WAG, WAG_P);
    console.log('WAG DELIVERY COMPARE =>', o.responseText);
    expect(o.responseText).toMatch(/1-3|7-17/);
    expect(o.responseText).toMatch(/Sydney/i);
    expect(o.responseText).toMatch(/Perth/i);
    expect(o.responseText).toMatch(/city|sheher/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(count(o.responseText, /7-17/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(/dono mein same time hai(?! kya)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed per-city times quoted', async () => {
    const o = await ask('Australia mein delivery mein kitne din lagte hain, aur Sydney aur Perth dono mein same time hai kya?', WAG_CITY, WAG_P);
    console.log('WAG CITY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/Sydney[^.]*2-4|2-4[^.]*Sydney/i);
    expect(o.responseText).toMatch(/Perth[^.]*5-8|5-8[^.]*Perth/i);
    expect(o.responseText).not.toMatch(/city[^.]*listed nahi|sheher[^.]*listed nahi/i);
  });
  it.each([
    'how many days does delivery take in Australia, and is it the same time for Sydney and Perth?',
    'delivery kitne din mein hoti hai, aur Melbourne aur Brisbane mein bhi utna hi time lagta hai kya?',
  ])('unseen neighbour, compare half clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('DELIVERY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).toMatch(/Sydney|Melbourne/i);
    expect(o.responseText).toMatch(/Perth|Brisbane/i);
    expect(o.responseText).toMatch(/city|sheher/i);
    expect(count(o.responseText, /7-17/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: plain delivery-days ask keeps its estimate once', async () => {
    const o = await ask('delivery mein kitne din lagte hain?', WAG, WAG_P);
    console.log('WAG DELIVERY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/1-3|7-17|dispatch/i);
    expect(count(o.responseText, /7-17/g)).toBeLessThanOrEqual(1);
  });
});

describe('brain2153 warranty + home installation service', () => {
  it('elec exact: warranty kept, installation availability named, no charge garble/dump', async () => {
    const o = await ask('laptop par warranty kitni hai, aur kya aap ghar par installation bhi kar dete hain?', ELEC, ELEC_P);
    console.log('ELEC INSTALL =>', o.responseText);
    expect(o.responseText).toMatch(/2-year|2 saal|warranty/i);
    expect(o.responseText).toMatch(/installation/i);
    expect(o.responseText).toMatch(/installation[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/installation charge/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed home installation service quoted, no charge invented', async () => {
    const o = await ask('laptop par warranty kitni hai, aur kya aap ghar par installation bhi kar dete hain?', ELEC_INSTALL, ELEC_P);
    console.log('ELEC INSTALL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/home installation service is available/i);
    expect(o.responseText).not.toMatch(/installation[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'how long is the warranty on the laptop, and do you also install it at home?',
    'warranty kitne saal ki hai, aur installation service ghar par milti hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('INSTALL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).toMatch(/installation|install/i);
    expect(o.responseText).not.toMatch(/installation charge/i);
    expect(o.responseText).not.toMatch(/how long setup|exact install steps/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine installation-charge ask may name the charge half', async () => {
    const o = await ask('installation ka charge kitna hai, aur warranty kitni hai?', ELEC, ELEC_P);
    console.log('ELEC INSTALL CHARGE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/installation/i);
    expect(o.responseText).toMatch(/warranty/i);
  });
});

describe('brain2153 delivery/assembly included + old-sofa removal', () => {
  it('furn exact: delivery + assembly kept, removal named, no sofa price dump', async () => {
    const o = await ask('sofa ki delivery aur assembly dono included hain kya, aur purana sofa uthane ki service hai kya?', FURN, FURN_P);
    console.log('FURN REMOVAL =>', o.responseText);
    expect(o.responseText).toMatch(/GBP 29|29/);
    expect(o.responseText).toMatch(/GBP 49|49/);
    expect(o.responseText).toMatch(/purana|old-item removal|removal/i);
    expect(o.responseText).toMatch(/(purana|old-item removal|removal)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed old-sofa removal quoted', async () => {
    const o = await ask('sofa ki delivery aur assembly dono included hain kya, aur purana sofa uthane ki service hai kya?', FURN_REMOVAL, FURN_P);
    console.log('FURN REMOVAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/removal[^.]*GBP 39|GBP 39[^.]*removal/i);
    expect(o.responseText).not.toMatch(/(old-item removal|removal\/disposal)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
  });
  it.each([
    'are sofa delivery and assembly both included, and do you take away my old sofa?',
    'delivery aur assembly ke charges kya hain, aur purana furniture uthane ki service milti hai kya?',
  ])('unseen neighbour, removal half clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('REMOVAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/delivery|assembly/i);
    expect(o.responseText).toMatch(/purana|old|removal|take away/i);
    expect(o.responseText).not.toMatch(/GBP 799/);
    expect(o.responseText).not.toMatch(/away old sofa is not/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2153 first visit + insurance', () => {
  it('dent exact: first-visit named, insurance honest, no services dump', async () => {
    const o = await ask('pehli visit par kya hota hai, aur kya aap insurance accept karte hain?', DENT, DENT_P);
    console.log('DENT FIRST VISIT =>', o.responseText);
    expect(o.responseText).toMatch(/pehli visit|first visit/i);
    expect(o.responseText).toMatch(/(pehli visit|first visit)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed first-visit examination quoted', async () => {
    const o = await ask('pehli visit par kya hota hai, aur kya aap insurance accept karte hain?', DENT_FIRST, DENT_P);
    console.log('DENT FIRST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/examination/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(/(pehli visit|first visit)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'what happens at the first visit, and do you accept insurance?',
    'pehli appointment mein kya hota hai, aur insurance chalega kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('FIRST VISIT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/pehli|first/i);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2153 languages count + Arabic RTL', () => {
  it('home exact: 26 languages kept, RTL half explicit, no price garble tail', async () => {
    const o = await ask('widget kitni languages support karta hai, aur Arabic RTL bhi hai kya?', HOME, HOME_P);
    console.log('HOME RTL =>', o.responseText);
    expect(o.responseText).toMatch(/26/);
    expect(o.responseText).toMatch(/arabic/i);
    expect(o.responseText).toMatch(/rtl/i);
    expect(o.responseText).toMatch(/(arabic|rtl)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/ki price listed nahi|price[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed Arabic RTL quoted beside the count', async () => {
    const o = await ask('widget kitni languages support karta hai, aur Arabic RTL bhi hai kya?', HOME_LISTED, HOME_P);
    console.log('HOME RTL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/26/);
    expect(o.responseText).toMatch(/right-to-left|rtl/i);
    expect(o.responseText).not.toMatch(/(arabic|rtl)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/ki price listed nahi/i);
  });
  it.each([
    'how many languages does the widget support, and is Arabic RTL supported too?',
    'kitni zubanein support hoti hain, aur Urdu RTL layout bhi hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('RTL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/26|languages|zubanein/i);
    expect(o.responseText).toMatch(/rtl/i);
    expect(o.responseText).not.toMatch(/ki price listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine plan-price ask beside languages keeps its price', async () => {
    const o = await ask('widget kitni languages support karta hai, aur Starter plan ki price kya hai?', HOME, HOME_P);
    console.log('HOME LANG PRICE GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/26/);
    expect(o.responseText).toMatch(/\$29/);
  });
});

describe('brain2153 live replies repaired', () => {
  it('live replies: dropped halves completed, garble/dump/duplicate stripped', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['agar plan cancel kar dun tu refund milta hai kya, aur cancel karne ke baad widget foran band ho jata hai ya month end tak chalta hai?',
        'Aap kabhi bhi cancel kar sakte hain, lock-in nahi hai. Refund milega ya nahi, ye yahan listed nahi hai, is liye main refund ka wada nahi kar sakta.',
        HOME, [/refund/i, /cancel karne ke baad/i, /widget/i], [/month end tak chalta hai(?! ya)/i]],
      ['Australia mein delivery mein kitne din lagte hain, aur Sydney aur Perth dono mein same time hai kya?',
        'Orders dispatched within 1-3 business days. Delivery estimate is 7-17 business days after dispatch. Delivery estimate 7-17 business days hai.',
        WAG, [/Sydney/i, /Perth/i, /city|sheher/i], []],
      ['laptop par warranty kitni hai, aur kya aap ghar par installation bhi kar dete hain?',
        'All electronics include a 2-year warranty covering manufacturing defects. Installation charge yahan listed nahi hai. Yahan listed services ye hain: Laptop, Wireless Headphones, Bluetooth Speaker. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        ELEC, [/2-year/i, /installation[^.]*listed nahi/i], [/installation charge/i, DUMP]],
      ['sofa ki delivery aur assembly dono included hain kya, aur purana sofa uthane ki service hai kya?',
        'Delivery within UK mainland costs GBP 29 per order. Optional assembly service costs GBP 49 per item. Fabric Sofa ki listed price GBP 799 hai.',
        FURN, [/GBP 29/i, /GBP 49/i, /removal/i], [/GBP 799/]],
      ['pehli visit par kya hota hai, aur kya aap insurance accept karte hain?',
        'Insurance accept karte hain ya nahi, ye yahan listed nahi hai, is liye main andaza nahi lagaunga. Yahan listed services ye hain: Dental Checkup, Teeth Whitening, Root Canal Treatment. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        DENT, [/pehli visit|first visit/i, /insurance/i], [DUMP]],
      ['widget kitni languages support karta hai, aur Arabic RTL bhi hai kya?',
        'Widget 26 languages support karta hai. widget languages support karta ki price yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        HOME, [/26/i, /arabic/i, /rtl/i], [/ki price listed nahi/i]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR2153 =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
      if (/Sydney/.test(msg)) expect(count(out.text, /7-17/g)).toBeLessThanOrEqual(1);
    }
  });
});
