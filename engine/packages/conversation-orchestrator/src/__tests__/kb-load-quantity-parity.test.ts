import { describe, it, expect } from 'vitest';
import { detectSalesIntent, buildQuantityAnswer, extractProductCards } from '../advanced-sales';

describe('quantity total parity (EN vs Roman Urdu)', () => {
  it('total phrasing is a price intent, like kitne', () => {
    expect(detectSalesIntent('two vests total?')).toBe('price');
    expect(detectSalesIntent('do vest kitne ke?')).toBe('price');
  });
  it('differing thin-duplicate single does not block agreed pack total', () => {
    const dump = [
      '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
      'Price: 59.95 - 99.95',
      'Variant: XS / Single | Price: 59.95',
      'Variant: XS / 2-Pack | Price: 99.95',
      '[Pet Cooling Vest — Wet, Wring & Wear] Product: Pet Cooling Vest — Wet, Wring & Wear',
      'Price: 139.95 - 99.95',
      'Variant: XS / Single | Price: 139.95',
      'Variant: XS / 2-Pack | Price: 99.95',
    ].join('\n');
    const cards = extractProductCards(dump, 96);
    const a = buildQuantityAnswer('two vests total?', cards, 'en', [], { requirePack: true });
    expect(a).toContain('99.95');
  });
});
