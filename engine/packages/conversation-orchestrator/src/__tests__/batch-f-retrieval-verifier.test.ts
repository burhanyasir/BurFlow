import { describe, it, expect } from 'vitest';
import {
  buildGroundedExtractiveAnswer,
  replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import {
  buildObjectionAnswer,
  extractProductCards,
  relevantProductCards,
  stemWord,
} from '../advanced-sales';

// Batch F audit examples: first-amount quoter (was/saving/threshold),
// variant/range/currency binding, verifier substring grounding
// (fraud 500), bare decimals, first-discount-code-only, substring
// named terms, stemmer shipping/pricing/sizes.

describe('batch F — price quoter is role-aware', () => {
  it('was-price first does not headline', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] The Cooling Vest was A$89.95, now A$59.95 for summer.');
    expect(a).toContain('A$59.95');
    expect(a).not.toContain('89.95');
  });

  it('saving first does not headline', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] Cooling Vest — save A$30.00 today, now A$59.95.');
    expect(a).toContain('A$59.95');
    expect(a).not.toContain('30.00');
  });

  it('free-shipping threshold first does not headline', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] Free shipping on orders over A$100.00. The Cooling Vest is A$59.95.');
    expect(a).toContain('A$59.95');
    expect(a).not.toContain('100.00');
  });

  it('a was-only unit quotes nothing', () => {
    expect(buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] The Cooling Vest was A$89.95 last season.')).toBeNull();
  });

  it('compare-at labelled amount does not headline', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      'Product: Cooling Vest | Compare-at price: 89.95 | Price: AUD 59.95');
    expect(a).toContain('A$59.95');
    expect(a).not.toContain('89.95');
  });
});

describe('batch F — variant/range/currency binding', () => {
  it('variant named after its price binds that price', () => {
    const kb = '[Cooling Vest] Cooling Vest pricing: A$49.95 for Small, A$69.95 for Large.';
    expect(buildGroundedExtractiveAnswer('How much is the large cooling vest?', kb))
      .toContain('A$69.95');
    expect(buildGroundedExtractiveAnswer('How much is the small cooling vest?', kb))
      .toContain('A$49.95');
  });

  it('variant line binds the following price line', () => {
    const kb = [
      'Product: Cooling Vest',
      'Variant: Small',
      'Price: 49.95',
      'Variant: Large',
      'Price: 69.95',
    ].join('\n');
    expect(buildGroundedExtractiveAnswer('How much is the large cooling vest?', kb))
      .toContain('69.95');
    expect(buildGroundedExtractiveAnswer('How much is the small cooling vest?', kb))
      .toContain('49.95');
  });

  it('another variant\u2019s price never answers the asked variant', () => {
    const kb = '[Cooling Vest] Cooling Vest pricing: A$49.95 for Small only.';
    const a = buildGroundedExtractiveAnswer('How much is the large cooling vest?', kb);
    expect(a ?? '').not.toContain('49.95');
  });

  it('a range is quoted as a range, not flattened', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] The Cooling Vest is A$49.95–A$69.95 depending on size.');
    expect(a).toContain('A$49.95–A$69.95');
  });

  it('a from-price is quoted as from', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?',
      '[Cooling Vest] The Cooling Vest starts from A$49.95 depending on size.');
    expect(a).toContain('from A$49.95');
  });

  it('currency binds to the amount, not the first symbol in the corpus', () => {
    const kb = 'Gift cards from US$25.00 are available.\n'
      + '[Cooling Vest] Product: Cooling Vest | Price: EUR 59.95';
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest?', kb);
    expect(a).toContain('€59.95');
    expect(a).not.toContain('US$59.95');
  });

  it('cards carry variant prices as a range in their own currency', () => {
    const cards = extractProductCards([
      'Gift cards US$25.00.',
      'Product: Cooling Vest',
      'Variant: Small | Price: EUR 49.95',
      'Product: Cooling Vest',
      'Variant: Large | Price: EUR 69.95',
    ].join('\n'), 8);
    const vest = cards.find((c) => c.title === 'Cooling Vest');
    expect(vest?.price).toBe('€49.95–€69.95');
    expect(vest?.variantPrices).toEqual([
      { variant: 'Small', price: '€49.95' },
      { variant: 'Large', price: '€69.95' },
    ]);
  });

  it('prose card price skips the was amount', () => {
    const cards = extractProductCards(
      '[Cooling Vest] The Cooling Vest was A$89.95, now A$59.95. https://shop.example/products/vest', 8);
    expect(cards[0]?.price).toBe('A$59.95');
  });
});

