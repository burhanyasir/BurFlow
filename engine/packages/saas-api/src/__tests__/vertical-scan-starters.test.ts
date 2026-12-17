import { describe, it, expect } from 'vitest';
import { buildStarterOptions, detectBusinessType } from '../services/scan-brand-adapter';

// Scan-time classification and starters follow the same vertical
// rules as the capability profile: false friends do not reclassify,
// and starters never carry another vertical's wording.

function docs(content: string): any[] {
  return [{ content, metadata: { sourceUrl: 'https://example.com/' } }];
}

describe('scan vertical detection', () => {
  it('cat-eye eyeliner is beauty', () => {
    expect(detectBusinessType(docs(
      'Cat-eye eyeliner, mascara and serum shades. Skincare and makeup range.'))).toBe('beauty');
  });

  it('hot dog menu is restaurant', () => {
    expect(detectBusinessType(docs(
      'Our menu: hot dog, burger and pizza. Restaurant dining with our chef.'))).toBe('restaurant');
  });

  it('pet-friendly sofa is home', () => {
    expect(detectBusinessType(docs(
      'Pet-friendly sofa, rug and cushion. Furniture, lamp and home decor.'))).toBe('home');
  });

  it('rental per month is real estate, not SaaS', () => {
    expect(detectBusinessType(docs(
      'Two bedroom apartment for rent at $2,400 per month. Landlord lease, schedule a viewing.'))).toBe('real_estate');
  });

  it('subscription box is beauty, not SaaS', () => {
    expect(detectBusinessType(docs(
      'Beauty subscription box: serum, lipstick and skincare shades monthly.'))).toBe('beauty');
  });

  it('pet catalogue with cart and shipping is pet', () => {
    expect(detectBusinessType(docs(
      'Dog harness and cat food at our pet store. Add to cart, free shipping, shop now.'))).toBe('pet');
  });

  it('demo class is education, not SaaS', () => {
    expect(detectBusinessType(docs(
      'Book a demo class for our coding course. Tuition, admission and counselling.'))).toBe('education');
  });
});

describe('scan starters per vertical', () => {
  it('education starters have no shipping or trial wording', () => {
    const starters = buildStarterOptions('education', docs('Courses and admission')).join(' ');
    expect(starters).toMatch(/courses|counselling/i);
    expect(starters).not.toMatch(/shipping|trial|demo|return/i);
  });

  it('real estate starters have viewing and listings, no shipping', () => {
    const starters = buildStarterOptions('real_estate', docs('Listings')).join(' ');
    expect(starters).toMatch(/listings|viewing/i);
    expect(starters).not.toMatch(/shipping|trial|demo/i);
  });

  it('beauty and home starters stay in vertical', () => {
    expect(buildStarterOptions('beauty', docs('Serum')).join(' '))
      .toMatch(/shade|skin/i);
    expect(buildStarterOptions('home', docs('Sofa')).join(' '))
      .toMatch(/dimensions|assembly/i);
    expect(buildStarterOptions('pet', docs('Harness')).join(' '))
      .toMatch(/size/i);
  });
});
