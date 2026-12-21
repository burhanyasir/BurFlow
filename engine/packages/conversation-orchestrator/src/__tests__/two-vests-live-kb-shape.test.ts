import { describe, it, expect } from 'vitest';
import { extractProductCards, buildQuantityAnswer } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';
import { KB as LIVE_STORE_KB } from './phase2-verify20-variant.test';

// Live 11/12 (2026-12-18, PR120 merged): only WagBreeze
// "two vests total?" still deflected generically; Roman Urdu
// "do vest kitne ke?" answered A$99.95. The PR120 fixture carried
// one rich vest record + the vest harness, so its head-noun
// tie-break fired locally. Deeper live KB shapes it missed, each
// reproduced null/wrong before this fix:
//  - a thin SEO/prose vest record ("Dog Cooling Vest — WagBreeze
//    Australia", single price only) ahead of the labelled record:
//    first-wins dedupe dropped the rich Single/2-Pack variant
//    record, requirePack nulled, the derived singles total was
//    verifier-declined -> exact generic deflection at brain level.
//  - descriptor suffixes behind hyphen/colon/paren, "for Dogs",
//    "Australia", colour: head noun was wear/dogs/australia/blue,
//    so the tie-break never fired.
//  - the same vest listed under two titles (Dog/Pet Cooling Vest)
//    at identical prices: two head bases -> null.
//  - a short sibling title ("Vest Harness") passing
//    bindNamedCards' ratio bar while the long vest title did not:
//    bindNamedCards pre-empted arbitration and totalled the
//    harness pack A$119.90.
// Distinct vest products at different prices stay ambiguous.

const vest = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const harness = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 119.90',
  'Variant: Yellow / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock',
].join('\n');
const OTHERS = [
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
].join('\n');
const HARNESS = harness('Dog Cooling Vest Harness — Reflective Quick-Release');

const SHAPES: Record<string, string> = {
  'thin SEO record first': [
    '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest — WagBreeze Australia\nPrice: AUD 59.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    vest('Dog Cooling Vest — Wet, Wring & Wear'), HARNESS, OTHERS,
  ].join('\n'),
  'thin prose record first': [
    '[Dog Cooling Vest — WagBreeze Australia] The Dog Cooling Vest is A$59.95. https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    vest('Dog Cooling Vest — Wet, Wring & Wear'), HARNESS, OTHERS,
  ].join('\n'),
  'hyphen descriptor': [
    vest('Dog Cooling Vest - Wet, Wring & Wear'),
    harness('Dog Cooling Vest Harness - Reflective Quick-Release'), OTHERS,
  ].join('\n'),
  'colon descriptor': [
    vest('Dog Cooling Vest: Wet, Wring & Wear'),
    harness('Dog Cooling Vest Harness: Reflective Quick-Release'), OTHERS,
  ].join('\n'),
  'paren descriptor': [
    vest('Dog Cooling Vest (Wet, Wring & Wear)'),
    harness('Dog Cooling Vest Harness (Reflective)'), OTHERS,
  ].join('\n'),
  'for-dogs suffix': [
    vest('Cooling Vest for Dogs'), harness('Cooling Vest Harness for Dogs'), OTHERS,
  ].join('\n'),
  'australia suffix': [
    vest('Dog Cooling Vest Australia'),
    harness('Dog Cooling Vest Harness Australia'), OTHERS,
  ].join('\n'),
  'colour suffix': [
    vest('Dog Cooling Vest - Blue'), harness('Dog Cooling Vest Harness - Yellow'), OTHERS,
  ].join('\n'),
  'duplicate Dog/Pet titles, same offer': [
    vest('Dog Cooling Vest — Wet, Wring & Wear'),
    vest('Pet Cooling Vest — Wet, Wring & Wear'), HARNESS, OTHERS,
  ].join('\n'),
  'duplicate Whop-style title, same offer': [
    vest('Wet, Wring & Wear Cooling Vest'),
    vest('Dog Cooling Vest — Wet, Wring & Wear'), HARNESS, OTHERS,
  ].join('\n'),
  'short sibling harness title': [
    vest('Dog Cooling Vest — Wet, Wring & Wear'), harness('Vest Harness'), OTHERS,
  ].join('\n'),
  'pack-of-2 variant label': [
    '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
    'Price: AUD 59.95',
    'Variant: XS / Single | Price: AUD 59.95',
    'Variant: XS / Pack of 2 | Price: AUD 99.95',
    HARNESS, OTHERS,
  ].join('\n'),
};

