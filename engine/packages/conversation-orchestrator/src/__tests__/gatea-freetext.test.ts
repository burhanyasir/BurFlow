import { describe, it, expect } from 'vitest';
import { GREETING_PATTERNS, FILLER_PATTERNS } from '../patterns';
import { buildProductOrderFlow, extractProductCards } from '../advanced-sales';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';

// Gate A (2026-12-18): free-text must have chip parity. Live failures:
// WagBreeze "Well" dumped catalogue chunks ("pairs well" word match),
// "Yo"/"Best sellers?" showed 'temporarily unavailable' on the widget
// while chips worked, homepage "Best sellers?" answered a free-tool
// chunk ("AI Prompt Generator.").

describe('greeting variants', () => {
  it.each(['Hi', 'hi!', 'hiii', 'hello', 'helloo', 'hey', 'heyyy', 'yo', 'yooo',
    'sup', 'hiya', 'hallo', 'hola', 'wassup', "what's up", 'salaam',
    'assalamualaikum', 'assalamu alaikum', 'aoa', 'good morning'])(
    '%s is a greeting', (m) => {
      expect(GREETING_PATTERNS.test(m)).toBe(true);
    });
  it('does not swallow real questions', () => {
    expect(GREETING_PATTERNS.test('vest price?')).toBe(false);
    expect(GREETING_PATTERNS.test('best sellers?')).toBe(false);
  });
});

describe('whole-message fillers', () => {
  it.each(['Well', 'well.', 'hmm', 'um', 'ok', 'okay', 'yeah', 'right', 'so'])(
    '%s is filler', (m) => {
      expect(FILLER_PATTERNS.test(m)).toBe(true);
    });
  it('filler + question is not filler', () => {
    expect(FILLER_PATTERNS.test('well, what is the price?')).toBe(false);
    expect(FILLER_PATTERNS.test('ok show me the vest')).toBe(false);
  });
});

const STORE_KNOWLEDGE = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: 59.95',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  'Add-on · pairs well Portable Dog Water Bottle + Collapsible Bowl Bundle',
  'Price: 29.95',
  'URL: https://wagbreeze-au.myshopify.com/products/water-bottle',
  'Free shipping Australia-wide.',
].join('\n');

describe('no product dump on filler', () => {
  it('extractive answer is null for "Well" despite "pairs well" chunks', () => {
    expect(buildGroundedExtractiveAnswer('Well', STORE_KNOWLEDGE)).toBeNull();
    expect(buildGroundedExtractiveAnswer('hmm', STORE_KNOWLEDGE)).toBeNull();
    expect(buildGroundedExtractiveAnswer('ok', STORE_KNOWLEDGE)).toBeNull();
  });
});

describe('best sellers grounded', () => {
  const cards = extractProductCards(STORE_KNOWLEDGE);
  it('store: catalogue options with ranking honesty, no invented best-seller claim', () => {
    const flow = buildProductOrderFlow({
      message: 'Best sellers?', cards, knowledge: STORE_KNOWLEDGE,
      capability: { ordering: true, vertical: 'pet', pet: true } as any,
    });
    expect(flow).not.toBeNull();
    expect(flow!.reply).toMatch(/don't have a best-seller ranking listed/i);
    expect(flow!.reply).toMatch(/Dog Cooling Vest/);
    expect(flow!.cards.length).toBeGreaterThan(0);
  });
  it('non-store (SaaS homepage): specific decline, no cards, no chunk dump', () => {
    const flow = buildProductOrderFlow({
      message: 'Best sellers?', cards: [], knowledge: 'AI Prompt Generator. Free tool.',
      capability: { ordering: false, vertical: 'saas' } as any,
    });
    expect(flow).not.toBeNull();
    expect(flow!.reply).toMatch(/no product catalogue or best-seller list listed/i);
    expect(flow!.reply).not.toMatch(/AI Prompt Generator/);
    expect(flow!.cards).toEqual([]);
    // No shopping state leaks onto a non-store conversation.
    expect(flow!.orderContext).toBeNull();
  });
  it('non-store restaurant: redirect speaks menu/dish, never plans/pricing', () => {
    const flow = buildProductOrderFlow({
      message: 'Best sellers?', cards: [], knowledge: 'Our menu: biryani $22.',
      capability: { ordering: false, vertical: 'restaurant' } as any,
    });
    expect(flow).not.toBeNull();
    expect(flow!.reply).toMatch(/menu|dish/i);
    expect(flow!.reply).not.toMatch(/plans, pricing/i);
    expect(flow!.cards).toEqual([]);
    expect(flow!.orderContext).toBeNull();
  });
  it('non-store non-catalogue ask still returns null', () => {
    const flow = buildProductOrderFlow({
      message: 'What is the pricing?', cards: [], knowledge: '',
      capability: { ordering: false, vertical: 'saas' } as any,
    });
    expect(flow).toBeNull();
  });
});
