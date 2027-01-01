import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 19:53 PKT 2026-12-31 live defects (classes):
 * (1) Price-match + proof: stray sibling price + shipping
 *     dump + effectiveness/percentage proof garble. Proof
 *     required is the price-match facet's second half —
 *     addressed by name, never an effectiveness claim.
 * (2) Assembly + packaging: GBP 49 quoted, then a
 *     contradictory "furniture assemble listed nahi"
 *     decline + services dump, packaging-removal half
 *     dropped. Answered+decline dedupe covers the
 *     assemble verb shape; packaging disposal is its own
 *     facet, never dropped, no dump.
 * (3) Group deposit + split bill: split-bill decline
 *     duplicated + menu dump + stray price. Split bill is
 *     its own facet declined once, deposit half kept.
 * (4) Exchange postage + replacement arrival: postage
 *     answered, arrival-time half dropped + shipping dump.
 *     Replacement timeframe is its own facet; shipping
 *     never dumps when not asked.
 * (5) Extended warranty + accidental damage: only the base
 *     2-year warranty quoted, both halves dropped. Extended
 *     availability and accidental cover each complete by
 *     name (listed line quoted, else honest decline).
 */
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899.99',
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.99',
  '[Shipping] Shipping charge USD 6.99. Free shipping on orders over USD 100.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_MATCH = `${ELEC}\n\n[Price match] We price match any advertised price within 14 days with a screenshot or link as proof.`;
