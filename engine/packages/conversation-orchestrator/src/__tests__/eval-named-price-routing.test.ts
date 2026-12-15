import { describe, it, expect } from 'vitest';
import {
  bindNamedCards, relevantProductCards, correctNamedPriceHeadline,
  buildQuantityAnswer, ensureQuantityTotal, parseRequestedQuantity,
  detectSalesIntent, buildSizeAnswer, buildWrongSizeExchangeAnswer,
  ProductCard,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

// Eval-shaped cards in live retrieval order: combo bundle first.
const CARDS: ProductCard[] = [
  { title: 'Cooling Vest + Cooling Bandana Bundle', price: 'A$74.90', url: 'https://wagbreeze-au.myshopify.com/products/cooling-vest-cooling-bandana-bundle' },
  { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', compareAtPrice: 'A$39.95', url: 'https://wagbreeze-au.myshopify.com/products/cooling-bandana-2-pack' },
  { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95', url: 'https://wagbreeze-au.myshopify.com/products/dog-cooling-vest' },
  { title: 'Dog Cooling Vest 2-Pack', price: 'A$99.95', url: 'https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-2-pack' },
];

describe('Q3 named-product price routing', () => {
  it('exact/shortest title match binds first, combo does not outrank standalone', () => {
    expect(bindNamedCards(CARDS, 'How much is the cooling bandana?')[0].title)
      .toBe('Cooling Bandana 2-Pack');
    expect(bindNamedCards(CARDS, 'How much is the dog cooling vest?')[0].title)
      .toContain('Dog Cooling Vest —');
  });
  it('bundle headlines only when a bundle is asked for', () => {
    expect(bindNamedCards(CARDS, 'How much is the cooling vest and bandana bundle?')[0].title)
      .toContain('Bundle');
  });
  it('card order follows the named product even when reply quoted the bundle', () => {
    const rel = relevantProductCards(
      CARDS, 'How much is the cooling bandana?',
      'The Cooling Vest + Cooling Bandana Bundle is A$74.90.');
    expect(rel[0].title).toBe('Cooling Bandana 2-Pack');
    expect(rel[0].price).toBe('A$24.95');
  });
  it('headline guard replaces the bundle headline with the bandana price', () => {
    const fixed = correctNamedPriceHeadline(
      'The Cooling Vest + Cooling Bandana Bundle is A$74.90.',
      CARDS, 'How much is the cooling bandana?');
    expect(fixed).toContain('Cooling Bandana 2-Pack');
    expect(fixed).toContain('A$24.95');
    expect(fixed).not.toContain('74.90');
  });
  it('headline guard keeps genuine extra facts after the correct headline', () => {
    const fixed = correctNamedPriceHeadline(
      'The Cooling Vest + Cooling Bandana Bundle is A$74.90. Shipping is free Australia-wide.',
      CARDS, 'How much is the cooling bandana and shipping?');
    expect(fixed.indexOf('A$24.95')).toBeLessThan(fixed.indexOf('Shipping'));
    expect(fixed).not.toContain('74.90');
  });
  it('headline guard leaves a correct answer untouched', () => {
    const ok = 'The Cooling Bandana 2-Pack is A$24.95.';
    expect(correctNamedPriceHeadline(ok, CARDS, 'How much is the cooling bandana?')).toBe(ok);
  });
});

describe('Q2 quantity/pack total first', () => {
  it('parses quantities, not measurements or sizes', () => {
    expect(parseRequestedQuantity('What if I buy two vests?')).toBe(2);
    expect(parseRequestedQuantity('how much for 3?')).toBe(3);
    expect(parseRequestedQuantity('What sizes does it come in?')).toBeNull();
    expect(parseRequestedQuantity('my dog is 15 kg, what size?')).toBeNull();
  });
  it('two vests states the 2-pack total first, then per-unit and saving', () => {
    const a = buildQuantityAnswer('What if I buy two vests?', CARDS)!;
    expect(a).toContain('A$99.95 in total');
    expect(a).toContain('saving A$19.95');
    // No derived per-unit / singles-total amounts: the grounding
    // verifier declines replies quoting amounts absent from the KB.
    expect(a).not.toMatch(/49\.9[78]|119\.90/);
  });
  it('quantity without a pack card totals quantity × single', () => {
    const singles = CARDS.filter((c) => !/2-Pack|Bundle/.test(c.title));
    const a = buildQuantityAnswer('What if I buy three vests?', singles)!;
    expect(a).toContain('A$179.85 in total');
  });
  it('post-guard prepends the total to a per-unit-only model answer', () => {
    const live = 'For two-dog homes A$49.98 per vest · save A$19.95 vs two singles · one on, one drying.';
    const fixed = ensureQuantityTotal(live, 'What if I buy two vests?', CARDS);
    expect(fixed).toContain('A$99.95 in total');
    expect(fixed.indexOf('99.95')).toBeLessThan(fixed.indexOf('49.98'));
  });
  it('post-guard computes total from per-unit when no card data exists', () => {
    const live = 'That works out to A$49.98 per vest.';
    const fixed = ensureQuantityTotal(live, 'What if I buy two vests?', []);
    expect(fixed).toContain('A$99.96 in total');
  });
  it('post-guard reconstructs exact total from saving + single, no pack card', () => {
    const live = 'A$49.98 per vest · save A$19.95 vs two singles.';
    const noPack = CARDS.filter((c) => c.title !== 'Dog Cooling Vest 2-Pack');
    const fixed = ensureQuantityTotal(live, 'What if I buy two vests?', noPack);
    expect(fixed).toContain('A$99.95 in total');
  });
  it('post-guard leaves an answer that already states the total', () => {
    const ok = 'Two would be A$99.95 in total, at A$49.98 each.';
    expect(ensureQuantityTotal(ok, 'What if I buy two vests?', CARDS)).toBe(ok);
  });
});

const POLICY = [
  '[Returns — WagBreeze Australia] You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
  '[Shipping Policy — WagBreeze Australia] Orders are usually dispatched within 1-3 business days.',
  'Variant: S',
].join('\n');

describe('Q28 wrong-size follow-up is exchange, not size list', () => {
  it('intent routing: size-is-wrong beats size', () => {
    expect(detectSalesIntent('And if the size is wrong?')).toBe('returns');
    expect(detectSalesIntent('What if it doesn\'t fit?')).toBe('returns');
    expect(detectSalesIntent('What sizes does the vest come in?')).toBe('size');
  });
  it('size builder refuses wrong-size asks', () => {
    expect(buildSizeAnswer('And if the size is wrong?', POLICY, 'en')).toBeNull();
  });
  it('exchange answer quotes the 30-day terms and return postage', () => {
    const a = buildWrongSizeExchangeAnswer(POLICY)!;
    expect(a).toMatch(/30 days/);
    expect(a).toMatch(/return postage/);
    expect(a).not.toMatch(/sizes listed/i);
  });
});

// Brain-level, eval-shaped knowledge with the bundle record first
// (live retrieval order) — routing must not depend on pool order.
const KB = [
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle',
  'Price: 74.90',
  'URL: https://wagbreeze-au.myshopify.com/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack',
  'Price: 24.95',
  'URL: https://wagbreeze-au.myshopify.com/products/cooling-bandana-2-pack',
  '[Dog Cooling Vest — WagBreeze Australia] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: 59.95',
  'Variant: Small | Price: 59.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest 2-Pack — WagBreeze Australia] Product: Dog Cooling Vest 2-Pack',
  'Price: 99.95',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-2-pack',
  '[Shipping Policy — WagBreeze Australia] Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns — WagBreeze Australia] You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n');

const provider: any = {
  hasOwnKnowledge: () => true,
  getRelevantKnowledge: async () => KB,
  getBusinessKnowledge: () => KB,
  getAvailableTopics: () => [],
  getTopicResponse: () => null,
  resolveTopic: () => null,
};

async function ask(message: string, turns: any[] = []) {
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' },
  } as any);
  return out;
}

describe('brain-level eval routing', () => {
  it('Q3 bandana headlines A$24.95 and its card leads', async () => {
    const out = await ask('How much is the cooling bandana?');
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).not.toContain('74.90');
    expect(out.uiState.productCards[0].title).toBe('Cooling Bandana 2-Pack');
  });
  it('Q2 two vests states A$99.95 total before per-unit', async () => {
    const out = await ask('What if I buy two vests?');
    expect(out.responseText).toContain('99.95');
    expect(out.responseText.indexOf('99.95'))
      .toBeLessThan(out.responseText.search(/49\.9[78]/) >= 0
        ? out.responseText.search(/49\.9[78]/) : Infinity);
  });
  it('Q28 dispatch then wrong-size follow-up gives 30-day exchange', async () => {
    const out = await ask('And if the size is wrong?', [
      { message: 'When will it dispatch?', response: 'Orders are usually dispatched within 1-3 business days.' },
    ]);
    expect(out.responseText).toMatch(/30 days/);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).not.toMatch(/sizes listed/i);
  });
});
