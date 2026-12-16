import { describe, it, expect } from 'vitest';
import {
  extractProductCards, relevantProductCards, extractCitations,
  buildComparisonAnswer, moneyValue, moneyMonthlyValue,
} from '../advanced-sales';

describe('batch4 card money parsing', () => {
  it('parses k/m magnitudes instead of dropping them', () => {
    const cards = extractProductCards([
      'Product: Enterprise Platform',
      'Price: $1.2k',
      'Product: Annual Suite',
      'Price: US$2m',
    ].join('\n'), 8);
    expect(cards.find((c) => c.title === 'Enterprise Platform')?.price).toBe('$1200.00');
    expect(cards.find((c) => c.title === 'Annual Suite')?.price).toBe('US$2000000.00');
    expect(moneyValue('$1.2k')).toBe(1200);
    expect(moneyValue('$2m')).toBe(2_000_000);
  });

  it('keeps billing period on labelled and prose prices', () => {
    const cards = extractProductCards([
      'Product: Weekly Plan',
      'Price: $49 per week',
      'Starter Plan is $30 per month for small teams.',
      'Growth Plan is $588/year for growing teams.',
    ].join('\n'), 8);
    expect(cards.find((c) => c.title === 'Weekly Plan')?.price).toBe('$49.00/week');
    expect(cards.find((c) => c.title === 'Starter Plan')?.price).toBe('$30.00/month');
    expect(cards.find((c) => c.title === 'Growth Plan')?.price).toBe('$588.00/year');
  });

  it('ranges have no single money value', () => {
    expect(moneyValue('$40-$60')).toBeNull();
    expect(moneyValue('$40 to $60')).toBeNull();
    expect(moneyValue('$40–$60')).toBeNull();
    expect(moneyValue('from $40')).toBeNull();
  });

  it('cheapest ranks by monthly equivalent, not face value', () => {
    expect(moneyMonthlyValue('$10/week')).toBeGreaterThan(moneyMonthlyValue('$30/month')!);
    const answer = buildComparisonAnswer([
      { title: 'Weekly Plan', price: '$10.00/week' },
      { title: 'Monthly Plan', price: '$30.00/month' },
    ], 'en', 'Which plan is cheapest?');
    expect(answer).toContain('lowest price is the Monthly Plan');
    expect(answer).toContain('monthly-equivalent');
  });
});

describe('batch4 card relevance', () => {
  const cards = [
    { title: 'Cooling Vest', price: '$59.95', url: 'https://shop.example/products/vest' },
    { title: 'Cooling Mat', price: '$75.00', url: 'https://shop.example/products/mat' },
    { title: 'Cooling Bandana', price: '$24.95', url: 'https://shop.example/products/bandana' },
  ];

  it('amount alone does not make a card relevant', () => {
    const relevant = relevantProductCards(cards, 'How much is shipping?', 'Shipping is free over $75.00.');
    expect(relevant.map((c) => c.title)).not.toContain('Cooling Mat');
  });

  it('a shared category word alone does not pull every neighbour in', () => {
    const relevant = relevantProductCards(cards, 'Tell me about cooling', 'Cooling helps on hot days.');
    expect(relevant).toHaveLength(0);
  });

  it('negated product is excluded, named product leads', () => {
    const relevant = relevantProductCards(
      cards,
      'Not the cooling vest, tell me about the cooling mat',
      'The Cooling Mat is $75.00.',
    );
    expect(relevant[0]?.title).toBe('Cooling Mat');
    expect(relevant.map((c) => c.title)).not.toContain('Cooling Vest');
  });
});

describe('batch4 citation topic match', () => {
  const knowledge = [
    '[Membership] Join our membership program https://shop.example/membership',
    '[Shipping Policy] Shipping and delivery times https://shop.example/policies/shipping-policy',
    '[Cooling Mat] Product: Cooling Mat | Price: $75.00 | URL: https://shop.example/products/cooling-mat',
    '[Home] Welcome https://shop.example/',
    '[FAQ] Frequently asked questions https://shop.example/faq',
  ].join('\n');

  it('shipping cites the shipping page, not membership or a product', () => {
    const citations = extractCitations(knowledge, [], 'How much is shipping?');
    expect(citations.map((c) => c.url)).toEqual(['https://shop.example/policies/shipping-policy']);
  });

  it('unknown topic with no matching page cites nothing', () => {
    const citations = extractCitations(knowledge, [], 'Do you sell laptops?');
    expect(citations).toHaveLength(0);
  });

  it('policy question does not cite an unnamed product card', () => {
    const citations = extractCitations(knowledge, [
      { title: 'Cooling Mat', price: '$75.00', url: 'https://shop.example/products/cooling-mat' },
    ], 'How long does delivery take?');
    expect(citations.map((c) => c.url)).toEqual(['https://shop.example/policies/shipping-policy']);
  });

  it('price question cites the named product card', () => {
    const citations = extractCitations(knowledge, [
      { title: 'Cooling Mat', price: '$75.00', url: 'https://shop.example/products/cooling-mat' },
    ], 'How much is the cooling mat?');
    expect(citations[0]?.url).toBe('https://shop.example/products/cooling-mat');
  });
});
