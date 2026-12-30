import { describe, expect, it } from 'vitest';
import {
  buildQuantityAnswer, ensureQuantityTotal, ProductCard,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

/**
 * Phase 0 fail-closed guard (2026-12-30 delegation). Live fail:
 * typed "3 vest ka total kitna hoga?" answered the single price
 * A$59.95 alone because the pack form fell out of ranked
 * retrieval + the budgeted dump, buildQuantityAnswer(requirePack)
 * returned null, and ensureQuantityTotal left the single-price
 * answer untouched. A quantity/total ask must never end in a
 * single price: deterministic total, or clarify/handoff wording
 * (which form/size + leave contact for the team to confirm) —
 * never an invented total either.
 *
 * Fixtures are live-shaped on purpose: the provider hands over a
 * ranked subset (pack form absent) and a budgeted dump (pack
 * record sliced out by the budget). The full KB in both places
 * is banned here — that shape is exactly what hid this class.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
// Ranked subset as retrieval returned it live: single + duplicate
// records, sibling pack, NO vest pack form anywhere.
const RANKED_NO_PACK = [
  rec('Shop the Cooling Vest', 'AUD 59.95'),
  rec('Dog Cooling Vest — Wet, Wring & Wear', 'AUD 59.95'),
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Cooling Bandana', 'AUD 24.95'),
  rec('Cooling Bandana 2-Pack', 'AUD 44.95'),
  SHIP,
].join('\n\n');
// Budgeted dump simulation: filler records eat the budget and the
// vest pack record at the tail is sliced out before the brain
// ever sees it.
const filler = Array.from({ length: 40 }, (_, i) =>
  rec(`Guide Article ${i} About Summer Pet Care And Hydration`, 'AUD 0.00')).join('\n\n');
const DUMP_BUDGETED_NO_PACK = [
  rec('Shop the Cooling Vest', 'AUD 59.95'),
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  filler,
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'),
].join('\n\n').slice(0, 6000);
const PACK_RECORD = rec('Dog Cooling Vest 2-Pack', 'AUD 99.95');

const CARDS_NO_PACK: ProductCard[] = [
  { title: 'Shop the Cooling Vest', price: 'A$59.95' },
  { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95' },
  { title: 'Sale Dog Cooling Vest', price: 'A$84.95' },
  { title: 'Cooling Bandana 2-Pack', price: 'A$44.95' },
];
const CARDS_WITH_PACK: ProductCard[] = [
  ...CARDS_NO_PACK,
  { title: 'Dog Cooling Vest 2-Pack', price: 'A$99.95' },
];
// Per-unit duplicate pack record only (live card pool shape):
// the 2-pack card carries A$49.98, the real pack price is absent.
const CARDS_PER_UNIT_PACK: ProductCard[] = [
  { title: 'Shop the Cooling Vest', price: 'A$59.95' },
  { title: 'Dog Cooling Vest 2-Pack', price: 'A$49.98' },
];

const CLARIFY_RU = /konsa|contact|team/i;
const CLARIFY_EN = /which|contact|team/i;

describe('phase0 fixture shape (live-shaped, never full KB both places)', () => {
  it('ranked subset and budgeted dump carry no vest pack form', () => {
    expect(RANKED_NO_PACK).not.toContain('99.95');
    expect(DUMP_BUDGETED_NO_PACK).not.toContain('99.95');
    expect(DUMP_BUDGETED_NO_PACK.length).toBeLessThanOrEqual(6000);
  });
});

describe('phase0 fail-closed: quantity ask never ends in a single price', () => {
  it('3 vest, pack form missing everywhere: single-price answer becomes clarify/handoff', () => {
    const live = 'Shop the Cooling Vest ki price A$59.95 hai.';
    const fixed = ensureQuantityTotal(
      live, '3 vest ka total kitna hoga?', CARDS_NO_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: DUMP_BUDGETED_NO_PACK });
    expect(fixed).not.toBe(live);
    expect(fixed).not.toContain('59.95');
    expect(fixed).not.toContain('159.90');
    expect(fixed).toMatch(CLARIFY_RU);
  });

  it('2 vest, single price labelled as the total is still blocked', () => {
    const fixed = ensureQuantityTotal(
      'Total A$59.95 hoga.', '2 vest ka total kitna hoga?',
      CARDS_NO_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: RANKED_NO_PACK });
    expect(fixed).not.toContain('59.95');
    expect(fixed).toMatch(CLARIFY_RU);
  });

  it('non-commerce vertical: 3 sessions answered at the single session price becomes clarify', () => {
    const cards: ProductCard[] = [
      { title: 'Teeth Whitening Session', price: '$80.00' },
    ];
    const fixed = ensureQuantityTotal(
      'A Teeth Whitening Session is $80.00.',
      'How much for 3 whitening sessions in total?',
      cards, 'en', [], { requirePack: true, knowledge: '' });
    expect(fixed).not.toContain('80.00');
    expect(fixed).toMatch(CLARIFY_EN);
  });

  it('guard: an honest singles total already stated is left alone', () => {
    const ok = 'Teen ka total A$179.85 hoga (3 × A$59.95).';
    expect(ensureQuantityTotal(
      ok, '3 vest ka total kitna hoga?', CARDS_NO_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: DUMP_BUDGETED_NO_PACK })).toBe(ok);
  });

  it('guard: pack form present still totals 3 vest at A$159.90', () => {
    const a = buildQuantityAnswer(
      '3 vest ka total kitna hoga?', CARDS_WITH_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: RANKED_NO_PACK });
    expect(a).toContain('159.90');
  });
});

describe('phase0 pack+single basket grammar', () => {
  it('"2 vest pack aur 1 single vest" with pack price listed totals A$159.90', () => {
    const a = buildQuantityAnswer(
      '2 vest pack aur 1 single vest ka total kitna hoga?',
      CARDS_WITH_PACK, 'roman-urdu', [],
      { knowledge: RANKED_NO_PACK });
    expect(a).toContain('159.90');
    expect(a).not.toContain('179.85');
  });

  it('"2 vest pack aur 1 single vest" with no pack price anywhere clarifies, never substitutes singles', () => {
    const a = buildQuantityAnswer(
      '2 vest pack aur 1 single vest ka total kitna hoga?',
      CARDS_NO_PACK, 'roman-urdu', [],
      { knowledge: DUMP_BUDGETED_NO_PACK });
    expect(a).not.toBeNull();
    expect(a).not.toContain('179.85');
    expect(a).not.toContain('159.90');
    expect(a).not.toContain('59.95');
    expect(a).toMatch(CLARIFY_RU);
  });
});

describe('phase0 per-unit pack card never becomes the total', () => {
  it('2 vest with only the A$49.98 per-unit pack record: no A$49.98 total', () => {
    const a = buildQuantityAnswer(
      '2 vest ka total kitna hoga?', CARDS_PER_UNIT_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: RANKED_NO_PACK });
    expect(a === null || !a.includes('49.98')).toBe(true);
  });

  it('3 vest with only the per-unit pack record: no invented combo off A$49.98', () => {
    const a = buildQuantityAnswer(
      '3 vest ka total kitna hoga?', CARDS_PER_UNIT_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: RANKED_NO_PACK });
    expect(a === null || !/49\.98|109\.93/.test(a)).toBe(true);
  });

  it('ensure guard: per-unit pack card price quoted as the 2-vest total is blocked', () => {
    const fixed = ensureQuantityTotal(
      'Do ka total A$49.98 hai.', '2 vest ka total kitna hoga?',
      CARDS_PER_UNIT_PACK, 'roman-urdu', [],
      { requirePack: true, knowledge: RANKED_NO_PACK });
    expect(fixed).not.toContain('49.98');
    expect(fixed).toMatch(CLARIFY_RU);
  });
});

describe('phase0 brain level, live-shaped provider', () => {
  const STORE: any = {
    companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
    industry: 'E-commerce',
  };
  function ask(message: string, relevant: (q: string) => string) {
    const provider: any = {
      hasOwnKnowledge: () => true,
      // Ranked subset only; the dump is the budgeted slice. The
      // full KB is never handed over in both places.
      getRelevantKnowledge: async (q: string) => relevant(q),
      getBusinessKnowledge: () => DUMP_BUDGETED_NO_PACK,
      getAvailableTopics: () => [], getTopicResponse: () => null,
      resolveTopic: () => null,
    };
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    return processConversationBrain({
      message, responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider, businessProfile: STORE,
    } as any) as Promise<any>;
  }

  it('pack+single basket, pack nowhere reachable: clarify/handoff, no singles substitution', async () => {
    const out = await ask(
      '2 vest pack aur 1 single vest ka total kitna hoga?',
      () => RANKED_NO_PACK);
    expect(out.responseText).not.toContain('179.85');
    expect(out.responseText).not.toContain('159.90');
    expect(out.responseText).toMatch(CLARIFY_RU);
  });

  it('guard: pack record reachable only via targeted pack retrieval still totals A$159.90', async () => {
    const out = await ask(
      '2 vest pack aur 1 single vest ka total kitna hoga?',
      (q) => (/pack/i.test(q) ? `${RANKED_NO_PACK}\n\n${PACK_RECORD}` : RANKED_NO_PACK));
    expect(out.responseText).toContain('159.90');
  });

  it('3 vest, pack nowhere reachable: never the single price alone', async () => {
    const out = await ask(
      '3 vest ka total kitna hoga?', () => RANKED_NO_PACK);
    // Honest singles total or clarify/handoff both pass; the
    // single price standing alone as the answer never does.
    expect(out.responseText).not.toMatch(
      /price A\$59\.95 hai\.?\s*$/);
    expect(/179\.85|159\.90/.test(out.responseText)
      || CLARIFY_RU.test(out.responseText)).toBe(true);
  });
});
