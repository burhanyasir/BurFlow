import { describe, expect, it } from 'vitest';
import { dedupeDisplayCards, relevantProductCards } from '../advanced-sales';

/**
 * Hunt 1953 (2026-12-27, Team B widget/cards): live VM visual on
 * WagBreeze, typed "3 vest ka total kitna hoga?" rendered the
 * Cooling Vest Harness card TWICE — one price-less record and one
 * A$59.95 record. Class: duplicate records of the same product
 * (price-less twin + priced twin) are not deduped on the card
 * payload path; the price-less twin shadows/duplicates the priced
 * one. Distinct products (vest vs harness vs bundle) and distinct
 * variants must never merge.
 */
describe('hunt1953 duplicate product cards dedupe, priced record wins', () => {
  it('same product URL under title variants: one card, priced wins', () => {
    const cards = [
      {
        title: 'Cooling Vest Harness',
        url: 'https://wagbreeze.store/products/cooling-vest-harness',
        imageUrl: 'https://wagbreeze.store/img/harness.jpg',
      },
      {
        title: 'Dog Cooling Vest Harness',
        price: 'A$59.95',
        url: 'https://wagbreeze.store/products/cooling-vest-harness?utm_source=chat',
      },
      {
        title: 'Dog Cooling Vest',
        price: 'A$59.95',
        url: 'https://wagbreeze.store/products/dog-cooling-vest',
      },
    ];
    const out = relevantProductCards(
      cards as never,
      '3 vest ka total kitna hoga?',
      'Dog Cooling Vest Harness A$59.95 hai aur Dog Cooling Vest bhi A$59.95 hai.',
    );
    const harness = out.filter((c) => /harness/i.test(c.title));
    expect(harness).toHaveLength(1);
    expect(harness[0].price).toBe('A$59.95');
    // The standalone vest is a different product: never merged away.
    expect(out.some((c) => c.title === 'Dog Cooling Vest')).toBe(true);
  });

  it('descriptor-suffix twin (price-less) does not duplicate the priced card', () => {
    const cards = [
      {
        title: 'Cooling Vest Harness — Reflective Safety Strap',
        url: 'https://wagbreeze.store/collections/all',
      },
      {
        title: 'Cooling Vest Harness',
        price: 'A$59.95',
        url: 'https://wagbreeze.store/products/cooling-vest-harness',
      },
      {
        title: 'Cooling Mat',
        price: 'A$39.95',
        url: 'https://wagbreeze.store/products/cooling-mat',
      },
    ];
    const out = relevantProductCards(
      cards as never,
      'cooling vest harness price?',
      'The Cooling Vest Harness is A$59.95.',
    );
    const harness = out.filter((c) => /harness/i.test(c.title));
    expect(harness).toHaveLength(1);
    expect(harness[0].price).toBe('A$59.95');
  });

  it('exact-title price-less first record must not shadow the priced twin', () => {
    const cards = [
      {
        title: 'Cooling Vest Harness',
        url: 'https://wagbreeze.store/products/cooling-vest-harness',
      },
      {
        title: 'cooling vest harness',
        price: 'A$59.95',
        url: 'https://wagbreeze.store/products/cooling-vest-harness',
      },
    ];
    const out = relevantProductCards(
      cards as never,
      'cooling vest harness price?',
      'The Cooling Vest Harness is A$59.95.',
    );
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe('A$59.95');
  });
});

describe('hunt1953 dedupeDisplayCards guards: distinct never merges', () => {
  const vest = {
    title: 'Dog Cooling Vest', price: 'A$59.95',
    url: 'https://wagbreeze.store/products/dog-cooling-vest',
  };
  const harness = {
    title: 'Dog Cooling Vest Harness', price: 'A$79.95',
    url: 'https://wagbreeze.store/products/cooling-vest-harness',
  };
  const bundle = {
    title: 'Dog Cooling Vest + Cooling Bandana Bundle', price: 'A$74.90',
    url: 'https://wagbreeze.store/products/vest-bandana-bundle',
  };

  it('vest vs harness vs bundle stay three cards', () => {
    expect(dedupeDisplayCards([vest, harness, bundle] as never)
      .map((c) => c.title)).toEqual([vest.title, harness.title, bundle.title]);
  });

  it('single vs 2-pack vs 3-pack stay separate, even on one PDP URL', () => {
    const url = 'https://wagbreeze.store/products/dog-cooling-vest';
    const out = dedupeDisplayCards([
      { title: 'Dog Cooling Vest', price: 'A$59.95', url },
      { title: 'Dog Cooling Vest 2-Pack', price: 'A$99.95', url },
      { title: 'Dog Cooling Vest 3-Pack', price: 'A$139.95', url },
    ] as never);
    expect(out.map((c) => c.price)).toEqual(['A$59.95', 'A$99.95', 'A$139.95']);
  });

  it('explicit size variants stay separate cards', () => {
    const url = 'https://wagbreeze.store/products/dog-cooling-vest';
    const out = dedupeDisplayCards([
      { title: 'Dog Cooling Vest - XL', price: 'A$64.95', url },
      { title: 'Dog Cooling Vest - M', price: 'A$59.95', url },
    ] as never);
    expect(out).toHaveLength(2);
  });

  it('distinct products sharing a collection URL never collapse', () => {
    const url = 'https://wagbreeze.store/collections/all';
    const out = dedupeDisplayCards([
      { title: 'Cooling Mat', price: 'A$39.95', url },
      { title: 'Snuffle Mat', price: 'A$29.95', url },
    ] as never);
    expect(out).toHaveLength(2);
  });

  it('priced wins in either order, loser fills image, inputs unmutated', () => {
    const priceLess = {
      title: 'Cooling Vest Harness',
      url: 'https://wagbreeze.store/products/cooling-vest-harness',
      imageUrl: 'https://wagbreeze.store/img/harness.jpg',
    };
    const priced = {
      title: 'Dog Cooling Vest Harness', price: 'A$59.95',
      url: 'https://wagbreeze.store/products/cooling-vest-harness/',
    };
    for (const input of [[priceLess, priced], [priced, priceLess]]) {
      const out = dedupeDisplayCards(input as never);
      expect(out).toHaveLength(1);
      expect(out[0].price).toBe('A$59.95');
      expect(out[0].imageUrl).toBe('https://wagbreeze.store/img/harness.jpg');
    }
    expect(priceLess).not.toHaveProperty('price');
    expect(priced).not.toHaveProperty('imageUrl');
  });
});
