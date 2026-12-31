import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 15:53 PKT 2026-12-31 live defects (classes):
 * (1) FURN delivery+assembly: invented buy total
 *     "£848 Fabric Sofa+assembly" never asked, garble
 *     "assembly mujhe khud karni yahan listed nahi",
 *     catalogue dump appended. Delivery days + assembly
 *     listed/decline, no total, no dump, no garble.
 * (2) HOME cancel: good quotes then garble "cancel karne
 *     par lagenge ki price listed nahi" + pricing dump.
 *     Cancel-fee facet quotes cancel-anytime/no-fee
 *     evidence or declines cleanly; garble+dumps gone.
 * (3) Dropped compound halves: FASHION size-exchange
 *     (exchange itself dropped), REST group booking
 *     (advance/deposit half dropped), HOME Shopify+
 *     WordPress (platform-compatibility half dropped).
 *     Each half answered or declined by name.
 */
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 649.00',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 749.00',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 59.00',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days after dispatch. An assembly service is available for GBP 49 per item.',
].join('\n\n');
const FURN_NO_ASSEMBLY = FURN.replace(' An assembly service is available for GBP 49 per item.', '');
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Pricing] Free plan $0/month with 100 conversations. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Billing] All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Data retention] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule.',
  '[Features] Features include visitor behaviour tracking, lead capture, booking and a dashboard. Multi-workspace control: manage multiple client environments or brand portfolios from one dashboard, with team roles.',
].join('\n\n');
const HOME_NO_CANCEL = HOME.replace(
  '[Billing] All plans are billed monthly through Whop, with no setup fee and cancel anytime.\n\n', '');
const HOME_PLATFORMS_LISTED = `${HOME}\n\n[Installation] BurFlow works on Shopify, WordPress, Wix and custom websites with a small install snippet.`;
const FASH = [
  '[DEMO Maison Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95\nVariant: M | Price: EUR 59.95 | Availability: In stock',
  '[Evening Gown] Product: Evening Gown\nPrice: EUR 149.95\nVariant: S | Price: EUR 149.95 | Availability: In stock',
  '[Exchange policy] Wrong-size exchange is available within 30 days of delivery.',
].join('\n\n');
const FASH_NO_EXCHANGE = FASH.replace(
  '\n\n[Exchange policy] Wrong-size exchange is available within 30 days of delivery.', '');
const FASH_POSTAGE_LISTED = FASH.replace(
  'Wrong-size exchange is available within 30 days of delivery.',
  'Wrong-size exchange is available within 30 days of delivery. You pay the return postage, and we send the replacement free of charge.');