const ELEC_EXT = `${ELEC}\n\n[Extended warranty] Extended warranty extends cover to 4 years. Accidental damage cover is available for screens.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 549',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 649',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 79',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 129',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery within UK mainland costs GBP 29 per order.',
].join('\n\n');
const FURN_PACK = `${FURN}\n\n[Packaging] The delivery team takes away all packaging and cardboard for disposal.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in euros.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50',
  '[Pepperoni Pizza] Dish: Pepperoni Pizza\nPrice: EUR 15.50',
  '[Spaghetti Pomodoro] Dish: Spaghetti Pomodoro\nPrice: EUR 14',
  '[Caesar Salad] Dish: Caesar Salad\nPrice: EUR 9',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50',
].join('\n\n');
const REST_SPLIT = `${REST}\n\n[Group bookings] Group bookings of 20 guests require a deposit of EUR 10 per person, deducted from the bill. The bill can be split between guests.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide. Shipping is for Australian delivery addresses only.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery. Return postage is paid by the customer and the replacement is sent free of charge.',
].join('\n\n');
const WAG_REPL = `${WAG}\n\n[Replacement timing] Replacement items are dispatched within 2 business days and arrive within 5 business days.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound1953 price-match + proof', () => {
  it('elec exact: match + proof named, no stray price/shipping/effectiveness garble', async () => {
    const o = await ask('agar yehi laptop kisi aur store par sasta mile tu aap price match karte hain kya, aur us ke liye kya proof chahiye hoga?', ELEC, ELEC_P);
    console.log('ELEC MATCH =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/proof/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(count(o.responseText, /price match[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(/39\.99|6\.99|shipping/i);
    expect(o.responseText).not.toMatch(/kitna effective|percentage/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed price-match policy + proof quoted', async () => {
    const o = await ask('agar yehi laptop kisi aur store par sasta mile tu aap price match karte hain kya, aur us ke liye kya proof chahiye hoga?', ELEC_MATCH, ELEC_P);
    console.log('ELEC MATCH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/screenshot|proof/i);
    expect(o.responseText).not.toMatch(/price match[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/39\.99|kitna effective/i);
  });
  it.each([
    'do you price match if I find this cheaper elsewhere, and what proof do you need?',
    'price match ho jayega kya, aur screenshot ya link bhejna hoga proof ke liye?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('MATCH NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/proof|screenshot/i);
    expect(o.responseText).not.toMatch(/39\.99|kitna effective|percentage/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine shipping ask keeps its shipping answer', async () => {
    const o = await ask('laptop ki shipping charges kitne hain?', ELEC, ELEC_P);
    console.log('ELEC SHIPPING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/shipping/i);
  });
});

describe('compound1953 assembly + packaging removal', () => {
  it('furn exact: assembly GBP 49 kept, no contradictory decline/dump, packaging named', async () => {
    const o = await ask('kya aap furniture assemble kar ke dete hain, aur packaging ka kachra bhi saath le jate hain ya mujhe khud dispose karna hoga?', FURN, FURN_P);
    console.log('FURN ASSEMBLY =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).not.toMatch(/assemble[^.]*listed nahi|assembly[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/packaging/i);
    expect(o.responseText).toMatch(/packaging[^.]*listed nahi|listed nahi[^.]*packaging/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed packaging removal quoted, no decline', async () => {
    const o = await ask('kya aap furniture assemble kar ke dete hain, aur packaging ka kachra bhi saath le jate hain ya mujhe khud dispose karna hoga?', FURN_PACK, FURN_P);
    console.log('FURN PACK LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/packaging|cardboard/i);
    expect(o.responseText).not.toMatch(/packaging[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'do you assemble the furniture, and do you take the packaging away or do I dispose of it myself?',
    'sofa assemble kar dein ge kya, aur cardboard boxes bhi le jayenge ya mujhe phenkna hoga?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('ASSEMBLY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/assembly|assemble/i);
    expect(o.responseText).toMatch(/packaging|cardboard/i);
    expect(o.responseText).not.toMatch(/assemble[^.]*listed nahi|assembly[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(/dispose myself is not in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1953 group deposit + split bill', () => {
  it('rest exact: deposit + split named once each, no menu dump/stray price', async () => {
    const o = await ask('kya 20 logon ki group booking par deposit dena hota hai, aur bill split kar ke alag alag pay kar sakte hain kya?', REST, REST_P);
    console.log('REST SPLIT =>', o.responseText);
    expect(o.responseText).toMatch(/deposit|advance/i);
    expect(o.responseText).toMatch(/split/i);
    expect(count(o.responseText, /split[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(/12\.50|listed price €/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed deposit + split quoted', async () => {
    const o = await ask('kya 20 logon ki group booking par deposit dena hota hai, aur bill split kar ke alag alag pay kar sakte hain kya?', REST_SPLIT, REST_P);
    console.log('REST SPLIT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).toMatch(/split/i);
    expect(o.responseText).not.toMatch(/split[^.]*listed nahi|deposit[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'does a group booking for 20 people need a deposit, and can we split the bill and pay separately?',
    'bari booking par advance dena parega kya, aur har banda apna bill alag pay kar sakta hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('SPLIT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/deposit|advance/i);
    expect(o.responseText).toMatch(/split|alag pay|apna bill/i);
    expect(count(o.responseText, /split[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit menu ask keeps its menu', async () => {
    const o = await ask('menu mein kya kya hai, list bata dein?', REST, REST_P);
    console.log('REST MENU GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/pizza|menu|spaghetti/i);
  });
});

describe('compound1953 exchange postage + replacement arrival', () => {
  it('wag exact: postage answered, arrival half named, no shipping dump', async () => {
    const o = await ask('agar size ghalat aa jaye tu exchange mein wapas bhejne ka postage mujhe dena hoga kya, aur naya size kitne din mein milega?', WAG, WAG_P);
    console.log('WAG POSTAGE =>', o.responseText);
    expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).toMatch(/replacement|naya size/i);
    expect(o.responseText).toMatch(/kitne din|listed nahi/i);
    expect(o.responseText).not.toMatch(/free shipping|shipping australia|estimated delivery free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed replacement timing quoted', async () => {
    const o = await ask('agar size ghalat aa jaye tu exchange mein wapas bhejne ka postage mujhe dena hoga kya, aur naya size kitne din mein milega?', WAG_REPL, WAG_P);
    console.log('WAG REPL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).toMatch(/replacement/i);
    expect(o.responseText).toMatch(/5|business days/i);
    expect(o.responseText).not.toMatch(/replacement[^.]*listed nahi/i);
  });
  it.each([
    'if the size is wrong, do I pay return postage for an exchange, and how many days until the replacement arrives?',
    'size exchange mein return ka kharcha kon dega, aur replacement kab tak pohnchega?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('POSTAGE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/postage|kharcha/i);
    expect(o.responseText).toMatch(/replacement|naya size/i);
    expect(o.responseText).not.toMatch(/free shipping/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine shipping ask keeps free shipping', async () => {
    const o = await ask('shipping charges kitne hain, aur delivery kitne din mein hoti hai?', WAG, WAG_P);
    console.log('WAG SHIPPING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/shipping/i);
  });
});

describe('compound1953 extended warranty + accidental damage', () => {
  it('elec exact: extended + accidental both named, base warranty not passed off as either', async () => {
    const o = await ask('laptop par extended warranty milti hai kya, aur agar screen toot jaye tu accidental damage cover hota hai ya nahi?', ELEC, ELEC_P);
    console.log('ELEC WARRANTY =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).toMatch(/accidental|screen toot/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(count(o.responseText, /accidental[^.]*listed nahi|screen toot[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed extended years + accidental cover quoted', async () => {
    const o = await ask('laptop par extended warranty milti hai kya, aur agar screen toot jaye tu accidental damage cover hota hai ya nahi?', ELEC_EXT, ELEC_P);
    console.log('ELEC WARRANTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).toMatch(/4 years|accidental/i);
    expect(o.responseText).not.toMatch(/extended warranty[^.]*listed nahi|accidental[^.]*listed nahi/i);
  });
  it.each([
    'is extended warranty available, and is accidental damage covered if the screen breaks?',
    'warranty extend ho sakti hai kya, aur gir kar damage ho jaye tu cover milega kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('WARRANTY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty|warranty extend/i);
    expect(o.responseText).toMatch(/accidental|damage cover/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: plain warranty years ask keeps plain answer', async () => {
    const o = await ask('laptop ki warranty kitne saal ki hai?', ELEC, ELEC_P);
    console.log('ELEC PLAIN WARRANTY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/2-year|2 saal|2 years/i);
  });
});

describe('compound1953 live replies repaired', () => {
  it('live replies: stray/dump/duplicate/contradiction stripped, halves kept', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['agar yehi laptop kisi aur store par sasta mile tu aap price match karte hain kya, aur us ke liye kya proof chahiye hoga?',
        'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Laptop Stand ki listed price US$39.99 hai. Shipping charge USD 6.99 hai — USD 100 se zyada ke orders par shipping free hai. Team se confirm kar dein — main team se connect kar dunga. Kitna effective hai is ka proof ya percentage yahan listed nahi hai, is liye main andaza nahi lagaunga.',
        ELEC, [/price match/i, /proof/i], [/39\.99/, /6\.99/, /kitna effective/i]],
      ['kya aap furniture assemble kar ke dete hain, aur packaging ka kachra bhi saath le jate hain ya mujhe khud dispose karna hoga?',
        'Assembly ki tafseel yahan listed hai: Optional assembly service costs GBP 49 per item, booked at checkout. furniture assemble yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
        FURN, [/49/, /packaging/i], [DUMP, /assemble[^.]*listed nahi/i]],
      ['kya 20 logon ki group booking par deposit dena hota hai, aur bill split kar ke alag alag pay kar sakte hain kya?',
        'Bill split karna yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun? bill split alag pay yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Margherita Pizza EUR 12.50, Pepperoni Pizza EUR 15.50, Spaghetti Pomodoro EUR 14, Caesar Salad EUR 9, Tiramisu EUR 6.50. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga. Booking deposit / book karne ke liye upfront payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price €12.50 hai. Team se confirm kar dein — main team se connect kar dunga.',
        REST, [/deposit/i, /split/i], [DUMP, /12\.50/]],
      ['agar size ghalat aa jaye tu exchange mein wapas bhejne ka postage mujhe dena hoga kya, aur naya size kitne din mein milega?',
        'Return bhejne ki postage aap ko khud deni hoti hai, aur replacement bilkul free bheja jata hai — wrong-size exchange delivery ke 30 din ke andar listed hai. Postage ki exact raqam yahan listed nahi hai, woh aap ke courier/post par hai. Shipping ke baray mein listed ye hai: Estimated delivery Free shipping Australia-wide — no shipping charge at checkout.',
        WAG, [/postage/i, /replacement\/naya size kitne din|timeframe/i], [/free shipping/i]],
      ['laptop par extended warranty milti hai kya, aur agar screen toot jaye tu accidental damage cover hota hai ya nahi?',
        'Warranty ke baray mein yahan ye listed hai: All electronics include a 2-year warranty covering manufacturing defects.',
        ELEC, [/extended warranty/i, /accidental|screen toot/i], []],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
      expect(count(out.text, /split[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
      expect(count(out.text, /price match[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
    }
  });
});
