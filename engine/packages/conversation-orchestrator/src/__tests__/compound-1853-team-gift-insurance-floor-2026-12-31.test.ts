import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 18:53 PKT 2026-12-31 live defects (classes):
 * (1) Answered+decline contradiction: homepage team-login /
 *     per-website-agent answered from workspaces/team-roles,
 *     then an echo decline for the same facet appended.
 * (2) Gift slip + gift note: echo price garble + shipping
 *     dump; slip-without-price and gift-note are typed
 *     facets, shipping never dumps unasked.
 * (3) Gift wrapping + charge: orphan "Is ki price" garble +
 *     decline + shipping dump. Availability+charge bind
 *     together, no orphan garble, no shipping dump.
 * (4) Insurance papers + installments: insurance decline
 *     duplicated + services dump + stray price beside the
 *     installments decline. One decline per facet, no dump,
 *     no stray price.
 * (5) Upper-floor delivery without lift + extra charge:
 *     floor/lift half dropped beside the standard delivery
 *     charge; the extra-charge half is answered honestly
 *     (listed or not), never an invented fee.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Workspaces] Multi-workspace control: manage multiple client environments or brand portfolios from one dashboard, with team roles. Each workspace has its own knowledge base, conversations, and team roles. How many websites or brands one plan covers is not listed.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
].join('\n\n');
const HOME_SEATS = `${HOME}\n\n[Team seats] Each account includes 5 team seats and team members log in with their own login. A separate agent is created for each website.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping] Free shipping Australia-wide. Shipping is for Australian delivery addresses only.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const WAG_GIFT = `${WAG}\n\n[Gift orders] Gift orders can be sent without a price slip or invoice in the parcel. A gift note can be added at checkout.`;
const FASH = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 199.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95',
  '[Shipping] Shipping is for Europe delivery addresses.',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_WRAP_NO_CHARGE = `${FASH}\n\n[Gift wrapping] Gift wrapping is available on request.`;
const FASH_WRAP_CHARGE = `${FASH}\n\n[Gift wrapping] Gift wrapping is available for EUR 5 per order.`;
const DENT = [
  '[DEMO Test Dental Clinic] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_INSURANCE = `${DENT}\n\n[Insurance] We prepare insurance claim papers and documents for your claim.\n\n[Payment] Monthly installments are available for treatment plans.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Wooden Bed] Product: Wooden Bed\nPrice: GBP 649',
  '[Delivery] Delivery within UK mainland costs GBP 29 per order.',
].join('\n\n');
const FURN_ACCESS = `${FURN}\n\n[Delivery access] The delivery team carries furniture to an upstairs floor even without a lift. The upstairs delivery extra charge is GBP 20.`;
const FURN_ACCESS_FREE = `${FURN}\n\n[Delivery access] The delivery team carries furniture to an upstairs floor even without a lift, with no extra charge for upstairs delivery.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASH_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const DENT_P = { companyName: 'DEMO Test Dental Clinic', businessType: 'dentist' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;
const GARBLE = /\baccount mein team multiple\b|\bvest kisi gift bhej sakta\b|\bbaghair wali slip ki price\b|^\s*is ki price\b|\bis ki price yahan listed nahi\b|\binsurance claim papers bana yahan listed nahi\b|\b(bhej|bhejein|hoon|parchi|slip|wrap) ki price\b|\btohfe slip\b|\bteam plan yahan listed nahi\b/i;
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

describe('compound1853 team seats + per-website agent', () => {
  it('home exact: workspaces answer kept, no contradictory echo decline', async () => {
    const o = await ask('kya ek hi account mein meri team ke multiple log login kar sakte hain, aur har website ke liye alag agent banana hoga kya?', HOME, HOME_P);
    console.log('HOME TEAM =>', o.responseText);
    expect(o.responseText).toMatch(/workspace|team roles/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
    // The team-login facet is never both answered and declined.
    expect(count(o.responseText, /\b(team|account)\b[^.]{0,60}\blisted nahi\b/gi)).toBeLessThanOrEqual(1);
  });
  it('home guard: listed seats + per-website agent quoted, no decline', async () => {
    const o = await ask('kya ek hi account mein meri team ke multiple log login kar sakte hain, aur har website ke liye alag agent banana hoga kya?', HOME_SEATS, HOME_P);
    console.log('HOME SEATS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/5 team seats|team seats/i);
    expect(o.responseText).toMatch(/separate agent|alag agent|each website/i);
    expect(o.responseText).not.toMatch(/team seats[^.]*listed nahi|multiple log login[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it.each([
    'can multiple team members log in to one account, and do I need a separate agent for each website?',
    'ek account par kitne team members login kar sakte hain, aur har site ke liye alag agent lagega kya?',
    'team ke logon ke liye alag login milta hai kya, aur doosri website ke liye naya agent banana hoga?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('TEAM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/workspace|team roles|team seats|login/i);
    expect(o.responseText).toMatch(/workspace|separate agent|alag agent|each website|har website/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1853 gift slip + gift note', () => {
  it('wag exact: slip + note named cleanly, no garble/shipping dump', async () => {
    const o = await ask('kya main vest kisi ko gift bhej sakta hoon baghair price wali slip ke, aur gift note add ho sakta hai kya?', WAG, WAG_P);
    console.log('WAG GIFT =>', o.responseText);
    expect(o.responseText).toMatch(/slip|invoice|price tag/i);
    expect(o.responseText).toMatch(/gift note|gift message/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(/shipping (free|australia)|free shipping|australia mein shipping/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('wag guard: listed slip + note quoted, no decline/dump', async () => {
    const o = await ask('kya main vest kisi ko gift bhej sakta hoon baghair price wali slip ke, aur gift note add ho sakta hai kya?', WAG_GIFT, WAG_P);
    console.log('WAG GIFT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/without a price slip|price slip/i);
    expect(o.responseText).toMatch(/gift note/i);
    expect(o.responseText).not.toMatch(/gift note[^.]*listed nahi|slip[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/free shipping/i);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it.each([
    'can I send this as a gift without a price invoice in the parcel, and can I add a gift message?',
    'gift parcel mein price wali parchi nahi jayegi na, aur gift card par note likh sakta hoon kya?',
    'tohfe ke saath price slip na bhejein, aur gift note add kar dein ge kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('GIFT NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/slip|invoice|parchi|price tag/i);
    expect(o.responseText).toMatch(/gift note|gift message/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(/free shipping|shipping free|shipping australia/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine shipping ask keeps its shipping answer', async () => {
    const o = await ask('gift bhej sakta hoon kya, aur shipping charges kitne hain?', WAG, WAG_P);
    console.log('GIFT SHIPPING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/shipping/i);
  });
});

describe('compound1853 gift wrapping + charge', () => {
  it('fashion exact: wrap+charge bound, no orphan garble/shipping dump', async () => {
    const o = await ask('kya order par gift wrapping available hai, aur us ka charge kitna hai?', FASH, FASH_P);
    console.log('FASH WRAP =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrapping/i);
    expect(o.responseText).toMatch(/charge|free ya paid/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(count(o.responseText, /gift wrapping[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(/shipping europe|delivery addresses ke liye listed|seedha lene wale ke address/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed wrap without charge quotes wrap, declines charge', async () => {
    const o = await ask('kya order par gift wrapping available hai, aur us ka charge kitna hai?', FASH_WRAP_NO_CHARGE, FASH_P);
    console.log('FASH WRAP NO CHARGE =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrapping is available/i);
    expect(o.responseText).toMatch(/charge[^.]*listed nahi|listed nahi[^.]*charge|free ya paid/i);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it('guard: listed wrap + charge quoted together', async () => {
    const o = await ask('kya order par gift wrapping available hai, aur us ka charge kitna hai?', FASH_WRAP_CHARGE, FASH_P);
    console.log('FASH WRAP CHARGE =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrapping is available/i);
    expect(o.responseText).toMatch(/5/);
    expect(o.responseText).not.toMatch(/gift wrapping[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(GARBLE);
  });
  it.each([
    'is gift wrapping available, and what does it cost?',
    'gift wrap kar dein ge kya, aur wrap ki fee kitni hai?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FASH, FASH_P);
    console.log('WRAP NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/charge|fee|cost|free ya paid|neither free nor paid/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1853 insurance papers + installments', () => {
  it('dent exact: one insurance decline, installments named, no dump/stray price', async () => {
    const o = await ask('kya aap insurance claim ke papers bana dete hain, aur treatment ke liye monthly installments ka plan hai kya?', DENT, DENT_P);
    console.log('DENT INSURANCE =>', o.responseText);
    expect(o.responseText).toMatch(/insurance/i);
    expect(o.responseText).toMatch(/papers|documents/i);
    expect(count(o.responseText, /insurance[^.]*listed nahi/gi)).toBe(1);
    expect(o.responseText).toMatch(/installments|qiston/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(/listed price £?45|listed price GBP 45/i);
    expect(o.responseText).not.toMatch(GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed insurance papers + installments quoted', async () => {
    const o = await ask('kya aap insurance claim ke papers bana dete hain, aur treatment ke liye monthly installments ka plan hai kya?', DENT_INSURANCE, DENT_P);
    console.log('DENT INSURANCE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/insurance claim papers/i);
    expect(o.responseText).toMatch(/installments/i);
    expect(o.responseText).not.toMatch(/insurance[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
  });
  it.each([
    'do you prepare insurance claim documents, and can I pay in monthly installments?',
    'health fund claim ke documents bana dein ge kya, aur qiston mein payment ho sakti hai kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('INSURANCE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/insurance|health fund/i);
    expect(o.responseText).toMatch(/installments|qiston/i);
    expect(count(o.responseText, /(insurance|health fund)[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit services list ask keeps its list', async () => {
    const o = await ask('aap ki services kya kya hain, list bata dein?', DENT, DENT_P);
    console.log('DENT SERVICES GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/checkup|cleaning|whitening|services/i);
  });
});

describe('compound1853 upper-floor delivery + extra charge', () => {
  it('furn exact: floor/lift half kept, extra charge honest, no invented fee', async () => {
    const o = await ask('delivery wale furniture upar wali manzil tak le jate hain kya agar lift na ho, aur us ka extra charge kitna hai?', FURN, FURN_P);
    console.log('FURN FLOOR =>', o.responseText);
    expect(o.responseText).toMatch(/manzil|upstairs|lift|stairs/i);
    expect(o.responseText).toMatch(/extra charge/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    // The standard GBP 29 delivery charge never answers the
    // upstairs extra-charge half as if it were that fee.
    expect(o.responseText).not.toMatch(/extra charge[^.]*GBP 29|GBP 29[^.]*extra charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed upstairs carry + extra charge quoted', async () => {
    const o = await ask('delivery wale furniture upar wali manzil tak le jate hain kya agar lift na ho, aur us ka extra charge kitna hai?', FURN_ACCESS, FURN_P);
    console.log('FURN FLOOR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/upstairs|manzil/i);
    expect(o.responseText).toMatch(/20/);
    expect(o.responseText).not.toMatch(/price\/package mein shamil hai ya extra/i);
    expect(o.responseText).not.toMatch(/upar wali manzil tak delivery[^.]*listed nahi/i);
  });
  it('guard: listed no-extra-charge upstairs quoted honestly', async () => {
    const o = await ask('delivery wale furniture upar wali manzil tak le jate hain kya agar lift na ho, aur us ka extra charge kitna hai?', FURN_ACCESS_FREE, FURN_P);
    console.log('FURN FLOOR FREE =>', o.responseText);
    expect(o.responseText).toMatch(/no extra charge/i);
    expect(o.responseText).not.toMatch(/price\/package mein shamil hai ya extra/i);
    expect(o.responseText).not.toMatch(/extra charge[^.]*listed nahi/i);
  });
  it.each([
    'will the delivery team carry the sofa to an upper floor without a lift, and is there an extra charge?',
    'teesri manzil par lift nahi hai, furniture upar le jayenge kya aur extra charges kitne honge?',
    'room tak delivery ho jayegi kya stairs se, aur us ke alag charges hain kya?',
  ])('unseen neighbour, both halves clean: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('FLOOR NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/manzil|upstairs|lift|stairs|room/i);
    expect(o.responseText).toMatch(/extra charge|alag charge/i);
    expect(o.responseText).not.toMatch(/extra charge[^.]*GBP 29|GBP 29[^.]*extra charge|price\/package mein shamil hai ya extra/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine delivery charge ask keeps GBP 29', async () => {
    const o = await ask('delivery charges kitne hain?', FURN, FURN_P);
    console.log('FURN DELIVERY GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/29/);
  });
});

describe('compound1853 live replies repaired', () => {
  it('live replies: contradiction/garble/dump/duplicate/stray stripped, halves kept', () => {
    const cases: Array<[string, string, string, RegExp[], RegExp[]]> = [
      ['kya ek hi account mein meri team ke multiple log login kar sakte hain, aur har website ke liye alag agent banana hoga kya?',
        'Workspaces isi kaam ke liye hain: ek dashboard se multiple brands/client environments manage ho sakte hain, har workspace ki apni knowledge base aur team roles hoti hain. Paid plan mein kitni websites included hain ye listed nahi, is liye number ka wada nahi karunga — team confirm kar degi. account mein team multiple yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
        HOME, [/workspaces/i, /team roles/i], [GARBLE]],
      ['kya main vest kisi ko gift bhej sakta hoon baghair price wali slip ke, aur gift note add ho sakta hai kya?',
        'Vest kisi gift bhej sakta hoon baghair wali slip ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Yahan shipping Australia ke delivery addresses ke liye listed hai — australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Checkout par gift lene wale ka delivery address likh dein; agar address Australia se bahar hai to pehle team se confirm kar lein. Gift wrap ya gift message yahan listed nahi hai.',
        WAG, [/slip|invoice/i, /gift note|gift message/i], [GARBLE, /free hai|free shipping|shipping australia/i]],
      ['kya order par gift wrapping available hai, aur us ka charge kitna hai?',
        'Is ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. gift wrapping yahan listed nahi hai, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi. Gift seedha lene wale ke address par bhejna listed tareeqa hai — shipping Europe ke delivery addresses ke liye listed hai.',
        FASH, [/gift wrapping/i, /charge|free ya paid/i], [GARBLE, /shipping europe|seedha lene wale/i]],
      ['kya aap insurance claim ke papers bana dete hain, aur treatment ke liye monthly installments ka plan hai kya?',
        'Health fund / insurance claim yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun? insurance claim papers bana yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Dental Checkup GBP 45, Teeth Cleaning GBP 65, Teeth Whitening GBP 299, White Filling GBP 120, Root Canal Treatment GBP 450. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga. Qiston (EMI/installments/Afterpay/layby) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price £45.00 hai. Team se confirm kar dein — main team se connect kar dunga.',
        DENT, [/insurance/i, /papers|documents/i, /installments|qiston/i], [GARBLE, DUMP, /listed price £45/i]],
      ['delivery wale furniture upar wali manzil tak le jate hain kya agar lift na ho, aur us ka extra charge kitna hai?',
        'Delivery price/package mein shamil hai ya extra/alag charge hai — yahan ye listed hai: Delivery within UK mainland costs GBP 29 per order.',
        FURN, [/manzil|upstairs|lift/i, /extra charge/i, /listed nahi/i], [/extra charge[^.]*GBP 29|GBP 29[^.]*extra charge/i]],
    ];
    for (const [msg, reply, kb, res, notRes] of cases) {
      const out = completeCompoundAnswer(msg, reply, kb, 'roman-urdu');
      console.log('REPAIR =>', msg, '=>', out.text);
      for (const re of res) expect(out.text).toMatch(re);
      for (const re of notRes) expect(out.text).not.toMatch(re);
      expect(count(out.text, /insurance[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
      expect(count(out.text, /gift wrapping[^.]*listed nahi/gi)).toBeLessThanOrEqual(1);
    }
  });
  it('guard: explicit services list ask keeps its list in repair', () => {
    const reply = 'Yahan listed services ye hain: Dental Checkup GBP 45, Teeth Cleaning GBP 65. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer('aap ki services kya kya hain, list bata dein?', reply, DENT, 'roman-urdu');
    console.log('SERVICES REPAIR GUARD =>', out.text);
    expect(out.text).toMatch(/listed services/i);
  });
  it('guard: genuine named price decline is not orphan garble', () => {
    const reply = 'Wireless earbuds ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Team confirm kar degi.';
    const out = completeCompoundAnswer('wireless earbuds ki price kitni hai, aur warranty kitne saal ki hai?', reply, FASH, 'roman-urdu');
    console.log('NAMED PRICE GUARD =>', out.text);
    expect(out.text).toMatch(/wireless earbuds ki price/i);
  });
});
