import { describe, it, expect } from 'vitest';
import {
  detectVisitorLanguage, extractProductCards, relevantProductCards,
  extractCitations, dynamicChips, buildComparisonAnswer, buildSizeAnswer,
  buildObjectionAnswer, qualificationPrompt,
} from '../advanced-sales';

const KNOWLEDGE = [
  'Product: Dog Cooling Vest',
  'Price: 59.95',
  'Variant: S, M, L, XL',
  'Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  'Image: https://cdn.example.com/vest.jpg',
  'Product: Dog Cooling Vest 2-Pack',
  'Price: 99.95',
  'URL: https://wagbreeze-au.myshopify.com/products/vest-2-pack',
  'Free shipping Australia-wide, no shipping charge at checkout.',
  'Wrong size? Exchange within 30 days of delivery.',
  'Size M fits weight 10-20 kg chest 45-60 cm',
].join('\n');

describe('detectVisitorLanguage', () => {
  it('detects Roman Urdu', () => {
    expect(detectVisitorLanguage('vest ki price kitni hai, mujhe chahiye')).toBe('roman-urdu');
    expect(detectVisitorLanguage('size konsa theek rahega mere dog ke liye')).toBe('roman-urdu');
  });
  it('detects Urdu script and Arabic', () => {
    expect(detectVisitorLanguage('قیمت کیا ہے؟ مجھے چاہیے')).toBe('urdu');
    expect(detectVisitorLanguage('كم سعر هذا المنتج؟')).toBe('arabic');
  });
  it('keeps English English', () => {
    expect(detectVisitorLanguage('How much is the dog cooling vest?')).toBe('en');
    expect(detectVisitorLanguage('What size should I choose?')).toBe('en');
  });
});

describe('product cards + citations', () => {
  it('parses cards only from chunk facts', () => {
    const cards = extractProductCards(KNOWLEDGE);
    expect(cards).toHaveLength(2);
    expect(cards[0].title).toBe('Dog Cooling Vest');
    expect(cards[0].price).toContain('59.95');
    expect(cards[0].imageUrl).toContain('vest.jpg');
    expect(cards[0].url).toContain('/products/dog-cooling-vest');
    expect(cards[1].price).toContain('99.95');
  });
  it('relevant cards + citations follow the turn', () => {
    const cards = extractProductCards(KNOWLEDGE);
    const rel = relevantProductCards(cards, 'cooling vest price', 'The Dog Cooling Vest is A$59.95.');
    expect(rel[0].title).toBe('Dog Cooling Vest');
    const cites = extractCitations(KNOWLEDGE, rel);
    expect(cites[0].url).toContain('dog-cooling-vest');
  });
});

describe('dynamic chips never loop', () => {
  it('chips advance after a price answer and skip covered topics', () => {
    const first = dynamicChips({ message: 'How much is the vest?', history: [] });
    const labels1 = first.map((c) => c.label);
    expect(labels1).not.toContain('Check a price');
    const second = dynamicChips({
      message: 'Which size should I choose?',
      history: ['How much is the vest?', 'Do you ship to Australia?'],
    });
    const labels2 = second.map((c) => c.label);
    expect(labels2).not.toEqual(labels1);
    expect(labels2.join(' ')).not.toMatch(/Shipping cost/);
  });
  it('chips speak Roman Urdu when the visitor does', () => {
    const chips = dynamicChips({ message: 'vest ki price kitni hai', history: [] });
    expect(chips.some((c) => /kaise|kitni|konsa|bachat/i.test(c.label))).toBe(true);
  });
});

describe('grounded advanced answers', () => {
  it('comparison uses card prices only', () => {
    const cards = extractProductCards(KNOWLEDGE);
    const answer = buildComparisonAnswer(cards, 'en');
    expect(answer).toContain('59.95');
    expect(answer).toContain('99.95');
    expect(buildComparisonAnswer(cards.slice(0, 1), 'en')).toBeNull();
  });
  it('size flow quotes chart row for stated weight, else asks', () => {
    expect(buildSizeAnswer('my dog is 15 kg, what size?', KNOWLEDGE, 'en')).toContain('Size M');
    expect(buildSizeAnswer('what size should I choose?', KNOWLEDGE, 'en')).toMatch(/weight.*chest/i);
    expect(buildSizeAnswer('size konsa theek rahega?', KNOWLEDGE, 'roman-urdu')).toMatch(/weight|chest/i);
  });
  it('objection answer computes bundle saving from facts', () => {
    const cards = extractProductCards(KNOWLEDGE);
    const answer = buildObjectionAnswer('that is too expensive', KNOWLEDGE, cards, 'en');
    expect(answer).toContain('19.95');
    expect(answer).toMatch(/free/i);
    expect(buildObjectionAnswer('too expensive', 'nothing here', [], 'en')).toMatch(/discount|offer/i);
  });
  it('qualification asks once on buying intent', () => {
    expect(qualificationPrompt('I want to order this', [], 'en')).toMatch(/weigh/i);
    expect(qualificationPrompt('I want to order this', ['what size for 10kg dog'], 'en')).toBeNull();
    expect(qualificationPrompt('how much is it?', [], 'en')).toBeNull();
  });
});

describe('live retest PR25 regressions', () => {
  it('parses inline pipe records and prose PDP chunks into cards', () => {
    const inline = '[Dog Cooling Vest] Product: Dog Cooling Vest | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest | Image: https://cdn.example.com/vest.jpg';
    const cards = extractProductCards(inline);
    expect(cards).toHaveLength(1);
    expect(cards[0].price).toContain('59.95');
    expect(cards[0].imageUrl).toContain('vest.jpg');
    const prose = '[Dog Cooling Vest] Wet wring and wear cooling vest A$59.95 https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';
    const proseCards = extractProductCards(prose);
    expect(proseCards[0]?.price).toContain('59.95');
    expect(proseCards[0]?.url).toContain('/products/dog-cooling-vest');
  });
  it('objection never returns null (no provider garble)', () => {
    expect(buildObjectionAnswer('too expensive', 'nothing', [], 'en')).toMatch(/discount|offer/i);
    expect(buildObjectionAnswer('bohat mehnga hai', 'nothing', [], 'roman-urdu')).toMatch(/discount|offer/i);
  });
  it('size qualifying triggers on plain size question', () => {
    expect(buildSizeAnswer('What size for my dog?', '', 'en')).toMatch(/weight.*chest/i);
  });
  it('chips after price are dynamic next steps, not starter loop', () => {
    const chips = dynamicChips({ message: 'How much is the dog cooling vest?', history: [], cards: extractProductCards(KNOWLEDGE) });
    const labels = chips.map((c) => c.label);
    expect(labels).not.toContain('Check a price');
    expect(labels.join(' ')).toMatch(/size|2-pack|Shipping/i);
  });
});
