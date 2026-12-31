import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';
import { parseRequestedQuantity, venueLocationAskOf } from '../advanced-sales';

/**
 * Brain1453 (live hunt 14:53 PKT 2026-12-31, typed Roman Urdu):
 * (1) "car hammock chahiye, do alag cars mein use ho sakta hai
 *     aur price kya hai?" -> '"car" yahan listed nahi hai' +
 *     catalogue dump (harness A$84.95), no hammock price.
 *     Locally the same ask totalled 2 hammocks (qty misparse).
 * (2) "agent jawab na de sake tu human ko kab transfer hota
 *     hai, mujhe pata chalega kya?" -> address/location
 *     decline ("pata chalega" idiom bound the venue facet).
 * (3) "tracking number kab milega aur parcel kitne din mein
 *     ayega?" -> restock decline + duration decline.
 * Classes: transferability / human-handoff / order-tracking
 * are typed facets; misparse declines never ship; a numeral
 * quantifying distinct use contexts is not a purchase qty.
 */
const WAG = [
  '[WagBreeze] Australian pet store. Free shipping Australia-wide. Summer Sale is on — free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-car-hammock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Cooling Harness] Product: Cooling Harness\nPrice: AUD 84.95\nVariant: Default | Price: AUD 84.95 | Availability: In stock',
  '[Shipping policy] Orders are dispatched within 1-3 business days. Free shipping Australia-wide.',
  '[Returns] Wrong-size exchange within 30 days. Faulty items refund or replacement with photo proof.',
].join('\n\n');
const WAG_TRACKING_LISTED = `${WAG}\n\n[Tracking] Tracking is provided once your order is dispatched, and the tracking number is emailed to you.`;
const WAG_TRANSFER_LISTED = WAG.replace(
  'URL: https://wagbreeze.store/products/dog-car-hammock',
  'Details: Removable hammock, fits most standard cars, easy to move between cars.\nURL: https://wagbreeze.store/products/dog-car-hammock');
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites. Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[Features] Visitor behaviour tracking, lead capture, booking behind the chat, owner dashboard.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1453 hammock transferability binds named product + price', () => {
  it('exact live ask: Dog Car Hammock A$79.95, transfer declined by name, no dump', async () => {
    const o = await ask('mujhe car hammock chahiye, kya ye do alag cars mein use ho sakta hai aur price kya hai?', WAG, WAG_P);
    console.log('HAMMOCK =>', o.responseText);
    expect(o.responseText).toMatch(/Dog Car Hammock/);
    expect(o.responseText).toContain('79.95');
    expect(o.responseText).toMatch(/alag|transfer/i);
    expect(o.responseText).not.toMatch(/"car" yahan listed nahi/i);
    expect(o.responseText).not.toContain('84.95');
    expect(o.responseText).not.toContain('44.95');
    expect(o.responseText).not.toContain('159.90');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'car hammock doosri gaari mein bhi chalega kya aur kitne ka hai?',
    'can I use the car hammock in two different cars, and what is the price?',
    'yeh hammock ek car se doosri car mein laga sakte hain kya, price batao?',
  ])('unseen transfer neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('TRANSFER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('79.95');
    expect(o.responseText).not.toContain('84.95');
    expect(o.responseText).not.toMatch(/"car" yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('bare-token decline + catalogue dump repaired at the choke point', () => {
    const reply = '"car" yahan listed nahi hai, is liye main andaza nahi lagaunga. Yahan listed cheezein ye hain: Dog Cooling Vest — A$59.95; Cooling Harness — A$84.95; Cat Window Hammock — A$44.95.';
    const out = completeCompoundAnswer(
      'mujhe car hammock chahiye, kya ye do alag cars mein use ho sakta hai aur price kya hai?',
      reply, WAG, 'roman-urdu');
    console.log('BARE TOKEN REPAIR =>', out.text);
    expect(out.text).toMatch(/Dog Car Hammock/);
    expect(out.text).toContain('79.95');
    expect(out.text).not.toContain('84.95');
    expect(out.text).not.toMatch(/"car" yahan listed nahi/i);
  });
  it('guard: listed transferable/fits line quoted, not declined', async () => {
    const o = await ask('mujhe car hammock chahiye, kya ye do alag cars mein use ho sakta hai aur price kya hai?', WAG_TRANSFER_LISTED, WAG_P);
    console.log('TRANSFER LISTED =>', o.responseText);
    expect(o.responseText).toContain('79.95');
    expect(o.responseText).toMatch(/move between|fits most|removable/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine qty-2 hammock total still parses', () => {
    expect(parseRequestedQuantity('do car hammock chahiye, total kitna hoga?')).toBe(2);
    expect(parseRequestedQuantity('mujhe car hammock chahiye, kya ye do alag cars mein use ho sakta hai aur price kya hai?')).toBeNull();
    expect(parseRequestedQuantity('do alag vest chahiye, total?')).toBe(2);
  });
});

describe('brain1453 human handoff never address misparse', () => {
  it('exact live ask on WagBreeze: handoff answered/declined by name', async () => {
    const o = await ask('jab agent jawab na de sake tu human ko kab transfer hota hai, aur mujhe pata chalega kya?', WAG, WAG_P);
    console.log('HANDOFF WAG =>', o.responseText);
    expect(o.responseText).toMatch(/human|handoff|transfer/i);
    expect(o.responseText).not.toMatch(/address\/location yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('exact live ask on homepage: listed handoff quoted, no false decline beside it', async () => {
    const o = await ask('jab agent jawab na de sake tu human ko kab transfer hota hai, aur mujhe pata chalega kya?', HOME, HOME_P);
    console.log('HANDOFF HOME =>', o.responseText);
    expect(o.responseText).toMatch(/human|handoff|take over/i);
    expect(o.responseText).not.toMatch(/address\/location yahan listed nahi/i);
    expect(o.responseText).not.toMatch(/human ko transfer\/handoff kab hota hai[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'agar bot jawab na de to human se baat kab hogi?',
    'when does a human take over if the agent cannot answer?',
    'live agent ko transfer kab hota hai aur mujhe pata chalega kya?',
  ])('unseen handoff neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('HANDOFF NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/human|handoff|transfer|live agent/i);
    expect(o.responseText).not.toMatch(/address\/location/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('address decline body repaired at the choke point', () => {
    const out = completeCompoundAnswer(
      'jab agent jawab na de sake tu human ko kab transfer hota hai, aur mujhe pata chalega kya?',
      'Address/location yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      WAG, 'roman-urdu');
    console.log('HANDOFF REPAIR =>', out.text);
    expect(out.text).toMatch(/human/i);
    expect(out.text).not.toMatch(/address\/location/i);
  });
  it('guard: genuine address ask still binds location; pata idiom does not', () => {
    expect(venueLocationAskOf('aapki shop ka pata kya hai?')).toBe(true);
    expect(venueLocationAskOf('mujhe pata chalega kya?')).toBe(false);
    expect(venueLocationAskOf('human ko transfer hoga to mujhe pata chalega kya?')).toBe(false);
  });
  it('guard: visitor tracking ask is not order tracking', async () => {
    const o = await ask('visitor tracking bina consent ke hoti hai kya aur owner ko kya dikhta hai?', HOME, HOME_P);
    console.log('VISITOR TRACKING GUARD =>', o.responseText);
    expect(o.responseText).not.toMatch(/tracking number kab milega/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1453 order tracking never restock/duration misparse', () => {
  it('exact live ask: tracking + dispatch window, no restock', async () => {
    const o = await ask('order karne ke baad tracking number kab milega aur parcel kitne din mein ayega?', WAG, WAG_P);
    console.log('TRACKING =>', o.responseText);
    expect(o.responseText).toMatch(/tracking/i);
    expect(o.responseText).toMatch(/1-3|dispatch/i);
    expect(o.responseText).not.toMatch(/restock/i);
    expect(o.responseText).not.toMatch(/duration yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'mera parcel track kaise karun aur delivery kitne din lagegi?',
    'when will I get the tracking number after ordering, and how many days will the parcel take?',
    'order ke baad tracking link kab aayega?',
  ])('unseen tracking neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('TRACKING NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/tracking|track/i);
    expect(o.responseText).not.toMatch(/restock ki date/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('restock + duration decline body repaired at the choke point', () => {
    const reply = 'restock ki date yahan listed nahi hai, is liye main andaza nahi lagaunga. order karne baad mein kitna time lagta hai, ye duration yahan listed nahi hai, is liye main andaza nahi lagaunga. Delivery mein kitne din lagein ge, ye yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'order karne ke baad tracking number kab milega aur parcel kitne din mein ayega?',
      reply, WAG, 'roman-urdu');
    console.log('TRACKING REPAIR =>', out.text);
    expect(out.text).toMatch(/tracking number kab milega/i);
    expect(out.text).toMatch(/1-3 business days/);
    expect(out.text).not.toMatch(/restock/i);
    expect(out.text).not.toMatch(/duration yahan listed nahi/i);
    expect(out.text).not.toMatch(/delivery mein kitne din lagein ge, ye yahan listed nahi/i);
  });
  it('guard: listed tracking line quoted', async () => {
    const o = await ask('order karne ke baad tracking number kab milega aur parcel kitne din mein ayega?', WAG_TRACKING_LISTED, WAG_P);
    console.log('TRACKING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/tracking/i);
    expect(o.responseText).not.toMatch(/restock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine restock ask still binds restock', async () => {
    const o = await ask('car hammock stock khatam to kab ayega?', WAG, WAG_P);
    console.log('RESTOCK GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/restock|stock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