describe('batch F — verifier boundaries, bare decimals, all codes', () => {
  const kb = [
    'Product: Cooling Vest | Price: AUD 59.95 | Compare-at price: AUD 89.95',
    'Free shipping on orders over A$100.00.',
    'Fraud checks: orders flagged at 500.00 are reviewed. Vest weight is 0.59 kg.',
    'Discount code REAL10 is listed. Promo code SAVE20 is also listed.',
    'Contact @wagbreeze.australia on Instagram.',
  ].join('\n');
  const decline = (reply: string, knowledge = kb) =>
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  const keep = (reply: string, knowledge = kb) =>
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(reply);

  it('bare decimal with no price context grounds nothing (fraud 500)', () => {
    decline('The vest is A$500.00.');
    decline('The vest is A$0.59.');
  });

  it('labelled bare amount still grounds', () => {
    keep('The vest is A$59.95.', 'Product: Cooling Vest\nPrice: 59.95\nFree shipping Australia-wide.');
  });

  it('currency mismatch declines; bare $ is generic dollar shorthand', () => {
    decline('The vest is US$59.95.');
    decline('The vest is €59.95.');
    keep('The vest is $59.95.');
    keep('The vest is A$59.95.');
  });

  it('role mismatch declines: was/saving/threshold are not the price', () => {
    decline('The vest is A$89.95.');
    decline('The vest is A$100.00.');
    keep('The vest is A$59.95, down from A$89.95.');
    keep('Shipping is free on orders over A$100.00.');
  });

  it('every discount code is checked, not just the first', () => {
    decline('Use code REAL10 or code FAKE90 at checkout.');
    decline('Use code REAL10 or FAKE90 at checkout.');
    decline('The discount codes listed are FAKE90 and SAVE20.');
    keep('Use code REAL10 or code SAVE20 at checkout.');
    keep('The discount codes listed are REAL10 and SAVE20.');
  });

  it('objection answer lists all listed codes and passes the verifier', () => {
    const a = buildObjectionAnswer('any discount code?', kb, extractProductCards(kb, 8))!;
    expect(a).toContain('REAL10');
    expect(a).toContain('SAVE20');
    expect(replaceUngroundedPlatformSpeech(a, kb)).not.toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('handle/email/phone/ABN substring grounding declines', () => {
    decline('Message @wagbreeze.au for help.');
    decline('Call 0412345678 for help.', 'Order reference 90412345678 confirmed.');
    decline('Our ABN is 12 345 678 901.', 'ABN 112 345 678 9011 listed.');
    keep('Message @wagbreeze.australia for help.');
  });
});

describe('batch F — substring named terms and stemmer', () => {
  it('vest does not match investment, mat does not match material', () => {
    expect(buildGroundedExtractiveAnswer('How much is the vest?',
      '[Invest] Investment planning session is A$199.00 for founders.')).toBeNull();
    expect(buildGroundedExtractiveAnswer('How much is the cooling mat?',
      '[Materials] Our material guide explains formats. The guide is A$19.95.')).toBeNull();
  });

  it('relevant cards do not substring-match title terms', () => {
    const cards = extractProductCards(
      'Product: Cooling Mat\nPrice: AUD 39.95\nProduct: Dog Vest\nPrice: AUD 59.95', 8);
    const relevant = relevantProductCards(cards, 'material guide', 'investment formats');
    expect(relevant).toEqual([]);
  });

  it('stemmer meets shipping/ship, pricing/price, sizes/size', () => {
    expect(stemWord('shipping')).toBe(stemWord('ship'));
    expect(stemWord('ships')).toBe(stemWord('shipping'));
    expect(stemWord('pricing')).toBe(stemWord('price'));
    expect(stemWord('prices')).toBe(stemWord('pricing'));
    expect(stemWord('sizes')).toBe(stemWord('size'));
    expect(stemWord('sizing')).toBe(stemWord('sizes'));
    expect(stemWord('charges')).toBe(stemWord('charging'));
    expect(stemWord('cooling')).toBe(stemWord('cool'));
    expect(stemWord('vests')).toBe('vest');
  });

  it('"pricing" is a price question', () => {
    const a = buildGroundedExtractiveAnswer('Pricing for the cooling vest?',
      '[Cooling Vest] Product: Cooling Vest | Price: AUD 59.95');
    expect(a).toContain('A$59.95');
  });
});
