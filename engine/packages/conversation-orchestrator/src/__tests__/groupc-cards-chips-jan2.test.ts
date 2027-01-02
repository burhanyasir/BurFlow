/**
 * GroupC jan2: (a) hunt 23:53 bandana row — shown card was a
 * photo-less duplicate while the same product's feed record (with
 * photo) sat outside the 3-card row; (b) Arabic chip row half
 * English — capability-starter / feature labels missing from the
 * exact-match chip map passed through untranslated.
 */
import { describe, expect, it } from 'vitest';
import {
  localizeChipLabel,
  relevantProductCards,
  type ProductCard,
} from '../advanced-sales';

describe('groupC relevant card photo fill', () => {
  it('fills photo from same-base form-compatible sibling in pool', () => {
    const cards: ProductCard[] = [
      { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', url: 'https://whop.example/bandana' },
      { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', imageUrl: 'https://cdn.example/bandana.jpg' },
      { title: 'Dog Cooling Vest', price: 'A$59.95', imageUrl: 'https://cdn.example/vest.jpg' },
    ];
    const out = relevantProductCards(cards, 'I want to buy the cooling bandana', 'The Cooling Bandana 2-Pack is A$24.95.');
    const bandana = out.find((c) => /bandana/i.test(c.title));
    expect(bandana?.imageUrl).toBe('https://cdn.example/bandana.jpg');
  });

  it('never borrows a different product or form photo', () => {
    const cards: ProductCard[] = [
      { title: 'Cooling Bandana', price: 'A$14.95' },
      { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', imageUrl: 'https://cdn.example/pack.jpg' },
      { title: 'Dog Cooling Vest', price: 'A$59.95', imageUrl: 'https://cdn.example/vest.jpg' },
    ];
    const out = relevantProductCards(cards, 'cooling bandana price?', 'The Cooling Bandana is A$14.95.');
    const single = out.find((c) => c.title === 'Cooling Bandana');
    expect(single?.imageUrl).toBeUndefined();
  });
});

describe('groupC Arabic chip labels', () => {
  const labels = [
    'Best sellers', 'Shade & skin help', 'Delivery & assembly',
    'Dimensions & materials', 'View the menu', 'Make a reservation',
    'Delivery options', 'View listings', 'Schedule a viewing',
    'Rentals & prices', 'Areas covered', 'View courses',
    'Book counselling', 'Fees & admission', 'Class timings',
    'Get a quote', 'Talk to the team', 'Take the quiz',
    'Cancel my order', 'Check another item',
  ];
  it('every starter/feature label localizes to Arabic + Urdu', () => {
    for (const label of labels) {
      expect(localizeChipLabel(label, 'arabic'), label)
        .toMatch(/[\u0600-\u06FF]/);
      expect(localizeChipLabel(label, 'urdu'), label)
        .toMatch(/[\u0600-\u06FF]/);
      expect(localizeChipLabel(label, 'arabic'), label).not.toBe(label);
    }
  });
});