describe('two vests: deeper live KB shapes (unit, exact asks)', () => {
  for (const [name, kb] of Object.entries(SHAPES)) {
    it(`${name}: "two vests total?" is A$99.95, never harness/singles`, () => {
      const cards = extractProductCards(kb, 96);
      const en = buildQuantityAnswer('two vests total?', cards, 'en', [],
        { requirePack: true })!;
      expect(en).toContain('A$99.95 in total');
      expect(en).not.toContain('119.90');
      expect(en).not.toMatch(/Harness/);
      const ru = buildQuantityAnswer('do vest kitne ke?', cards, 'roman-urdu', [],
        { requirePack: true })!;
      expect(ru).toContain('Do ka total A$99.95 hai');
      expect(ru).toContain('bachat');
    });
  }

  it('spelled quantity never binds an unrelated "Two ..." title (live digit-vs-word split)', () => {
    const kb = [
      vest('Dog Cooling Vest — Wet, Wring & Wear'), HARNESS, OTHERS,
      '[Two Total Care Kit] Product: Two Total Care Kit\nPrice: AUD 49.95',
    ].join('\n');
    const cards = extractProductCards(kb, 96);
    const a = buildQuantityAnswer('two vests total?', cards, 'en', [],
      { requirePack: true })!;
    expect(a).toContain('A$99.95 in total');
  });

  it('named harness still totals the harness pack on the thin-first shape', () => {
    const cards = extractProductCards(SHAPES['thin SEO record first'], 96);
    const a = buildQuantityAnswer('two vest harnesses total?', cards, 'en', [])!;
    expect(a).toContain('119.90');
    expect(a).not.toContain('99.95');
  });

  it('distinct vest products at different prices: every tied total quoted, asks which (brain47)', () => {
    // Brain47 supersedes the null lock: a bare shared head quotes
    // each tied product's total and asks which one (brain42/46
    // never-silent-pick rule) instead of declining into a canned
    // reply. No single total is presented as THE total.
    const kb = [
      vest('Dog Cooling Vest — Wet, Wring & Wear'),
      '[Reflective Dog Vest] Product: Reflective Dog Vest\nPrice: AUD 39.95',
      HARNESS, OTHERS,
    ].join('\n');
    const cards = extractProductCards(kb, 96);
    const a = buildQuantityAnswer('two vests total?', cards, 'en', [])!;
    expect(a).toContain('79.90');
    expect(a).toContain('99.95');
    expect(a).toMatch(/which one/i);
  });

  it('category-only tie ("two cooling total?") still declines', () => {
    const cards = extractProductCards(SHAPES['hyphen descriptor'], 96);
    expect(buildQuantityAnswer('two cooling total?', cards, 'en', [])).toBeNull();
  });
});

function provider(ranked: string, dump: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, prov: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: prov,
    businessProfile: {
      companyName: 'WagBreeze', businessType: 'E-commerce',
      domain: 'wagbreeze-au.myshopify.com',
    },
  } as any);
  return out.responseText as string;
}
const GENERIC = /don't have that in the details listed here/i;
// Thin SEO record ahead of the rich record in the dump: the exact
// brain-level generic deflection reproduced before this fix.
const THIN_FIRST_DUMP = [
  '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest — WagBreeze Australia\nPrice: AUD 59.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  LIVE_STORE_KB, OTHERS,
].join('\n');

describe('two vests: brain exact asks on deeper live KB', () => {
  it('EN "two vests total?" thin-first dump: A$99.95 total, no deflection', async () => {
    const a = await ask('two vests total?',
      provider(THIN_FIRST_DUMP, THIN_FIRST_DUMP));
    expect(a).toContain('A$99.95 in total');
    expect(a).not.toContain('119.90');
    expect(a).not.toMatch(GENERIC);
  });
  it('Roman Urdu "do vest kitne ke?" thin-first dump still A$99.95', async () => {
    const a = await ask('do vest kitne ke?',
      provider(THIN_FIRST_DUMP, THIN_FIRST_DUMP));
    expect(a).toContain('99.95');
    expect(a).toMatch(/ka total|bachat/);
    expect(a).not.toMatch(GENERIC);
  });
  it('EN exact on hyphen-descriptor catalogue: total, not a bare price', async () => {
    const kb = SHAPES['hyphen descriptor'];
    const a = await ask('two vests total?', provider(kb, kb));
    expect(a).toContain('A$99.95 in total');
    expect(a).not.toMatch(GENERIC);
  });
  it('EN exact with duplicate Dog/Pet vest titles: A$99.95 total', async () => {
    const kb = SHAPES['duplicate Dog/Pet titles, same offer'];
    const a = await ask('two vests total?', provider(kb, kb));
    expect(a).toContain('A$99.95 in total');
    expect(a).not.toContain('119.90');
    expect(a).not.toMatch(GENERIC);
  });
});
