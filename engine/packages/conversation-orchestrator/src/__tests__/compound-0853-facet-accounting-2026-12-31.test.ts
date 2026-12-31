import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 08:53 PKT 2026-12-31 (live PR #260 aa53923) partials —
 * compound facet accounting: answered facets stay, unasked
 * facets never appended, asked-but-unlisted facets named
 * cleanly once, none silently dropped, none invented.
 * (1) HOME "BurFlow kitni languages mein customers se baat kar
 *     sakta hai, Arabic bhi hai kya?" -> correct 26/Arabic
 *     answer THEN garble tail "<echo words> ki price yahan
 *     listed nahi hai" — a price facet invented where none
 *     asked. Exact wording was already clean on this base
 *     (fd587342 languages guard, not in live aa53923); the
 *     residual class — bare kitna/kitni/kitne quantifying any
 *     count noun (zubaanon/websites/orders/products) — still
 *     invented the price tail on base. Fixed generically:
 *     bare-kitna binds price only when it quantifies money
 *     (kitne ki, kitna hoga/hai/lagega, kitna kharcha/paisay).
 * (2) HOME "meri Shopify store par BurFlow lagane mein kitna
 *     time lagega aur code likhna parega kya?" -> good embed
 *     steps THEN garbled echo tail "meri shopify store mein
 *     kitna time lagta hai, ye duration yahan listed nahi
 *     hai". Setup duration is named cleanly once (listed
 *     setup-time line quoted when present); possessives and
 *     generic site words never echo as the facet subject.
 * (3) ELEC "laptop ki warranty kitne saal ki hai aur
 *     accidental damage cover hai kya?" -> only "2-year
 *     warranty covering manufacturing defects", accidental
 *     facet silently dropped. Warranty scope is its own
 *     facet beside the period, in both completers.
 * Neighbour found while probing: "phone ki warranty..." bound
 * the phone-NUMBER facet (bare product noun) — narrowed to
 * number/contact context.
 */
