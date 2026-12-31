import { describe, it, expect } from 'vitest';
import { extractJsonLdText, formatShopifyProducts } from '../parsers/parsers';

// Real WagBreeze store images (products.json, verified 2026-12-30).
const VEST_IMG = 'https://cdn.shopify.com/s/files/1/0852/8674/8322/files/H1a74675cd9ff4bdbb1604b4a797c8e335.webp?v=1796473088';
const BANDANA_IMG = 'https://cdn.shopify.com/s/files/1/0852/8674/8322/files/photo-1508814437933-f0c7d18a9217.jpg?v=1797059601';

describe('card images reach the KB record', () => {
  it('Shopify formatter keeps the Image line (vest + bandana)', () => {
    const records = formatShopifyProducts({ products: [
      { title: 'Dog Cooling Vest — Wet, Wring & Wear', handle: 'dog-cooling-vest',
        variants: [{ title: 'M / Single', price: '59.95', available: true }],
        images: [{ src: VEST_IMG }] },
      { title: 'Cooling Bandana 2-Pack', handle: 'cooling-bandana-2-pack',
        variants: [{ title: 'Default Title', price: '24.95', available: true }],
        images: [{ src: BANDANA_IMG }] },
    ] }, 'https://wagbreeze.store', 'AUD');
    expect(records[0].content).toContain(`Image: ${VEST_IMG}`);
    expect(records[1].content).toContain(`Image: ${BANDANA_IMG}`);
  });

  it('JSON-LD product image (string, array, ImageObject) is kept', () => {
    for (const image of [VEST_IMG, [VEST_IMG], { '@type': 'ImageObject', url: VEST_IMG }]) {
      const html = `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Product', name: 'Dog Cooling Vest', image,
        offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
      })}</script>`;
      expect(extractJsonLdText(html)).toContain(`Image: ${VEST_IMG}`);
    }
  });
});

describe('card image lines survive rescan shapes (fasttrack)', () => {
  it('protocol-relative Shopify/JSON-LD images normalize to https', () => {
    const records = formatShopifyProducts({ products: [
      { title: 'Dog Cooling Vest', handle: 'dog-cooling-vest',
        variants: [{ title: 'M', price: '59.95', available: true }],
        images: [{ src: '//cdn.shopify.com/s/files/vest.webp?v=1' }] },
    ] }, 'https://wagbreeze.store', 'AUD');
    expect(records[0].content).toContain('Image: https://cdn.shopify.com/s/files/vest.webp?v=1');
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Product', name: 'Dog Cooling Vest', image: '//cdn.example.com/vest.jpg',
      offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
    })}</script>`;
    expect(extractJsonLdText(html)).toContain('Image: https://cdn.example.com/vest.jpg');
  });

  it('og:image fills a JSON-LD product block that carries no image', () => {
    const html = `<meta property="og:image" content="https://cdn.example.com/vest-og.jpg">`
      + `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Product', name: 'Dog Cooling Vest',
        offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
      })}</script>`;
    expect(extractJsonLdText(html)).toContain('Image: https://cdn.example.com/vest-og.jpg');
  });

  it('og:image never invents a product image without a product block', () => {
    const html = `<meta property="og:image" content="https://cdn.example.com/home.jpg"><p>Home</p>`;
    expect(extractJsonLdText(html)).not.toContain('Image:');
  });
});

describe('relative / twitter card images resolve (fix0153)', () => {
  const productBlock = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'Dog Cooling Vest',
    offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
  })}</script>`;

  it('relative og:image resolves against the canonical URL', () => {
    const html = `<link rel="canonical" href="https://shop.example/products/vest">`
      + `<meta property="og:image" content="/img/vest.jpg">` + productBlock;
    expect(extractJsonLdText(html)).toContain('Image: https://shop.example/img/vest.jpg');
  });

  it('twitter:image fills in when og:image is absent', () => {
    const html = `<meta name="twitter:image" content="https://cdn.example.com/vest-tw.jpg">`
      + productBlock;
    expect(extractJsonLdText(html)).toContain('Image: https://cdn.example.com/vest-tw.jpg');
  });

  it('relative JSON-LD image resolves against og:url', () => {
    const html = `<meta property="og:url" content="https://shop.example/products/vest">`
      + `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Product', name: 'Dog Cooling Vest', image: 'img/vest.jpg',
        offers: { '@type': 'Offer', price: '59.95', priceCurrency: 'AUD' },
      })}</script>`;
    expect(extractJsonLdText(html)).toContain('Image: https://shop.example/products/img/vest.jpg');
  });

  it('Shopify featured_image as a bare string is kept', () => {
    const records = formatShopifyProducts({ products: [
      { title: 'Dog Cooling Vest', handle: 'dog-cooling-vest',
        variants: [{ title: 'M', price: '59.95', available: true }],
        featured_image: '//cdn.shopify.com/s/files/vest.webp?v=1' },
    ] }, 'https://wagbreeze.store', 'AUD');
    expect(records[0].content).toContain('Image: https://cdn.shopify.com/s/files/vest.webp?v=1');
  });
});
