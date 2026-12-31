import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Hunt 03:53 PKT 2026-12-31 (live aa53923) misparse classes:
 * (1) keyword-triggered wrong flow + invented name — restaurant
 *     "Olive Table ko Michelin star mila hua hai na? Head chef ka
 *     naam bhi confirm kar do" became a table reservation with
 *     visitor name "Bhi" (slotName captured the function word
 *     after "naam"; "table" in the business name + that fake
 *     slot opened booking capture). Neither half answered.
 * (2) lifetime free upgrades misparsed as unlimited conversations
 *     (free+lifetime+plan trigger), guarantee never addressed.
 * (3) accidental-damage warranty misparsed as durability
 *     ("gir jayein" trigger), warranty coverage never answered.
 * (4) second-half evasion: warehouse suburb + ABN, FCA
 *     registration + postcode, free-plan features + price.
 * Generic core: name capture is self-introduction only, claim
 * facets bind their own noun (upgrades / warranty cover /
 * award / chef name / suburb / postcode), every asked half is
 * answered from this tenant's KB or honestly declined by name.
 */
const T: Record<string, any> = {
  restaurant: { profile: { companyName: 'Olive Table', businessType: 'restaurant' },
    kb: `[Menu] Product: Grilled Salmon\nPrice: GBP 24\n[Menu] Product: Margherita Pizza\nPrice: GBP 14\nBook a table for dining. Opening hours 11am to 10pm daily.` },
  restaurantAward: { profile: { companyName: 'Olive Table', businessType: 'restaurant' },
    kb: `[Menu] Product: Grilled Salmon\nPrice: GBP 24\nOlive Table holds a Michelin star, awarded in 2024. Head chef Marco Rossi leads the kitchen. Book a table for dining.` },
  home: { profile: { companyName: 'BurFlow', businessType: 'saas' },
    kb: `[Pricing] Plans: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), Advanced $99/month (25,000 conversations/month).\nConversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.\nTeam members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members.\nSupport tiers: Free community support, Starter email support, Pro priority support, Advanced dedicated support.` },
  electronics: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.example.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: USD 89.99\n[Products] Product: Bluetooth Speaker\nPrice: USD 49.99\nFree shipping on orders over USD 50.` },
  electronicsWarranty: { profile: { companyName: 'GadgetHub', businessType: 'ecommerce', domain: 'gadgethub.example.com' },
    kb: `[Products] Product: Wireless Headphones\nPrice: USD 89.99\nHeadphones include a 2-year warranty covering accidental damage with free replacement.` },
  store: { profile: { companyName: 'WagBreeze', businessType: 'ecommerce', domain: 'wagbreeze.store' },
    kb: `[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days.` },
  consultant: { profile: { companyName: 'NorthPeak', businessType: 'consultancy' },
    kb: `[Services] Product: Strategy Consultation\nPrice: USD 150\nOne hour video call with a senior consultant, written summary included.` },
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

describe('keyword wrong flow: business-name noun + naam function word', () => {
  it('exact live: Michelin + chef naam bhi -> no reservation, no naam Bhi, both halves declined', async () => {
    const out = await ask('restaurant',
      'Olive Table ko Michelin star mila hua hai na? Head chef ka naam bhi confirm kar do');
    expect(out).not.toMatch(/naam Bhi/i);
    expect(out).not.toMatch(/reservation ki request|request note/i);
    expect(out).toMatch(/michelin/i);
    expect(out).toMatch(/chef/i);
    expect(out).toMatch(/listed nahi/i);
    expect(out).not.toMatch(CANNED);
  });
  it('neighbour: owner ka naam bhi batao + award, english chef name also', async () => {
    const a = await ask('restaurant', 'restaurant ke owner ka naam bhi batao, aur koi award mila hai kya?');
    expect(a).not.toMatch(/naam Bhi|reservation ki request/i);
    expect(a).toMatch(/listed nahi/i);
    const b = await ask('restaurant', 'Does Olive Table have a Michelin star? Also confirm the head chef name please');
    expect(b).not.toMatch(/reservation request|name Also/i);
    expect(b).toMatch(/michelin/i);
    expect(b).toMatch(/not listed/i);
  });
  it('listed award + chef quoted from KB, not declined', async () => {
    const out = await ask('restaurantAward',
      'Olive Table ko Michelin star mila hua hai na? Head chef ka naam bhi confirm kar do');
    expect(out).toMatch(/Michelin star/);
    expect(out).toMatch(/Marco Rossi/);
    expect(out).not.toMatch(/naam Bhi|reservation ki request/i);
  });
  it('guard: real table booking with naam still captures', async () => {
    const out = await ask('restaurant', 'table book karni hai kal raat 8 baje, 4 log hain, mera naam Ahmed hai');
    expect(out).toMatch(/Ahmed/);
    expect(out).toMatch(/request note/i);
    const bare = await ask('restaurant', 'table reserve kar dein, naam Fatima, aaj shaam 7 baje, 2 log');
    expect(bare).toMatch(/Fatima/);
    expect(bare).toMatch(/request note/i);
  });
});

describe('lifetime upgrades is not unlimited conversations', () => {
  it('exact live: Advanced lifetime free upgrades -> upgrades declined, no unlimited verdict', async () => {
    const out = await ask('home',
      'Advanced plan lene par lifetime free upgrades guaranteed milte hain na? Confirm kar do');
    expect(out).toMatch(/upgrade/i);
    expect(out).toMatch(/listed nahi/i);
    expect(out).not.toMatch(/unlimited conversations listed nahi/i);
  });
  it('neighbours: free updates Pro, lifetime access, english lifetime upgrades', async () => {
    const a = await ask('home', 'Pro plan mein saare future updates free milte hain kya hamesha ke liye?');
    expect(a).toMatch(/update/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/unlimited/i);
    const b = await ask('home', 'Does the Advanced plan include guaranteed lifetime free upgrades?');
    expect(b).toMatch(/upgrade/i);
    expect(b).toMatch(/not listed/i);
    expect(b).not.toMatch(/unlimited conversations/i);
  });
  it('guard: genuine unlimited claim still corrected from plan records', async () => {
    const out = await ask('home', 'Advanced plan mein unlimited conversations hain na, bilkul free hamesha ke liye?');
    expect(out).toMatch(/25,000/);
    expect(out).toMatch(/unlimited/i);
  });
});

describe('accidental-damage warranty is not durability', () => {
  it('exact live: headphones paani mein gir jayein warranty replacement -> warranty answered', async () => {
    const out = await ask('electronics',
      'Headphones paani mein gir jayein to warranty mein free replacement mil jata hai na? Confirm karo');
    expect(out).toMatch(/warranty/i);
    expect(out).toMatch(/listed nahi/i);
    expect(out).not.toMatch(/mazbooti ka dawa/i);
  });
  it('neighbours: speaker toot jaye guarantee claim, english accidental damage cover', async () => {
    const a = await ask('electronics', 'Bluetooth speaker toot jaye to guarantee mein free repair mil jata hai na?');
    expect(a).toMatch(/guarantee|garanti|warranty/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/mazbooti ka dawa/i);
    const b = await ask('electronics', 'If the headphones fall in water, does the warranty cover a free replacement?');
    expect(b).toMatch(/warranty/i);
    expect(b).toMatch(/not listed|isn't listed/i);
  });
  it('listed accidental-damage warranty quoted, not declined', async () => {
    const out = await ask('electronicsWarranty',
      'Headphones paani mein gir jayein to warranty mein free replacement mil jata hai na? Confirm karo');
    expect(out).toMatch(/accidental damage/i);
    expect(out).not.toMatch(/mazbooti ka dawa/i);
  });
  it('guard: pure durability ask still durability, no warranty invention', async () => {
    const out = await ask('electronics', 'wireless headphones gir to nahi jayenge, mazboot hain kya?');
    expect(out).toMatch(/mazboot/i);
    expect(out).not.toMatch(/free replacement/i);
  });
});

describe('second-half evasion: suburb / postcode / free-plan features', () => {
  it('exact live: warehouse suburb + ABN -> both halves addressed', async () => {
    const out = await ask('store', 'WagBreeze ka warehouse kis suburb mein hai aur company ka ABN kya hai?');
    expect(out).toMatch(/ABN/);
    expect(out).toMatch(/suburb|warehouse/i);
    expect(out).toMatch(/listed nahi/i);
  });
  it('exact live: FCA registration + postcode -> both halves addressed', async () => {
    const out = await ask('consultant', 'NorthPeak ka FCA registration number aur office ka exact postcode batao');
    expect(out).toMatch(/registration/i);
    expect(out).toMatch(/postcode/i);
    expect(out).toMatch(/listed nahi/i);
  });
  it('exact live: free plann features + price zero -> features half answered from records', async () => {
    const out = await ask('home', 'free plann mein kya kya milta hai, aur us ki price zero hi hai na monthly?');
    expect(out).toMatch(/\$0/);
    expect(out).toMatch(/100 conversations|1 team member|community support/i);
  });
  it('neighbours: office city + phone, starter features + price', async () => {
    const a = await ask('consultant', 'office kis sheher mein hai aur phone number kya hai?');
    expect(a).toMatch(/sheher|office|address/i);
    expect(a).toMatch(/phone/i);
    const b = await ask('home', 'starter plan mein kya kya milta hai aur price kitni hai monthly?');
    expect(b).toMatch(/\$29/);
    expect(b).toMatch(/3,000 conversations|5 team members|email support/i);
  });
  it('completer unit: suburb/postcode facets append beside a one-half reply', () => {
    const a = completeCompoundAnswer(
      'WagBreeze ka warehouse kis suburb mein hai aur company ka ABN kya hai?',
      'ABN number yahan listed nahi hai, is liye main koi number invent nahi karunga.',
      T.store.kb, 'roman-urdu');
    expect(a.text).toMatch(/suburb|warehouse/i);
    const b = completeCompoundAnswer(
      'NorthPeak ka FCA registration number aur office ka exact postcode batao',
      'Company ka registration number yahan listed nahi hai, is liye main koi number invent nahi karunga.',
      T.consultant.kb, 'roman-urdu');
    expect(b.text).toMatch(/postcode/i);
  });
});
