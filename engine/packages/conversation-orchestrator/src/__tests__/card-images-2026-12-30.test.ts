import { describe, it, expect } from 'vitest';
import { extractProductCards } from '../advanced-sales';

const VEST_IMG = 'https://cdn.shopify.com/s/files/1/0852/8674/8322/files/H1a74675cd9ff4bdbb1604b4a797c8e335.webp?v=1796473088';
const BANDANA_IMG = 'https://cdn.shopify.com/s/files/1/0852/8674/8322/files/photo-1508814437933-f0c7d18a9217.jpg?v=1797059601';

describe('product cards carry real store images', () => {
  it('vest + bandana Image lines bind to their own cards', () => {
    const kb = [
      'Product: Dog Cooling Vest — Wet, Wring & Wear',
      'URL: https://wagbreeze.store/products/dog-cooling-vest',
      'Price: AUD 59.95',
      `Image: ${VEST_IMG}`,
      '',
      'Product: Cooling Bandana 2-Pack',
      'URL: https://wagbreeze.store/products/cooling-bandana-2-pack',
      'Price: AUD 24.95',
      `Image: ${BANDANA_IMG}`,
    ].join('\n');
    const cards = extractProductCards(kb, 4);
    expect(cards.find((c) => c.title.includes('Vest'))?.imageUrl).toBe(VEST_IMG);
    expect(cards.find((c) => c.title.includes('Bandana'))?.imageUrl).toBe(BANDANA_IMG);
  });

  it('labelled Image line binds extensionless CDN URLs too', () => {
    const kb = [
      'Product: Cooling Bandana 2-Pack',
      'Price: AUD 24.95',
      'Image: https://cdn.example.com/media/abc123?sig=xyz',
    ].join('\n');
    expect(extractProductCards(kb, 4)[0]?.imageUrl)
      .toBe('https://cdn.example.com/media/abc123?sig=xyz');
  });
});

describe('card images heal already-scanned KB (fasttrack rescan prep)', () => {
  it('protocol-relative Image line binds as https without a rescan', () => {
    const kb = [
      'Product: Dog Cooling Vest',
      'Price: AUD 59.95',
      'Image: //cdn.shopify.com/s/files/vest.webp?v=1',
    ].join('\n');
    expect(extractProductCards(kb, 4)[0]?.imageUrl)
      .toBe('https://cdn.shopify.com/s/files/vest.webp?v=1');
  });
});

describe('sole CDN image is not host-bound away (fix0153)', () => {
  it('dominant store host + one cdn.shopify.com image keeps the photo', () => {
    // Live shape: many store-host URLs make wagbreeze.store the
    // dominant host; the product's only photo sits on the Shopify
    // CDN (count 1), which the old host binding stripped as
    // off-tenant, leaving the letter placeholder.
    const kb = [
      'Home https://wagbreeze.store/ Shop https://wagbreeze.store/collections/all',
      'Shipping https://wagbreeze.store/pages/shipping Returns https://wagbreeze.store/pages/returns',
      'FAQ https://wagbreeze.store/pages/faq Contact https://wagbreeze.store/pages/contact',
      'Product: Dog Cooling Vest',
      'URL: https://wagbreeze.store/products/dog-cooling-vest',
      'Price: AUD 59.95',
      `Image: ${VEST_IMG}`,
    ].join('\n');
    const cards = extractProductCards(kb, 4);
    expect(cards.find((c) => c.title.includes('Vest'))?.imageUrl).toBe(VEST_IMG);
  });

  it('off-tenant clickable URL is still bound out (guard)', () => {
    const kb = [
      'Home https://wagbreeze.store/ Shop https://wagbreeze.store/collections/all',
      'Shipping https://wagbreeze.store/pages/shipping Returns https://wagbreeze.store/pages/returns',
      'FAQ https://wagbreeze.store/pages/faq Contact https://wagbreeze.store/pages/contact',
      'Product: Dog Cooling Vest',
      'URL: https://marketplace.example/listing/vest',
      'Price: AUD 59.95',
    ].join('\n');
    const cards = extractProductCards(kb, 4);
    expect(cards.find((c) => c.title.includes('Vest'))?.url).toBeUndefined();
  });
});
