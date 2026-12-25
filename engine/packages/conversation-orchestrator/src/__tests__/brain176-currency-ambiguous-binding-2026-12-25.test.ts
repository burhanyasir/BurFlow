import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain176 (live retest 11:38 PKT 2026-12-25, base PR #221):
 * 1. "hammock price in AUD" -> sirf Cat Window Hammock A$44.95
 *    single-bind. Ambiguous hammock par options list honi chahiye:
 *    Dog Car Hammock A$79.95 + Cat Window Hammock A$44.95.
 *    Brain173 ambiguous test pass tha lekin live currency path
 *    (Brain168/175 currency intercept) ambiguous check bypass
 *    karta lagta hai. Currency word (AUD, US dollars, euros,
 *    pounds, dirhams, NZD) binding ko override na kare.
 * 2. PARTIAL "vestt prcie in US dollars" -> conversion note sahi
 *    lekin vest listed price A$59.95 nahi di. Listed price +
 *    conversion-not-listed note dono hon, invented rate kabhi nahi.
 * Class fix core-generic: currency composer ambiguous tied heads
 * par saari options list kare, typo head par listed price de.
 */
// Live-shape titles: descriptor suffix after the head noun
// ("Dog Cooling Vest — Wet, Wring & Wear", duplicate subset
// record "Dog Cooling Vest Australia" same price) and a
// mid-title head ("Dog Car Hammock Seat Cover", head "cover").
// Currency composer used head = LAST title token, so the dog
// hammock and the vest never bound: hammock single-bound the
// cat hammock, vestt got only the generic conversion note.
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
].join('\n\n');
const BAKERY_KB = [
  '[Sunrise Bakery] Sunrise Bakery — cakes baked daily.',
  '[Chocolate Cake] Product: Chocolate Cake\nPrice: $25',
  '[Vanilla Cake] Product: Vanilla Cake\nPrice: $22',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const BAKERY: any = { companyName: 'Sunrise Bakery', businessType: 'bakery', industry: 'Food' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess/i;
const NOTE = /conversion|listed nahi|exchange rate|andaza nahi/i;
const WHICH = /which one|which of|konsa|kaun sa|kon sa/i;

describe('brain176 ambiguous hammock + currency word (options, no single-bind)', () => {
  const cases = [
    'hammock price in AUD',
    'hammock price in AUD please',
    'hammock price in US dollars',
    'hammock price in USD',
    'hammock price in euros',
    'hammock price in pounds',
    'hammock price in dirhams',
    'hammock price in NZD',
    'hamock prcie in AUD',
    'hamock prcie in US dollars?',
  ];
  for (const msg of cases) {
    it(`"${msg}" -> dono hammocks + which`, async () => {
      const out = await ask(msg);
      console.log(`H176 "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(/79\.95/);
      expect(out.responseText).toMatch(/44\.95/);
      expect(out.responseText).toMatch(WHICH);
      if (!/\bAUD\b/.test(msg)) expect(out.responseText).toMatch(NOTE);
    });
  }
});

describe('brain176 typo + currency listed price + note (no invented rate)', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['vestt prcie in US dollars', /59\.95/, /64\.95|79\.95|94\.95|44\.95/],
    ['vestt prcie in euros?', /59\.95/, /64\.95|79\.95|94\.95|44\.95/],
    ['vestt prcie in AUD?', /59\.95/, /64\.95|79\.95|94\.95|44\.95/],
    ['matt prcie in US dollars?', /64\.95/, /59\.95|79\.95|94\.95/],
    ['cooling matt in euros?', /64\.95/, /59\.95|79\.95|94\.95/],
    ['dog car hamock prcie in US dollars?', /79\.95/, /44\.95|59\.95/],
    ['cat window hamock in euros?', /44\.95/, /79\.95|59\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`"${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`T176 "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
      if (!/\bAUD\b/.test(msg)) expect(out.responseText).toMatch(NOTE);
    });
  }
});

describe('brain176 exact-name currency + fountain options', () => {
  it('dog car hammock price in AUD -> single 79.95', async () => {
    const out = await ask('dog car hammock price in AUD');
    console.log('E1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
  it('cat window hammock price in euros -> single 44.95 + note', async () => {
    const out = await ask('cat window hammock price in euros');
    console.log('E2 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('fountain price in AUD -> dono fountain options + which', async () => {
    const out = await ask('fountain price in AUD');
    console.log('E3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('cat fountain price in euros -> dono options + note', async () => {
    const out = await ask('cat fountain price in euros');
    console.log('E4 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('cooling vest price in AUD -> single 59.95', async () => {
    const out = await ask('cooling vest price in AUD');
    console.log('E5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(WHICH);
  });
});

describe('brain176 duplicate / multi-mat shapes', () => {
  it('vestt duplicate subset records same price -> single offer, no which', async () => {
    const out = await ask('vestt prcie in US dollars');
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(WHICH);
    expect(out.responseText).toMatch(NOTE);
  });
  it('duplicate same-title fountain records different prices in AUD -> both', async () => {
    const dupKb = [
      '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
      '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
      '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
    ].join('\n\n');
    const out = await ask('fountain price in euros', dupKb);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('matt typo+currency with several mats -> options list + note', async () => {
    const matKb = [
      '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
      '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95',
      '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95\nVariant: Default | Price: AUD 54.95',
    ].join('\n\n');
    const out = await ask('matt prcie in US dollars?', matKb);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/49\.95/);
    expect(out.responseText).toMatch(/54\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('vestt descriptor-only title in US dollars -> 59.95 + note (live PARTIAL)', async () => {
    const vestKb = [
      '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
      '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
    ].join('\n\n');
    const out = await ask('vestt prcie in US dollars', vestKb);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('dog car hammock seat cover exact in AUD -> single 79.95', async () => {
    const out = await ask('dog car hammock seat cover price in AUD');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95/);
  });
});

describe('brain176 guards (leak / unknown / other vertical)', () => {
  it('SaaS tenant hammock price in AUD -> no store prices', async () => {
    const out = await ask('hammock price in AUD', HOME_KB, SAAS);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/44\.95|79\.95|94\.95|59\.95/);
  });
  it('unknown product in euros binds nothing', async () => {
    const out = await ask('flamingo prcie in euros?');
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95|94\.95|44\.95/);
  });
  it('bakery cake price in euros -> dono cakes + note (core-generic)', async () => {
    const out = await ask('cake price in euros', BAKERY_KB, BAKERY);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$25/);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('negation: not the hammock, vestt in US dollars -> vest only', async () => {
    const out = await ask('not the hammock, the vestt prcie in US dollars?');
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95|44\.95/);
  });
});
