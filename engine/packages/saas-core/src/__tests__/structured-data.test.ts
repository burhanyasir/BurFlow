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

describe('card image lines twin (fasttrack rescan prep)', () => {
  it('protocol-relative + og:image fallback match knowledge-pipeline', () => {
    const [r] = formatShopifyProducts({ products: [{ title: 'Vest', handle: 'vest',
      variants: [{ title: 'M', price: '59.95', available: true }],
      images: [{ src: '//cdn.shopify.com/vest.webp' }] }] }, 'https://shop.example', 'AUD');
    expect(r.content).toContain('Image: https://cdn.shopify.com/vest.webp');
    const html = `<meta property="og:image" content="//cdn.example.com/vest.jpg">`
      + `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Product', name: 'Vest',
        offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
      })}</script>`;
    expect(extractJsonLdText(html)).toContain('Image: https://cdn.example.com/vest.jpg');
  });
});

describe('relative / twitter card images twin (fix0153)', () => {
  const productBlock = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'Vest',
    offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
  })}</script>`;

  it('relative og:image resolves against canonical; twitter:image fills in', () => {
    const rel = `<link rel="canonical" href="https://shop.example/products/vest">`
      + `<meta property="og:image" content="/img/vest.jpg">` + productBlock;
    expect(extractJsonLdText(rel)).toContain('Image: https://shop.example/img/vest.jpg');
    const tw = `<meta name="twitter:image" content="https://cdn.example.com/vest-tw.jpg">`
      + productBlock;
    expect(extractJsonLdText(tw)).toContain('Image: https://cdn.example.com/vest-tw.jpg');
  });

  it('Shopify featured_image as a bare string is kept', () => {
    const [r] = formatShopifyProducts({ products: [{ title: 'Vest', handle: 'vest',
      variants: [{ title: 'M', price: '59.95', available: true }],
      featured_image: '//cdn.shopify.com/vest.webp' }] }, 'https://shop.example', 'AUD');
    expect(r.content).toContain('Image: https://cdn.shopify.com/vest.webp');
  });
});
