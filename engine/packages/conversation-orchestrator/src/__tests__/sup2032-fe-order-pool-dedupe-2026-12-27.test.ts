import { describe, expect, it } from 'vitest';
import { buildProductOrderFlow } from '../advanced-sales';

/**
 * Supervisor 2032 PKT 2026-12-27 Team 4 FRONTEND/WIDGET-CARDS.
 * Hunt1953 next candidate: buildProductOrderFlow pool ab bhi
 * dedupeCards first-wins tha (key base|bundle). Price-less twin
 * pehle aa jaye to priced twin pool se hi gir jata tha — named
 * binding priced-only hai, is liye reply bina price / ask-product
 * par girta tha, card final settle par dedupe ho jata tha lekin
 * reply text nahi. Usi key se 2-pack/3-pack aur XL/M size variants
 * bhi ek slot mein collapse ho jate thay.
 */
const PET = { vertical: 'pet', ordering: true, pet: true, kind: 'pet-store' } as const;
const flow = (message: string, cards: unknown[], extra: any = {}) =>
  buildProductOrderFlow({
    message, cards: cards as never, knowledge: '',
    capability: { ...PET }, ...extra,
  });

const harnessPriceless = {
  title: 'Cooling Vest Harness',
  url: 'https://wagbreeze.store/products/cooling-vest-harness',
};
const harnessPriced = {
  title: 'Cooling Vest Harness', price: 'A$59.95',
  url: 'https://wagbreeze.store/products/cooling-vest-harness',
};

describe('sup2032 order-flow pool: priced twin price-less twin se shadow nahi hota', () => {
  it('exact-title price-less first: named order reply mein price aata hai', () => {
    const f = flow('I want to order the cooling vest harness',
      [harnessPriceless, harnessPriced])!;
    expect(f.reply).toContain('A$59.95');
    expect(f.cards).toHaveLength(1);
    expect(f.cards[0].price).toBe('A$59.95');
    expect(f.orderContext).toMatchObject({
      intent: 'order', price: 'A$59.95', nextStep: 'product-link',
    });
  });

  it('title-variant same-URL twin: catalogue listing ek priced card, duplicate nahi', () => {
    const f = flow('buy this', [
      harnessPriceless,
      { ...harnessPriced, title: 'Dog Cooling Vest Harness' },
      {
        title: 'Dog Cooling Vest', price: 'A$59.95',
        url: 'https://wagbreeze.store/products/dog-cooling-vest',
      },
    ])!;
    const harness = f.cards.filter((c) => /harness/i.test(c.title));
    expect(harness).toHaveLength(1);
    expect(harness[0].price).toBe('A$59.95');
    expect(f.reply.match(/harness/gi)).toHaveLength(1);
  });

  it('price-less only product: price invent nahi hota, order path phir bhi milta hai', () => {
    const f = flow('I want to order the cooling vest harness',
      [harnessPriceless])!;
    expect(f.reply).not.toMatch(/A\$\d/);
    expect(f.cards[0].url).toContain('cooling-vest-harness');
    expect(f.orderContext?.price).toBeUndefined();
  });
});

describe('sup2032 order-flow pool: form variants alag rehte hain (binding ambiguity eval)', () => {
  const matXL = {
    title: 'Cooling Mat (XL)', price: 'A$49.95',
    url: 'https://wagbreeze.store/products/cooling-mat-xl',
  };
  const matM = {
    title: 'Cooling Mat (M)', price: 'A$39.95',
    url: 'https://wagbreeze.store/products/cooling-mat-m',
  };

  it('XL aur M size variants separate: har size apni price bind karta hai', () => {
    const xl = flow('I want to order the XL cooling mat', [matXL, matM])!;
    expect(xl.reply).toContain('A$49.95');
    expect(xl.orderContext?.price).toBe('A$49.95');
    const m = flow('I want to order the M cooling mat', [matXL, matM])!;
    expect(m.reply).toContain('A$39.95');
    expect(m.reply).not.toContain('A$49.95');
    expect(m.orderContext?.price).toBe('A$39.95');
  });

  const vestUrl = 'https://wagbreeze.store/products/dog-cooling-vest';
  const vestForms = [
    { title: 'Dog Cooling Vest', price: 'A$59.95', url: vestUrl },
    { title: 'Dog Cooling Vest 2-Pack', price: 'A$99.95', url: vestUrl },
    { title: 'Dog Cooling Vest 3-Pack', price: 'A$139.95', url: vestUrl },
  ];

  it('single / 2-pack / 3-pack ek PDP par bhi kabhi merge nahi', () => {
    const f = flow('buy this', vestForms)!;
    expect(f.reply).toContain('A$59.95');
    expect(f.reply).toContain('A$99.95');
    expect(f.reply).toContain('A$139.95');
    expect(f.cards.map((c) => c.price))
      .toEqual(['A$59.95', 'A$99.95', 'A$139.95']);
  });

  it('named 3-pack order 3-pack price bind karta hai, 2-pack nahi', () => {
    const f = flow('I want to order the dog cooling vest 3-pack', vestForms)!;
    expect(f.reply).toContain('A$139.95');
    expect(f.orderContext?.price).toBe('A$139.95');
  });

  it('named 2-pack order 2-pack price bind karta hai', () => {
    const f = flow('I want to order the dog cooling vest 2-pack', vestForms)!;
    expect(f.reply).toContain('A$99.95');
    expect(f.orderContext?.price).toBe('A$99.95');
  });

  it('vest vs harness vs bundle alag products, har ek apni price', () => {
    const cards = [
      { title: 'Dog Cooling Vest', price: 'A$59.95', url: vestUrl },
      {
        title: 'Dog Cooling Vest Harness', price: 'A$79.95',
        url: 'https://wagbreeze.store/products/cooling-vest-harness',
      },
      {
        title: 'Dog Cooling Vest + Cooling Bandana Bundle', price: 'A$74.90',
        url: 'https://wagbreeze.store/products/vest-bandana-bundle',
      },
    ];
    expect(flow('I want to order the dog cooling vest', cards)!
      .orderContext?.price).toBe('A$59.95');
    expect(flow('I want to order the dog cooling vest harness', cards)!
      .orderContext?.price).toBe('A$79.95');
    expect(flow('I want to order the dog cooling vest bundle', cards)!
      .orderContext?.price).toBe('A$74.90');
    // Negated form: bundle mana kiya ho to standalone hi bind ho.
    expect(flow('I want to order the dog cooling vest, not the bundle', cards)!
      .orderContext?.price).toBe('A$59.95');
    // Form naam se na manga ho to single hi headline rahe.
    expect(flow('I want to order the dog cooling vest', vestForms)!
      .orderContext?.price).toBe('A$59.95');
  });
});