const HOME = [
  'BurFlow is an autonomous AI sales agent for websites.',
  'Features: visitor behaviour tracking, lead capture, booking, order help, dashboard analytics.',
  'Widget supports 26 languages including English, German, French, Spanish, Italian, Dutch, Arabic and Urdu, and the agent replies in the customer language; Roman Urdu and Hindi are understood too.',
  'Plans: Free $0, Starter $29, Pro $49, Advanced $99 per month.',
  'Embed variants are provided for HTML, React, WordPress, Shopify and Webflow.',
].join('\n');
const HOME_SETUP_TIME = [
  HOME,
  'Setup time: most teams deploy in under 10 minutes by pasting the embed script.',
].join('\n');
const ELEC = [
  '[DEMO TechNest Test Electronics] Electronics store, prices in US dollars.',
  'Product: AeroBook 14 Laptop\nPrice: USD 899.00\nDetails: 14 inch laptop, 16GB RAM, 512GB SSD. 2-year warranty covering manufacturing defects.',
  'Product: Wireless Headphones\nPrice: USD 89.99\nDetails: Bluetooth headphones, 40 hours battery.',
].join('\n\n');
const ELEC_ACCIDENTAL_LISTED = [
  ELEC,
  '[Protection] Accidental damage cover is included for laptops: drops and spills are covered for 2 years.',
].join('\n\n');
const WAG = [
  'Product: Shop the Cooling Vest\nPrice: AUD 59.95\nDetails: Cooling vest for dogs.',
  '[Shipping] Free shipping Australia-wide. Delivery 7-17 days.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const ELEC_P = { companyName: 'DEMO TechNest Test Electronics', businessType: 'electronics' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const PRICE_TAIL = /ki price yahan listed nahi/i;

describe('compound0853 unasked price facet never appended', () => {
  it('exact live shape 1 end to end: 26 languages + Arabic, no price tail', async () => {
    const o = await ask('BurFlow kitni languages mein customers se baat kar sakta hai, Arabic bhi hai kya?', HOME, HOME_P);
    console.log('LANG E2E =>', o.responseText);
    expect(o.responseText).toMatch(/26 languages/);
    expect(o.responseText).toMatch(/Arabic/);
    expect(o.responseText).not.toMatch(PRICE_TAIL);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    ['BurFlow kitni zubaanon mein customers se baat kar sakta hai, Arabic bhi hai kya?',
      'Widget 26 languages support karta hai, jin mein Arabic aur Urdu shamil hain.'],
    ['BurFlow kitni websites par lag sakta hai aur setup kaise hoga?',
      'Embed snippet paste karke widget lagta hai, Shopify aur WordPress dono par chalta hai.'],
    ['ye agent kitne orders handle kar sakta hai roz, aur leads capture karta hai kya?',
      'Ji, agent leads capture karta hai aur dashboard mein dikhata hai.'],
    ['kitne products scan kar sakta hai ye, aur dashboard mein kya dikhta hai?',
      'Dashboard mein visitor behaviour aur leads dikhte hain.'],
    ['kitni files upload kar sakta hoon knowledge ke liye, aur scan kaise hota hai?',
      'Website scan karke agent aap ki offer seekh leta hai.'],
  ])('unseen count-noun neighbour: %s', (msg, ans) => {
    const out = compoundTwoQuestionCompletion(msg, HOME, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    expect(text).not.toMatch(PRICE_TAIL);
  });
  it('guard: bare kitne ki price ask still binds the listed price', () => {
    const ans = 'Australia mein shipping free hai, delivery 7-17 days listed hai.';
    const out = compoundTwoQuestionCompletion(
      'cooling vest kitne ki hai aur delivery kitne din mein hogi?', WAG, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    console.log('VEST PRICE GUARD =>', text);
    expect(text).toContain('59.95');
  });
  it('guard: languages + explicit plan price compound keeps the price half', async () => {
    const o = await ask('Kitni languages support karta hai, aur Pro plan ki price kya hai?', HOME, HOME_P);
    console.log('LANG+PRICE =>', o.responseText);
    expect(o.responseText).toMatch(/26 languages/);
    expect(o.responseText).toContain('49');
    expect(o.responseText).not.toMatch(PRICE_TAIL);
  });
});

describe('compound0853 setup duration named cleanly once', () => {
  it('exact live shape 2 unit: clean setup label, no raw-question echo', () => {
    const ans = 'Coding zyada nahi ayegi — sirf embed snippet paste karna hai, Shopify par widget usi se lagta hai. Steps ye hain: account banayen, website scan karen, snippet copy karke theme mein paste karen, refresh karke check karen.';
    const out = compoundTwoQuestionCompletion(
      'meri Shopify store par BurFlow lagane mein kitna time lagega aur code likhna parega kya?',
      HOME, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    console.log('SETUP DURATION =>', text);
    expect(text).toMatch(/Setup\/install mein kitna time lagta hai, ye duration yahan listed nahi hai/);
    expect(text).not.toMatch(/meri shopify store mein kitna time/i);
    expect(text.match(/duration yahan listed nahi/gi)?.length).toBe(1);
  });
  it('listed setup time is quoted, never declined', () => {
    const ans = 'Sirf embed snippet paste karna hai, coding nahi chahiye.';
    const out = compoundTwoQuestionCompletion(
      'meri Shopify store par BurFlow lagane mein kitna time lagega aur code likhna parega kya?',
      HOME_SETUP_TIME, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    console.log('SETUP TIME LISTED =>', text);
    expect(text).toMatch(/10 minutes/);
    expect(text).not.toMatch(/duration yahan listed nahi/i);
  });
  it('EN neighbour: clean setup label in English', () => {
    const ans = 'Just paste the embed snippet; no coding needed.';
    const out = compoundTwoQuestionCompletion(
      'How long does it take to install on my Shopify store, and do I need to code?',
      HOME, 'en' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    console.log('SETUP EN =>', text);
    expect(text).toMatch(/How long setup\/installation takes \(the duration\) is not listed here/);
    expect(text).not.toMatch(/install shopify store/i);
  });
  it('exact live shape 2 end to end: steps + duration once, no echo tail', async () => {
    const o = await ask('meri Shopify store par BurFlow lagane mein kitna time lagega aur code likhna parega kya?', HOME, HOME_P);
    console.log('SETUP E2E =>', o.responseText);
    expect(o.responseText).toMatch(/snippet/i);
    expect(o.responseText).not.toMatch(/meri shopify store mein kitna time/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound0853 warranty scope facet', () => {
  it('exact live shape 3 end to end: period + accidental named honestly', async () => {
    const o = await ask('laptop ki warranty kitne saal ki hai aur accidental damage cover hai kya?', ELEC, ELEC_P);
    console.log('WARRANTY E2E =>', o.responseText);
    expect(o.responseText).toMatch(/2-year warranty|2 saal/i);
    expect(o.responseText).toMatch(/Accidental damage cover yahan listed nahi hai/);
    expect(o.responseText.match(/accidental damage cover/gi)?.length).toBe(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed accidental cover is quoted, never declined', () => {
    const ans = 'Warranty ke baray mein ye listed hai: 2-year warranty covering manufacturing defects.';
    const out = compoundTwoQuestionCompletion(
      'laptop ki warranty kitne saal ki hai aur accidental damage cover hai kya?',
      ELEC_ACCIDENTAL_LISTED, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    console.log('ACCIDENTAL LISTED =>', text);
    expect(text).toMatch(/drops and spills are covered/i);
    expect(text).not.toMatch(/accidental damage cover yahan listed nahi/i);
  });
  it.each([
    ['laptop ki warranty kitne saal ki hai aur paani gir jaye to cover hai kya?',
      /Paani\/water damage cover yahan listed nahi hai/],
    ['phone ki warranty kitni hai aur screen toot jaye to cover hoga kya?',
      /Screen tootne ka cover yahan listed nahi hai/],
    ['washing machine ki guarantee kitne saal hai aur motor cover hai kya?',
      /motor cover yahan listed nahi hai/],
  ])('unseen scope neighbour: %s', (msg, named) => {
    const ans = 'Warranty ke baray mein ye listed hai: 2-year warranty covering manufacturing defects.';
    const out = compoundTwoQuestionCompletion(msg, ELEC, 'roman-urdu' as any, ans);
    const text = [out?.prepend, ans, out?.append].filter(Boolean).join(' ');
    expect(text).toMatch(named);
    // The product noun "phone" never invents a phone-number facet.
    expect(text).not.toMatch(/phone number yahan listed nahi/i);
  });
  it('compound-ask guard: scope already named is not duplicated', () => {
    const ans = 'Warranty ke baray mein ye listed hai: 2-year warranty covering manufacturing defects. Accidental damage cover yahan listed nahi hai, is liye main andaza nahi lagaunga.';
    const out = completeCompoundAnswer(
      'laptop ki warranty kitne saal ki hai aur accidental damage cover hai kya?',
      ans, ELEC, 'roman-urdu');
    expect(out.text.match(/accidental damage cover/gi)?.length).toBe(1);
  });
  it('guard: real phone-number ask still binds its facet', () => {
    const out = completeCompoundAnswer(
      'office kis sheher mein hai aur phone number kya hai?',
      'Office ka sheher yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      HOME, 'roman-urdu');
    console.log('PHONE NUMBER GUARD =>', out.text);
    expect(out.text).toMatch(/Phone number yahan listed nahi hai/);
  });
});
