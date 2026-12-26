import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1953 (live PR #235, probe 2026-12-26 19:48 PKT):
 * "3 cooling vest lun to total kitna hoga?" answered
 * "Teen Dog Cooling Vest — Wet, Wring & Wear ka total
 * A$179.85 hoga (3 × A$59.95)" beside a listed 2-pack
 * A$99.95 — cheapest correct total is 2-pack + single
 * A$159.90. Class: EVERY quantity total prices the cheapest
 * combination of the tenant's listed single/pack forms,
 * generically (any tenant/currency/pack size), never
 * qty x single beside a cheaper listed pack, never an
 * invented pack, never a pricier-per-unit pack forced.
 * Root causes fixed: targeted pack retrieval query carried
 * Roman-Urdu function words ("cooling vest lun kitna hoga
 * 2-pack price") ranking the pack record out; negation,
 * ambiguous-options and item+add-on composers multiplied
 * the single price; the maths completer missed a separate
 * code-priced pack card; code-priced pack forms ("AUD
 * 99.95") read as a different currency and were filtered.
 */
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const GEN: any = { companyName: 'Test General Store', businessType: 'retail', industry: 'Retail store' };
function ask(message: string, kb: string, profile: any = WAG, providerOverride?: any) {
  const provider: any = providerOverride || { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
// Variant-pack shape (typed record).
const KB_VARIANT = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  SHIP,
].join('\n\n');
// Separate pack-card shape (live catalogue).
const KB_CARD = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  SHIP,
].join('\n\n');
// Generic tenant: EUR 3-pack cheaper, USD pack pricier per unit,
// no-pack product.
const KB_GEN = [
  '[Cotton Socks] Product: Cotton Socks\nPrice: EUR 10.00\nVariant: Single | Price: EUR 10.00 | Availability: In stock',
  '[Cotton Socks 3-Pack] Product: Cotton Socks 3-Pack\nPrice: EUR 24.00\nVariant: Default | Price: EUR 24.00 | Availability: In stock',
  '[Scented Candle] Product: Scented Candle\nPrice: USD 20.00\nVariant: Single | Price: USD 20.00 | Availability: In stock',
  '[Scented Candle 2-Pack] Product: Scented Candle 2-Pack\nPrice: USD 45.00\nVariant: Default | Price: USD 45.00 | Availability: In stock',
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: USD 15.00\nVariant: Default | Price: USD 15.00 | Availability: In stock',
  '[Shipping policy] Shipping is free. Delivery takes 3-5 business days.',
].join('\n\n');

describe('brain1953 pack-total: exact live ask, both record shapes', () => {
  it.each([['variant', KB_VARIANT], ['card', KB_CARD]])(
    'exact live ask (%s) = 159.90, never 179.85', async (_name, kb) => {
      const out = await ask('3 cooling vest lun to total kitna hoga?', kb);
      expect(out.responseText).toMatch(/159\.90/);
      expect(out.responseText).not.toMatch(/179\.85/);
      expect(out.responseText).toMatch(/99\.95/);
      expect(out.responseText).toMatch(/59\.95/);
    });
  it('English typed + chip-equivalent phrasings = 159.90', async () => {
    for (const q of [
      'how much for 3 cooling vests in total?',
      '3 cooling vests total?',
      'How much for 3 cooling vests?',
      'teen cooling vest ka total kitna hoga?',
    ]) {
      const out = await ask(q, KB_CARD);
      expect(out.responseText, q).toMatch(/159\.90/);
      expect(out.responseText, q).not.toMatch(/179\.85/);
    }
  });
});

describe('brain1953 pack-total: neighbour matrix N=1..5', () => {
  it('N=1 single price, N=2 pack, N=3 pack+single, N=4 two packs, N=5 two packs+single', async () => {
    const cases: Array<[string, RegExp, RegExp]> = [
      ['1 cooling vest ka total kitna hoga?', /59\.95/, /99\.95/],
      ['2 cooling vest lun to total kitna hoga?', /99\.95/, /119\.90/],
      ['3 cooling vest lun to total kitna hoga?', /159\.90/, /179\.85/],
      ['4 cooling vest lun to total kitna hoga?', /199\.90/, /239\.80/],
      ['5 cooling vest lun to total kitna hoga?', /259\.85/, /299\.75/],
    ];
    for (const [q, want, never] of cases) {
      const out = await ask(q, KB_CARD);
      expect(out.responseText, q).toMatch(want);
      expect(out.responseText, q).not.toMatch(never);
    }
  });
  it('no-pack product totals singles honestly (mat)', async () => {
    const out = await ask('3 cooling mat lun to total kitna hoga?', KB_CARD);
    expect(out.responseText).toMatch(/194\.85/);
    expect(out.responseText).not.toMatch(/pack/i);
  });
});

describe('brain1953 pack-total: generic tenant, other currency/pack size', () => {
  it('EUR 3-pack: 4 socks = 3-pack + single = EUR 34, never 40', async () => {
    const out = await ask('how much for 4 cotton socks in total?', KB_GEN, GEN);
    expect(out.responseText).toMatch(/34/);
    expect(out.responseText).not.toMatch(/40\.00/);
  });
  it('EUR 3-pack: 6 socks = two 3-packs = EUR 48', async () => {
    const out = await ask('6 cotton socks ka total kitna hoga?', KB_GEN, GEN);
    expect(out.responseText).toMatch(/48/);
    expect(out.responseText).not.toMatch(/60\.00/);
  });
  it('pack pricier per unit is never forced: 3 candles = 3 singles USD 60, not 2-pack+single 65', async () => {
    const out = await ask('how much for 3 scented candles in total?', KB_GEN, GEN);
    expect(out.responseText).toMatch(/60/);
    expect(out.responseText).not.toMatch(/65/);
  });
  it('pack pricier per unit: 2 candles = 2 singles USD 40, not the USD 45 pack', async () => {
    const out = await ask('2 scented candle lun to total kitna hoga?', KB_GEN, GEN);
    expect(out.responseText).toMatch(/40/);
    expect(out.responseText).not.toMatch(/45/);
  });
  it('no-pack tenant product: 3 mugs = USD 45 singles, no invented pack', async () => {
    const out = await ask('how much for 3 ceramic mugs in total?', KB_GEN, GEN);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(/pack/i);
  });
});

describe('brain1953 pack-total: sibling composers', () => {
  it('negation + quantity (variant pack) = 159.90', async () => {
    const out = await ask('mat nahi chahiye, sirf vest, teen vest ka total kitna hoga?', KB_VARIANT);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('negation + quantity (separate pack card) = 159.90', async () => {
    const out = await ask('mat nahi chahiye, sirf vest, teen vest ka total kitna hoga?', KB_CARD);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('negation EN = 159.90', async () => {
    const out = await ask("I don't want the mat, just the vest — total for three vests?", KB_VARIANT);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
  });
  it('ambiguous options price each option cheapest-combo', async () => {
    const kb = [
      '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95 - AUD 139.95\nVariant: Single | Price: AUD 79.95 | Availability: In stock\nVariant: 2-Pack | Price: AUD 139.95 | Availability: In stock',
      '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95 | Availability: In stock',
      SHIP,
    ].join('\n\n');
    const out = await ask('how much for 3 hammocks in total?', kb);
    expect(out.responseText).toMatch(/219\.90/);
    expect(out.responseText).not.toMatch(/239\.85/);
    expect(out.responseText).toMatch(/149\.85/);
  });
  it('item + add-on total prices item cheapest-combo (GBP)', async () => {
    const kb = [
      '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 200 - GBP 350\nVariant: Single | Price: GBP 200 | Availability: In stock\nVariant: 2-Pack | Price: GBP 350 | Availability: In stock',
      '[Delivery and assembly] Assembly costs GBP 49 per order. Delivery is free.',
    ].join('\n\n');
    const out = await ask('3 oak dining tables with assembly, what is the total?', kb, GEN);
    expect(out.responseText).toMatch(/599/);
    expect(out.responseText).not.toMatch(/649/);
  });
});

describe('brain1953 pack-total: pack record outside ranked pool', () => {
  it('targeted pack retrieval query names product only; combo still found', async () => {
    const singleOnly = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
      SHIP,
    ].join('\n\n');
    const packChunk = '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95 | Availability: In stock';
    const queries: string[] = [];
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async (q: string) => {
        queries.push(q);
        const toks = q.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
        const junk = toks.some((t) => ['lun', 'kitna', 'hoga', 'loon', 'total'].includes(t));
        return /pack/.test(q) && !junk ? `${packChunk}\n\n${singleOnly}` : singleOnly;
      },
      getBusinessKnowledge: () => singleOnly,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const out = await ask('3 cooling vest lun to total kitna hoga?', singleOnly, WAG, provider);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/179\.85/);
    expect(queries.some((q) => /lun|kitna|hoga/.test(q))).toBe(false);
  });
});
