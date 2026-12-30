import { describe, expect, it } from 'vitest';
import {
  buildMultiItemTotalReply, buildProductOrderFlow, extractProductCards,
} from '../advanced-sales';

/**
 * Root Cause Team 15 — live PR #255 still failed both:
 *  - "buy cooling vest" -> Cooling Vest + Cooling Bandana
 *    Bundle A$74.90 (not the vest A$59.95)
 *  - "2 vest aur 1 hammock ka total" -> Cat Window Hammock
 *    only, "vest yahan listed nahi hai"
 * although f711e973 + c54855cd shipped. Their fixtures used
 * a small clean catalogue. Live pool is crowded: many
 * "cooling" siblings and duplicate vest records at
 * differing prices (plain / sale / shop-the / pet titles).
 * Class: binding eligibility/score depends on pool size
 * and title length, so the long-titled standalone product
 * is filtered/vetoed while the short-titled bundle binds.
 */
const rec = (title: string, price: string, url = '') =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}${url ? `\nURL: ${url}` : ''}\nVariant: Default | Price: AUD ${price}`;
const KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95',
  rec('Sale Dog Cooling Vest', '84.95'),
  rec('Shop the Cooling Vest', '59.95'),
  rec('Pet Cooling Vest — Wet, Wring & Wear', '79.95'),
  rec('Cooling Vest + Cooling Bandana Bundle', '74.90',
    'https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle'),
  rec('Dog Cooling Vest Harness', '59.95'),
  rec('Cooling Bandana 2-Pack', '24.95'),
  rec('Cooling Bandana', '14.95'),
  rec('XL Pet Cooling Mat', '64.95'),
  rec('Cooling Mat', '44.95'),
  rec('Dog Cooling Collar', '19.95'),
  rec('Cooling Towel', '12.95'),
  rec('Dog Car Hammock & Waterproof Seat Cover', '79.95'),
  rec('Cat Window Hammock', '44.95'),
  rec('Cat Water Fountain', '94.95'),
  '[Shipping] Free shipping Australia-wide.',
].join('\n\n');
const PET = { vertical: 'pet', ordering: true, pet: true, kind: 'pet-store' } as const;

describe('rootcause15 crowded pool', () => {
  it('buy cooling vest binds standalone vest, never bundle', () => {
    const f = buildProductOrderFlow({
      message: 'buy cooling vest', cards: extractProductCards(KB, 96),
      knowledge: KB, capability: { ...PET },
    })!;
    console.log('BUY', f?.reply);
    expect(f).not.toBeNull();
    expect(f.reply).toContain('59.95');
    expect(f.reply).not.toContain('74.90');
    expect(f.cards[0].title).not.toMatch(/Bundle/);
  });
  it('mixed basket: vest listed, both hammock totals', () => {
    const out = buildMultiItemTotalReply(
      '2 vest aur 1 hammock ka total kitna hoga?',
      extractProductCards(KB, 96), 'roman-urdu', KB);
    console.log('MIXED', out);
    expect(out).toBeTruthy();
    expect(out).not.toMatch(/vest yahan listed nahi/i);
    expect(out).toMatch(/144\.90/);
    expect(out).toMatch(/179\.90/);
  });
  it('unseen: buy cooling mat binds mat not bundle/sibling', () => {
    const f = buildProductOrderFlow({
      message: 'buy cooling mat', cards: extractProductCards(KB, 96),
      knowledge: KB, capability: { ...PET },
    })!;
    console.log('MAT', f?.reply);
    expect(f.reply).toMatch(/44\.95|64\.95/);
    expect(f.cards[0].title).toMatch(/Mat/);
  });
});
