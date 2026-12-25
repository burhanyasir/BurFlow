import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain173 (08:32 PKT 2026-12-25, from 07:53 live probe): ambiguous /
 * duplicate product binding silently picks one priced product.
 * Live: "price of the cat fountain, just one" -> "The Cat Water
 * Fountain is A$79.95" (store record: cat fountain + replacement
 * filters A$94.95; A$79.95 is the dog car hammock price / stale
 * base record), "hammock price in AUD please" -> Cat Window
 * Hammock A$44.95 only (dog car hammock A$79.95 also matches
 * "hammock"). Earlier: "two cat fountains total?" -> invented
 * "Cat Water Fountain 2-pack A$99.95" (vest 2-pack price).
 * Class (core-generic, every business type): a price/quantity ask
 * whose named words match more than one distinct priced product
 * in THIS tenant's KB (partial name, exact name that is a subset
 * of a sibling product, or duplicate same-title records with
 * different prices) must list the matching options with their
 * listed prices and ask which one — never silently bind the
 * first/cheapest, never invent a pack. Exact distinguishing
 * words ("dog car", "cat window", "with filter", "XL") still
 * bind single. Bundles/combos do not make the base product
 * ambiguous (cooling vest chip stays A$59.95). Own-KB only.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95\nVariant: Default | Price: AUD 54.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const DUP_KB = [
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
].join('\n\n');
const VARIANT_KB = [
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95 - AUD 94.95\nVariant: Standard | Price: AUD 79.95\nVariant: Premium | Price: AUD 94.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const BAKERY_KB = [
  '[Sunrise Bakery] Sunrise Bakery — cakes baked daily.',
  '[Chocolate Cake] Product: Chocolate Cake\nPrice: $25',
  '[Chocolate Cake Slice] Product: Chocolate Cake Slice\nPrice: $6',
  '[Vanilla Cake] Product: Vanilla Cake\nPrice: $22',
].join('\n\n');
const DENTAL_KB = [
  '[Bright Smile Dental] Bright Smile Dental — family dentistry.',
  '[Dental Cleaning] Product: Dental Cleaning\nPrice: $120',
  '[Deep Dental Cleaning] Product: Deep Dental Cleaning\nPrice: $200',
  '[Teeth Whitening] Product: Teeth Whitening\nPrice: $250',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const BAKERY: any = { companyName: 'Sunrise Bakery', businessType: 'bakery', industry: 'Food' };
const DENTAL: any = { companyName: 'Bright Smile Dental', businessType: 'dental', industry: 'Healthcare' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WHICH = /which one|which of|konsa|kaun sa|kon sa/i;

describe('brain173 ambiguous partial-name binding (typed, live shapes)', () => {
  it('live exact: price of the cat fountain, just one -> both fountain prices + which', async () => {
    const out = await ask('price of the cat fountain, just one');
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('cat water fountain price please -> both, never silent 79.95', async () => {
    const out = await ask('cat water fountain price please');
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('live exact: hammock price in AUD please -> both hammocks + which', async () => {
    const out = await ask('hammock price in AUD please');
    console.log('H1 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('how much is the hammock? -> both + which', async () => {
    const out = await ask('how much is the hammock?');
    console.log('H2 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('mat price? -> matching mats listed + which, no silent single', async () => {
    const out = await ask('mat price?');
    console.log('M1 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('RU hammock kitne ka hai -> dono prices, RU which', async () => {
    const out = await ask('hammock kitne ka hai?');
    console.log('H3 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('RU fountain ki price batao -> dono prices', async () => {
    const out = await ask('fountain ki price batao');
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('negation: NOT vest, fountain price -> fountain options, no vest price', async () => {
    const out = await ask('I do NOT want the vest, I want the water fountain price');
    console.log('N1 =>', out.responseText);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});

describe('brain173 ambiguous quantity totals, no invented pack', () => {
  it('two hammocks total -> both totals + which', async () => {
    const out = await ask('two hammocks, whats the total?');
    console.log('Q1 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('two cat fountains total -> both totals, never invented 2-pack 99.95', async () => {
    const out = await ask('two cat fountains in one order - total price please');
    console.log('Q2 =>', out.responseText);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/189\.90/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
});

describe('brain173 duplicate / variant KB shapes', () => {
  it('duplicate same-title records different prices -> both surfaced', async () => {
    const out = await ask('cat water fountain price please', DUP_KB);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
  });
  it('variant range product -> both variant prices, not silent low', async () => {
    const out = await ask('cat water fountain price please', VARIANT_KB);
    console.log('V1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
  });
});

describe('brain173 exact-name guards (chip + typed)', () => {
  it('chip: How much is the cooling vest? -> 59.95 single, bundle does not ambiguate', async () => {
    const out = await ask('How much is the cooling vest?');
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(WHICH);
  });
  it('typed exact dog car hammock -> 79.95 only', async () => {
    const out = await ask('dog car hammock price?');
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('typed exact cat window hammock -> 44.95 only', async () => {
    const out = await ask('cat window hammock price?');
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('typed exact fountain with filter -> 94.95 only', async () => {
    const out = await ask('cat water fountain with filter price?');
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('typed exact XL cooling mat -> 64.95 only', async () => {
    const out = await ask('XL cooling mat price?');
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/49\.95|54\.95/);
  });
  it('chip SaaS: What are your pricing plans? unchanged', async () => {
    const out = await ask('What are your pricing plans?', HOME_KB, SAAS);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/79\.95|44\.95/);
  });
});

describe('brain173 cross-tenant leak guards', () => {
  it('SaaS tenant hammock price -> honest decline, no store prices', async () => {
    const out = await ask('hammock price in AUD please', HOME_KB, SAAS);
    console.log('X1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/44\.95|79\.95|94\.95/);
  });
  it('SaaS tenant cat fountain price -> no store prices', async () => {
    const out = await ask('price of the cat fountain, just one', HOME_KB, SAAS);
    console.log('X2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/44\.95|79\.95|94\.95/);
  });
  it('store tenant Pro plan price -> no SaaS price leak', async () => {
    const out = await ask('how much is the Pro plan per month?');
    console.log('X3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$49/);
  });
});

describe('brain173 other verticals (core-generic)', () => {
  it('bakery cake price -> matching cakes + which', async () => {
    const out = await ask('cake price?', BAKERY_KB, BAKERY);
    console.log('B1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$25/);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('bakery chocolate cake price -> cake vs slice both', async () => {
    const out = await ask('chocolate cake price?', BAKERY_KB, BAKERY);
    console.log('B2 =>', out.responseText);
    expect(out.responseText).toMatch(/\$25/);
    expect(out.responseText).toMatch(/\$6/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('bakery exact vanilla cake -> single', async () => {
    const out = await ask('vanilla cake price?', BAKERY_KB, BAKERY);
    console.log('B3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).not.toMatch(/\$25/);
  });
  it('dental cleaning price -> cleaning vs deep cleaning both', async () => {
    const out = await ask('cleaning price?', DENTAL_KB, DENTAL);
    console.log('B4 =>', out.responseText);
    expect(out.responseText).toMatch(/\$120/);
    expect(out.responseText).toMatch(/\$200/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('dental exact teeth whitening -> single', async () => {
    const out = await ask('teeth whitening price?', DENTAL_KB, DENTAL);
    console.log('B5 =>', out.responseText);
    expect(out.responseText).toMatch(/\$250/);
    expect(out.responseText).not.toMatch(/\$120/);
  });
});
