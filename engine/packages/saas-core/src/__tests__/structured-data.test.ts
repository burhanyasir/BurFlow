import { describe, it, expect } from 'vitest';
import { extractJsonLdText, formatShopifyProducts } from '../services/structured-data';

describe('structured-data honesty', () => {
  it('headline price excludes unavailable variants', () => {
    const [r] = formatShopifyProducts({ products: [{ title: 'Vest', handle: 'vest', variants: [
      { title: 'S', price: '10.00', available: false },
      { title: 'L', price: '20.00', available: true },
    ] }] }, 'https://shop.example', 'AUD');
    expect(r.content).toContain('Price: AUD 20.00');
    expect(r.content).not.toContain('Price: AUD 10.00 -');
  });

  it('labels unknown currency instead of emitting a bare price', () => {
    const [r] = formatShopifyProducts({ products: [{ title: 'Vest', handle: 'vest', variants: [
      { title: 'S', price: '59.95', available: true },
    ] }] }, 'https://shop.example');
    expect(r.content).toContain('Price: 59.95 (currency unconfirmed)');
  });

  it('leads with out-of-stock before price when nothing is purchasable', () => {
    const [r] = formatShopifyProducts({ products: [{ title: 'Vest', handle: 'vest', variants: [
      { title: 'S', price: '59.95', available: false },
    ] }] }, 'https://shop.example', 'AUD');
    expect(r.content.indexOf('Availability: Out of stock')).toBeLessThan(r.content.indexOf('Price:'));
  });

  it('extracts JSON-LD product with @type as array, labelled offers, priceSpecification', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': ['Product', 'IndividualProduct'], name: 'Mat',
      offers: [
        { '@type': 'Offer', name: 'Small', priceSpecification: { price: '39.95', priceCurrency: 'AUD' }, availability: 'https://schema.org/OutOfStock' },
        { '@type': 'Offer', name: 'Large', price: '49.95', availability: 'https://schema.org/InStock' },
      ],
    })}</script>`;
    const text = extractJsonLdText(html);
    expect(text).toContain('Product: Mat');
    expect(text).toContain('Small Availability: OutOfStock');
    expect(text).toContain('Small Price: AUD 39.95');
    expect(text).toContain('Large Price: 49.95 (currency unconfirmed)');
  });
});
