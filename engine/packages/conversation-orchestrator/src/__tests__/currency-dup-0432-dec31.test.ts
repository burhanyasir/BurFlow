import { describe, expect, it } from 'vitest';
import { brain164Reply } from '../brain164-intercept';

// Hunt 03:53 PKT 2026-12-31 (live): WagBreeze KB carries the same
// cooling mat twice — "XL Pet Cooling Mat — A$64.95" and
// "XL Pet Cooling Mat — $64.95" (one record lost its currency
// marker in a rescan). "cooling matt ki keemat batao, aur yeh
// garmi mein dog ko thanda rakhne ke liye hai na?" answered with
// a needless 2-product clarifier and dropped the purpose half.
// Class: duplicate same-name/same-amount records differing only
// by currency marker are ONE offer — prefer the tenant-currency
// (majority explicit) record, never list the same product twice
// with conflicting currency, and answer the purpose half from
// the KB description when listed.

const WAG_KB = [
  'Product: Dog Cooling Vest | Price: A$59.95 | A cooling vest for dogs on hot days.',
  'Product: XL Pet Cooling Mat | Price: A$64.95 | A cooling mat that helps keep your dog cool and comfortable in hot weather.',
  'Product: XL Pet Cooling Mat | Price: $64.95',
  'Product: Dog Car Hammock | Price: A$79.95 | A hammock seat cover for car travel with dogs.',
].join('\n');

describe('currency dup 0432 — same-name currency-split duplicates', () => {
  it('live probe shape: one mat, tenant currency, purpose half answered', () => {
    const out = brain164Reply(
      'cooling matt ki keemat batao, aur yeh garmi mein dog ko thanda rakhne ke liye hai na?',
      { companyName: 'WagBreeze' }, () => WAG_KB);
    expect(out).toBeTruthy();
    expect(out).toContain('A$64.95');
    expect(out).not.toContain('$64.95;');
    expect(out).not.toMatch(/2 products|konsa wala/i);
    expect(out!.toLowerCase()).toContain('keep your dog cool');
  });

  it('bare-$ duplicate first in KB still prefers tenant currency', () => {
    const kb = [
      'Product: XL Pet Cooling Mat | Price: $64.95',
      'Product: Dog Cooling Vest | Price: A$59.95',
      'Product: XL Pet Cooling Mat | Price: A$64.95',
    ].join('\n');
    const out = brain164Reply('cooling matt ki keemat batao',
      { companyName: 'WagBreeze' }, () => kb);
    expect(out).toContain('A$64.95');
    expect(out).not.toMatch(/2 products|konsa wala/i);
  });

  it('EUR tenant: € record wins over bare-$ duplicate', () => {
    const kb = [
      'Product: Linen Shirt | Price: €45.00',
      'Product: Cotton Shirt | Price: €39.00',
      'Product: Linen Shirt | Price: $45.00',
    ].join('\n');
    const out = brain164Reply('linnen shirt ki keemat batao',
      { companyName: 'ModeHaus' }, () => kb);
    expect(out).toContain('€45.00');
    expect(out).not.toMatch(/2 products|konsa wala/i);
  });

  it('same name, genuinely different amounts: both still surface', () => {
    const kb = [
      'Product: XL Pet Cooling Mat | Price: A$64.95',
      'Product: Dog Cooling Vest | Price: A$59.95',
      'Product: XL Pet Cooling Mat | Price: A$74.95',
    ].join('\n');
    const out = brain164Reply('cooling matt ki keemat batao',
      { companyName: 'WagBreeze' }, () => kb);
    expect(out).toContain('A$64.95');
    expect(out).toContain('A$74.95');
  });

  it('purpose ask with no listed description: honest not-listed, price kept', () => {
    const kb = [
      'Product: XL Pet Cooling Mat | Price: A$64.95',
      'Product: Dog Cooling Vest | Price: A$59.95',
    ].join('\n');
    const out = brain164Reply(
      'cooling matt ki keemat batao, aur yeh kis kaam ke liye hai?',
      { companyName: 'WagBreeze' }, () => kb);
    expect(out).toContain('A$64.95');
    expect(out!.toLowerCase()).toMatch(/listed nahi|not listed/);
  });

  it('plain price ask gains no purpose suffix', () => {
    const out = brain164Reply('cooling matt ki keemat batao',
      { companyName: 'WagBreeze' }, () => WAG_KB);
    expect(out).toContain('A$64.95');
    expect(out!.toLowerCase()).not.toContain('keep your dog cool');
  });
});
