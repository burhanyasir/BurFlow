import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 20:53 PKT 2026-12-31 live defects (classes):
 * (1) Repair service + turnaround + loaner: generic repair
 *     misparsed as smash repair, turnaround bound to a
 *     sibling product's duration, loaner dropped, catalogue
 *     dump. Each facet answers listed/decline by name.
 * (2) Mattress trial nights dropped, firmness echo garble,
 *     services dump. Trial + firmness both answered.
 * (3) Project team size misparsed as effectiveness proof,
 *     onsite/remote echo garble, services dump. Team-size
 *     + onsite-vs-remote facets clean.
 * (4) Loyalty points + birthday discount merged into one
 *     generic loyal discount. Both facets separately honest.
 * (5) Cat suitability answered, chew-safety half dropped.
 *     Both halves, never claim safe.
 * (6) Annual compound: Starter yearly $278 exact, Pro
 *     yearly dropped. Both plans bind yearly + saving.
 */
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 199.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 79.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: USD 99.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 14.99',
  '[Shipping] Shipping charge USD 6.99. Free shipping on orders over USD 100.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_REPAIR = `${ELEC}\n\n[Repair service] Our repair service is available in-house. Repair turnaround is within 5 working days. A loaner laptop is provided during repairs.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 649',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 79',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 129',
  '[Mattress] Product: Memory Foam Mattress\nPrice: GBP 499',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery within UK mainland costs GBP 29 per order.',
].join('\n\n');
const FURN_TRIAL = `${FURN}\n\n[Trial] Every mattress includes a 100-night sleep trial. Firmness options are soft, medium and firm.`;
const CONS = [
  '[DEMO Test Consultant] Consulting services, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Discovery Call] Service: Discovery Call (free)',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_TEAM = `${CONS}\n\n[Team] Our team is 12 people strong. We work onsite at client offices and remotely.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in US dollars.',
  '[Summer Dress] Product: Summer Dress\nPrice: USD 59.99',
  '[Denim Jacket] Product: Denim Jacket\nPrice: USD 89.99',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: USD 24.99',
  '[Shipping] Shipping charge USD 4.99. Free shipping on orders over USD 75.',
  '[Returns] Returns accepted within 30 days with tags attached.',
].join('\n\n');
const FASHION_LOYAL = `${FASHION}\n\n[Loyalty] Loyalty members earn points on every purchase. Birthday discount of 15% off is sent to members.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95',
  '[Shipping] Free shipping Australia-wide. Shipping is for Australian delivery addresses only.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. Return postage is paid by the customer and the replacement is sent free of charge.',
].join('\n\n');
const WAG_CHEW = `${WAG}\n\n[Material safety] The vest fabric is non-toxic and chew-resistant.`;
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Yearly prices] Yearly prices: Starter plan $278/year, Pro plan $470/year, Advanced plan $950/year.',
  '[Widget customisation] Customize widget colours, logo, wording and positioning from the dashboard.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('brain2053 repair service + turnaround + loaner', () => {
  it('elec exact: all three facets named, no smash/duration garble/dump', async () => {
    const o = await ask('agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?', ELEC, ELEC_P);
    console.log('ELEC REPAIR =>', o.responseText);
    expect(o.responseText).toMatch(/repair service/i);
    expect(o.responseText).toMatch(/turnaround/i);
    expect(o.responseText).toMatch(/loaner/i);
    expect(count(o.responseText, /listed nahi/gi)).toBe(3);
    expect(o.responseText).not.toMatch(/smash|excess|laptop stand/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed repair service + turnaround + loaner quoted', async () => {
    const o = await ask('agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?', ELEC_REPAIR, ELEC_P);
    console.log('ELEC REPAIR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/repair service/i);
    expect(o.responseText).toMatch(/5 working days|turnaround/i);
    expect(o.responseText).toMatch(/loaner/i);
    expect(o.responseText).not.toMatch(/repair service[^.]*listed nahi|loaner[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/smash/i);
  });
  it.each([
    'do you offer a repair service if my laptop breaks, how many days does a repair take, and is a loaner laptop provided meanwhile?',
    'laptop repair karwa sakte hain kya aap se, aur repair ke doran arzi laptop mil jata hai kya?',
  ])('unseen neighbour, halves clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('REPAIR NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/loaner|arzi/i);
    expect(o.responseText).not.toMatch(/smash|laptop stand/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine delivery-days ask keeps its delivery answer', async () => {
    const o = await ask('laptop ki delivery kitne din mein hoti hai, aur shipping charges kitne hain?', ELEC, ELEC_P);
    console.log('ELEC DELIVERY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/shipping|delivery/i);
    expect(o.responseText).not.toMatch(/repair turnaround/i);
  });
});

describe('brain2053 mattress trial + firmness', () => {
  it('furn exact: trial + firmness both named, no echo/dump', async () => {
    const o = await ask('mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?', FURN, FURN_P);
    console.log('FURN TRIAL =>', o.responseText);
    expect(o.responseText).toMatch(/trial nights/i);
    expect(o.responseText).toMatch(/firmness/i);
    expect(o.responseText).toMatch(/trial nights[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/firmness[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/firmness soft hard choose/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed sleep trial + firmness options quoted', async () => {
    const o = await ask('mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?', FURN_TRIAL, FURN_P);
    console.log('FURN TRIAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/100-night|sleep trial/i);
    expect(o.responseText).toMatch(/soft, medium and firm|firmness options/i);
    expect(o.responseText).not.toMatch(/trial nights[^.]*listed nahi|firmness[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'does the mattress come with trial nights to test at home, and can I choose soft or hard firmness?',
    'ghar par mattress test karne ka home trial milta hai kya, aur firmness ke options kya hain?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('TRIAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/trial/i);
    expect(o.responseText).toMatch(/firmness/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2053 project team size + onsite/remote', () => {
  it('cons exact: team size + onsite/remote named, no effectiveness garble/dump', async () => {
    const o = await ask('mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?', CONS, CONS_P);
    console.log('CONS TEAM =>', o.responseText);
    expect(o.responseText).toMatch(/team size|kitne logon ki team/i);
    expect(o.responseText).toMatch(/onsite/i);
    expect(o.responseText).toMatch(/remote/i);
    expect(o.responseText).not.toMatch(/kitna effective|percentage|hamari office kaam sab/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed team count + onsite/remote working model quoted', async () => {
    const o = await ask('mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?', CONS_TEAM, CONS_P);
    console.log('CONS TEAM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/12 people|team/i);
    expect(o.responseText).toMatch(/onsite/i);
    expect(o.responseText).not.toMatch(/kitna effective/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'how many people will work on my project, and do you come to our office or is everything remote?',
    'aap ki team mein kitne log hain, aur kaam onsite hota hai ya remote?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, CONS, CONS_P);
    console.log('TEAM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).toMatch(/onsite|remote/i);
    expect(o.responseText).not.toMatch(/kitna effective|percentage/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine consultation remote/onsite keeps session framing', async () => {
    const o = await ask('consultation remote video call par hoti hai ya onsite aana hoga?', CONS, CONS_P);
    console.log('CONS SESSION GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/consultation|session/i);
    expect(o.responseText).toMatch(/remote|onsite/i);
  });
});

describe('brain2053 loyalty points + birthday discount', () => {
  it('fashion exact: points + birthday separately named, no merged loyal discount', async () => {
    const o = await ask('kya loyalty points milte hain har purchase par, aur birthday par koi special discount hota hai kya?', FASHION, FASHION_P);
    console.log('FASHION LOYALTY =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty points/i);
    expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).toMatch(/loyalty points[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/birthday[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/loyal ya dobara order|pack\/bundle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed points + birthday discount quoted', async () => {
    const o = await ask('kya loyalty points milte hain har purchase par, aur birthday par koi special discount hota hai kya?', FASHION_LOYAL, FASHION_P);
    console.log('FASHION LOYALTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/points/i);
    expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).toMatch(/15%|earn/i);
    expect(o.responseText).not.toMatch(/loyalty points[^.]*listed nahi|birthday[^.]*listed nahi/i);
  });
  it.each([
    'do I earn loyalty points on every purchase, and is there a birthday discount?',
    'loyalty program mein points milte hain kya, aur birthday offer bhi hota hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FASHION, FASHION_P);
    console.log('LOYALTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/points/i);
    expect(o.responseText).toMatch(/birthday/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: plain loyal/repeat discount ask keeps its handler', async () => {
    const o = await ask('pehle bhi order kiya tha, loyal customer discount milega kya?', FASHION, FASHION_P);
    console.log('FASHION LOYAL GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/loyal|discount/i);
  });
});

describe('brain2053 cat suitability + chew safety', () => {
  it('wag exact: cat half kept, chew-safety named, never claim safe', async () => {
    const o = await ask('cooling vest billi ko bhi pehna sakte hain kya, aur agar dog vest ko chaba le tu kya woh safe hai?', WAG, WAG_P);
    console.log('WAG CHEW =>', o.responseText);
    expect(o.responseText).toMatch(/billi|cat/i);
    expect(o.responseText).toMatch(/chabane|chew/i);
    expect(o.responseText).toMatch(/safety\/toxicity[^.]*listed nahi|chew[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/bilkul safe|completely safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed non-toxic chew-resistant line quoted', async () => {
    const o = await ask('cooling vest billi ko bhi pehna sakte hain kya, aur agar dog vest ko chaba le tu kya woh safe hai?', WAG_CHEW, WAG_P);
    console.log('WAG CHEW LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/non-toxic|chew-resistant/i);
    expect(o.responseText).not.toMatch(/safety\/toxicity[^.]*listed nahi/i);
  });
  it.each([
    'can a cat wear the cooling vest too, and is it safe if my dog chews the vest?',
    'vest billi ke liye bhi hai kya, aur dog chaba le tu toxic tu nahi hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('CHEW NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/billi|cat/i);
    expect(o.responseText).toMatch(/chew|chaba|toxic|chaat|zehreela/i);
    expect(o.responseText).not.toMatch(/bilkul safe|completely safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain2053 annual Starter + Pro', () => {
  it('home exact: both yearly rates + both savings, no Pro drop', async () => {
    const o = await ask('annual plan par Starter aur Pro ki price kya hai, aur monthly ke muqable mein kitni bachat hoti hai?', HOME, HOME_P);
    console.log('HOME ANNUAL =>', o.responseText);
    expect(o.responseText).toMatch(/Starter[^.]*\$278\/year|\$278\/year/i);
    expect(o.responseText).toMatch(/Pro[^.]*\$470\/year/i);
    expect(o.responseText).toMatch(/\$70/);
    expect(o.responseText).toMatch(/\$118/);
    expect(o.responseText).not.toMatch(/pro ki price[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'what is the annual price for Starter and Pro, and how much do I save versus monthly?',
    'Pro aur Advanced ka yearly rate kya hai, aur monthly se kitni saving hoti hai?',
  ])('unseen neighbour, both plans bind: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('ANNUAL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/\/year/i);
    expect(count(o.responseText, /\$\d+\/year/gi)).toBeGreaterThanOrEqual(2);
    expect(o.responseText).not.toMatch(/price[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: monthly comparison ask keeps monthly prices', async () => {
    const o = await ask('Starter aur Pro ki monthly price kya hai, farq kitna hai?', HOME, HOME_P);
    console.log('HOME MONTHLY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/\$29/);
    expect(o.responseText).toMatch(/\$49/);
  });
  it('guard: free-trial ask is not mattress trial nights', async () => {
    const o = await ask('kya free trial milta hai, aur trial ke baad price kya hogi?', HOME, HOME_P);
    console.log('HOME TRIAL GUARD =>', o.responseText);
    expect(o.responseText).not.toMatch(/trial nights|mattress/i);
  });
});

describe('brain2053 live replies repaired', () => {
  it('live replies: smash/echo/dump/merged/drop stripped, halves kept', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['agar laptop kharab ho jaye tu repair service aap dete hain kya, kitne din lagte hain aur us doran loaner laptop milta hai kya?',
        'Smash repair ka timeframe yahan listed nahi hai, is liye main is ka price, guarantee, timeframe, excess, warranty ya wada confirm nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga. Laptop Stand ki duration (kitna time lagta hai) yahan listed nahi hai, is liye main andaza nahi lagaunga. agar laptop kharab jaye yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Wireless Headphones, Noise-Cancelling Headphones, Bluetooth Speaker, Smart Speaker, USB-C Cable. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        ELEC, [/repair service/i, /turnaround/i, /loaner/i], [/smash/i, /laptop stand/i, DUMP]],
      ['mattress par trial nights milti hain kya ghar par test karne ke liye, aur firmness soft ya hard choose kar sakte hain?',
        'Firmness soft hard choose yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        FURN, [/trial nights/i, /firmness/i], [/firmness soft hard choose/i, DUMP]],
      ['mere project par kitne logon ki team kaam karegi, aur kya aap hamari office aa kar bhi kaam karte hain ya sab remote hota hai?',
        'Kitna effective hai is ka proof ya percentage yahan listed nahi hai, is liye main asar ka dawa invent nahi karunga. hamari office kaam sab yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        CONS, [/team size|kitne logon ki team/i, /onsite/i, /remote/i], [/kitna effective/i, /hamari office kaam sab/i, DUMP]],
      ['kya loyalty points milte hain har purchase par, aur birthday par koi special discount hota hai kya?',
        'Loyal ya dobara order karne walon ke liye koi alag discount yahan listed nahi hai, is liye main us ka wada nahi kar sakta. Jo bachat listed hai woh pack/bundle aur sale prices mein hai — bata dein konsi cheez dekh rahe hain, main us ki listed price aur pack bachat bata deta hoon.',
        FASHION, [/loyalty points/i, /birthday/i], [/loyal ya dobara order/i, /pack\/bundle/i]],
      ['cooling vest billi ko bhi pehna sakte hain kya, aur agar dog vest ko chaba le tu kya woh safe hai?',
        'Ye dogs ke liye listed product hai. billi (cat) ke liye Dog Cooling Vest ki suitability listing mein listed nahi hai, is liye main safe honay ka dawa nahi kar sakta. Order se pehle size fit check karke team ya vet se confirm kar lein.',
        WAG, [/billi|cat/i, /chabane|chew/i], [/bilkul safe/i]],
      ['annual plan par Starter aur Pro ki price kya hai, aur monthly ke muqable mein kitni bachat hoti hai?',
        'Saal ka (yearly) plan yahan ye listed hai: Starter plan ka yearly rate listed hai. Hisab ye hai — Starter: saal ka $278/year, mahine wala rate $23.17 padega, listed monthly $29/month ke hisab se 12 mahine $348 bante hain, yani saving $70 bachega. pro ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Pro $49/month listed hai.',
        HOME, [/\$278\/year/i, /Pro[^.]*\$470\/year/i, /\$118/], [/pro ki price[^.]*listed nahi/i]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
    }
  });
});