const REST = [
  '[DEMO Olive Test Restaurant] Restaurant in London, prices in pounds sterling.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 24.00',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: GBP 14.00',
  '[Booking] Table reservations are available for lunch and dinner.',
].join('\n\n');
const REST_GROUP_LISTED = `${REST}\n\n[Group bookings] Group bookings of up to 20 guests are welcome. A deposit of GBP 10 per person is required for group bookings, deducted from the final bill.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const FASH_P = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion' };
const REST_P = { companyName: 'DEMO Olive Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const DUMP = /listed (services|cheezein|products) (ye hain|here are)|in mein se kisi ke baray mein poochein/i;

describe('compound1553 delivery days + assembly, no invented total/dump/garble', () => {
  it('exact live shape: days + listed assembly, no £848 total, no dump', async () => {
    const o = await ask('sofa delivery mein kitne din lagenge, aur assembly aap karte hain ya mujhe khud karni hogi?', FURN, FURN_P);
    console.log('FURN DELIVERY+ASSEMBLY =>', o.responseText);
    expect(o.responseText).toMatch(/7-10/);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).not.toMatch(/848|total/i);
    expect(o.responseText).not.toMatch(/mujhe khud karni yahan listed nahi/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'how many days does sofa delivery take, and do you assemble it or do I have to do it myself?',
    'assembly aap kar dein ge kya aur delivery kitne din mein hogi?',
    'dining table ki delivery kitne din lagegi aur uski assembly included hai kya?',
  ])('unseen neighbour, both halves, no total/dump: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('ASSEMBLY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/7-10|din|days/i);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).not.toMatch(/total\s*[£$€]|848/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('no listed assembly: days answered, assembly declined by name', async () => {
    const o = await ask('sofa delivery mein kitne din lagenge, aur assembly aap karte hain ya mujhe khud karni hogi?', FURN_NO_ASSEMBLY, FURN_P);
    console.log('ASSEMBLY UNLISTED =>', o.responseText);
    expect(o.responseText).toMatch(/7-10/);
    expect(o.responseText).toMatch(/assembly[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/total|848/i);
    expect(o.responseText).not.toMatch(DUMP);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: total + garble + dump stripped, halves kept', () => {
    const reply = 'Total £848.00 hoga — Fabric Sofa (£799.00) aur assembly (£49.00): £799.00 + £49.00 = £848.00. Shipping charge GBP 29 hai. Dinon ka listed andaza ye hai: dispatch ke baad delivery ka andaza 7-10 din hai. assembly mujhe khud karni yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.';
    const out = completeCompoundAnswer(
      'sofa delivery mein kitne din lagenge, aur assembly aap karte hain ya mujhe khud karni hogi?',
      reply, FURN, 'roman-urdu');
    console.log('FURN REPAIR =>', out.text);
    expect(out.text).not.toMatch(/848|total/i);
    expect(out.text).not.toMatch(/mujhe khud karni/i);
    expect(out.text).not.toMatch(DUMP);
    expect(out.text).toMatch(/7-10/);
    expect(out.text).toMatch(/assembly/i);
  });
  it('guard: genuine buy total ask keeps its total', () => {
    const reply = 'Total £848.00 hoga — Fabric Sofa (£799.00) aur assembly (£49.00).';
    const out = completeCompoundAnswer(
      'sofa aur assembly dono mila kar total kitna hoga, buy karna hai?',
      reply, FURN, 'roman-urdu');
    console.log('TOTAL GUARD =>', out.text);
    expect(out.text).toMatch(/848/);
  });
});

describe('compound1553 cancel fee facet, no garble or pricing dump', () => {
  it('exact live shape: data + cancel-anytime quoted, no garble/dump', async () => {
    const o = await ask('plan cancel karun tu data kitne din rehta hai, aur cancel karne par charges lagenge kya?', HOME, HOME_P);
    console.log('HOME CANCEL =>', o.responseText);
    expect(o.responseText).toMatch(/data/i);
    expect(o.responseText).toMatch(/cancel anytime|cancel karne par[^.]*charges/i);
    expect(o.responseText).not.toMatch(/lagenge ki price/i);
    expect(o.responseText).not.toMatch(/pricing listed ye hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'if I cancel the plan, how long is my data kept and is there a cancellation fee?',
    'cancel karne par koi fee lagegi kya aur data kab delete hota hai?',
    'subscription cancel kar dun tu charges lagenge kya, aur data kitne din rehta hai?',
  ])('unseen neighbour, both halves, no garble/dump: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('CANCEL NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).toMatch(/data/i);
    expect(o.responseText).not.toMatch(/lagenge ki price|lagegi ki price|ki price yahan listed nahi|price of cancellation/i);
    expect(o.responseText).not.toMatch(/pricing listed ye hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('no listed cancel terms: fee declined cleanly by name', async () => {
    const o = await ask('plan cancel karun tu data kitne din rehta hai, aur cancel karne par charges lagenge kya?', HOME_NO_CANCEL, HOME_P);
    console.log('CANCEL UNLISTED =>', o.responseText);
    expect(o.responseText).toMatch(/data/i);
    expect(o.responseText).toMatch(/cancel[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/lagenge ki price/i);
    expect(o.responseText).not.toMatch(/pricing listed ye hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('live reply repaired: garble + pricing dump stripped, quotes kept', () => {
    const reply = 'Cancel ke baray mein yahan ye listed hai: All plans are billed monthly through Whop, with no setup fee and cancel anytime. Data ke baray mein listed hai: Data retention: workspace data is kept while the workspace is active. Aur kuch janna hai to bata dein. cancel karne par lagenge ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Pricing listed ye hai: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.';
    const out = completeCompoundAnswer(
      'plan cancel karun tu data kitne din rehta hai, aur cancel karne par charges lagenge kya?',
      reply, HOME, 'roman-urdu');
    console.log('CANCEL REPAIR =>', out.text);
    expect(out.text).toMatch(/cancel anytime/i);
    expect(out.text).not.toMatch(/lagenge ki price/i);
    expect(out.text).not.toMatch(/pricing listed ye hai/i);
  });
  it('guard: genuine pricing ask keeps the pricing list', async () => {
    const o = await ask('plans ki pricing kya hai aur cancel anytime hai kya?', HOME, HOME_P);
    console.log('PRICING GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/\$29|\$49|starter|pro/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1553 dropped halves: exchange, group advance, platform', () => {
  it('fashion exact: exchange quoted + return postage declined by name', async () => {
    const o = await ask('dress ka size galat aa gaya tu exchange ho jayega kya, aur wapas bhejne ka kharcha kon dega?', FASH, FASH_P);
    console.log('FASHION EXCHANGE =>', o.responseText);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/i);
    expect(o.responseText).toMatch(/return postage|wapas bhejne ka kharcha/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'if the dress size is wrong, can I exchange it and who pays the return postage?',
    'size exchange ho jayega kya aur return ka kharcha kis ko dena hoga?',
  ])('fashion neighbour, both halves: %s', async (msg) => {
    const o = await ask(msg, FASH, FASH_P);
    console.log('EXCHANGE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/postage|kharcha/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion guard: listed postage quoted, not declined', async () => {
    const o = await ask('dress ka size galat aa gaya tu exchange ho jayega kya, aur wapas bhejne ka kharcha kon dega?', FASH_POSTAGE_LISTED, FASH_P);
    console.log('POSTAGE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/postage aap ko khud|you pay the return postage/i);
    expect(o.responseText).not.toMatch(/return postage[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('fashion guard: no exchange listed, both halves declined by name', async () => {
    const o = await ask('dress ka size galat aa gaya tu exchange ho jayega kya, aur wapas bhejne ka kharcha kon dega?', FASH_NO_EXCHANGE, FASH_P);
    console.log('EXCHANGE UNLISTED =>', o.responseText);
    expect(o.responseText).toMatch(/exchange[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/postage|kharcha/i);
    expect(o.responseText).not.toMatch(CANNED);
  });

  it('restaurant exact: group capacity + advance both addressed', async () => {
    const o = await ask('10 logon ki booking ho jayegi kya Saturday raat ko, aur advance dena parega kya?', REST, REST_P);
    console.log('REST GROUP =>', o.responseText);
    expect(o.responseText).toMatch(/group/i);
    expect(o.responseText).toMatch(/advance|deposit/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'can we book a table for 12 people on Saturday night, and do we need to pay a deposit?',
    'advance dena parega kya agar 15 logon ki group booking karun?',
  ])('restaurant neighbour, both halves: %s', async (msg) => {
    const o = await ask(msg, REST, REST_P);
    console.log('GROUP NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/group|logon|people/i);
    expect(o.responseText).toMatch(/advance|deposit/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restaurant guard: listed group capacity + deposit quoted', async () => {
    const o = await ask('10 logon ki booking ho jayegi kya Saturday raat ko, aur advance dena parega kya?', REST_GROUP_LISTED, REST_P);
    console.log('GROUP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/20 guests|up to 20/i);
    expect(o.responseText).toMatch(/deposit/i);
    expect(o.responseText).not.toMatch(/advance\/deposit[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });

  it('home exact: Shopify+WordPress compatibility half answered by name', async () => {
    const o = await ask('mera store Shopify par hai aur blog WordPress par, dono par agent chalega kya ek hi plan mein?', HOME, HOME_P);
    console.log('HOME PLATFORM =>', o.responseText);
    expect(o.responseText).toMatch(/shopify/i);
    expect(o.responseText).toMatch(/wordpress/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'my store is on Shopify and my blog on WordPress, will the agent work on both in one plan?',
    'Wix par agent chalega kya aur ek plan mein kitni websites cover hoti hain?',
  ])('home neighbour, platform half named: %s', async (msg) => {
    const o = await ask(msg, HOME, HOME_P);
    console.log('PLATFORM NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/shopify|wordpress|wix/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home guard: listed platforms quoted, not declined', async () => {
    const o = await ask('mera store Shopify par hai aur blog WordPress par, dono par agent chalega kya ek hi plan mein?', HOME_PLATFORMS_LISTED, HOME_P);
    console.log('PLATFORM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/shopify/i);
    expect(o.responseText).toMatch(/wordpress/i);
    expect(o.responseText).not.toMatch(/shopify\/wordpress[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
