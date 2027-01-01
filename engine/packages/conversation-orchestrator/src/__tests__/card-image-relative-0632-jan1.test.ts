import { describe, it, expect } from 'vitest';
import { extractProductCards } from '../advanced-sales';

/**
 * Card-image 06:32 slice 2027-01-01 (hunt-0553: WagBreeze cards
 * rendered the broken-image placeholder). Absolute and
 * protocol-relative Image lines already bind; a site-relative
 * Image path left in already-scanned KB was dropped entirely, so
 * the card fell back to the placeholder even though the record
 * carries the photo path and the product URL names its origin.
 */
describe('relative Image line heals at read time (widget0632)', () => {
  it('site-relative Image path resolves against the card product URL origin', () => {
    const kb = [
      'Product: Dog Cooling Vest',
      'Image: /cdn/shop/files/vest.jpg?v=123',
      'URL: https://shop.example/products/dog-cooling-vest',
      'Price: AUD 59.95',
    ].join('\n');
    expect(extractProductCards(kb, 4)[0]?.imageUrl)
      .toBe('https://shop.example/cdn/shop/files/vest.jpg?v=123');
  });

  it('relative Image path without a card URL stays relative for the host-page origin', () => {
    const kb = [
      'Product: Dog Cooling Vest',
      'Price: AUD 59.95',
      'Image: /cdn/shop/files/vest.jpg?v=123',
    ].join('\n');
    expect(extractProductCards(kb, 4)[0]?.imageUrl)
      .toBe('/cdn/shop/files/vest.jpg?v=123');
  });

  it('scheme-bearing or backslash Image values never bind as relative paths', () => {
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AAAA', '/\\evil.example/x.jpg']) {
      const kb = [
        'Product: Dog Cooling Vest',
        'Price: AUD 59.95',
        `Image: ${bad}`,
      ].join('\n');
      expect(extractProductCards(kb, 4)[0]?.imageUrl).toBeUndefined();
    }
  });
});
