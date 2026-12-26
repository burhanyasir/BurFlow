import { describe, expect, it } from 'vitest';
import { canonicalBusinessType, resolveCapabilityProfile } from '../tenant-grounding';

/**
 * Lat0053 (Team 3, 2026-12-26 00:53 PKT): shipped PR #230
 * (709ea4c), probe HOME/WAG chip/typed 8.0-14.9s vs demos
 * 0.5-4.3s. Re-measured on 709ea4c with the 47,235-char corpus
 * (41 cards, interleaved, other teams running): everyday
 * fallthrough ~1.2-2.8ms/call after lat2232, relevant-negated
 * ~0.6-1.5ms, but resolveCapabilityProfile with knowledge
 * ~2.2-2.9ms/call (WAG/HOME/generic/empty profiles) — the
 * largest remaining slice, and it runs at several sites per
 * turn (brain dump + grounding sites, canonicalBusinessType)
 * with the same profile + knowledge. It is a pure function of
 * the domain/type fields and the exact knowledge (30k scrubbed
 * prefix), so it is memoised on exact content (=== entry
 * array, bounded) with copy-on-return for starters/allowedCtas.
 * Answers must not change; no cross-tenant/stale leakage.
 * Honest note: HOME/WAG seconds latency is mostly LLM/cold-wake;
 * this CPU slice alone will not cure it.
 */
const PRODUCTS = Array.from({ length: 40 }, (_, i) =>
  `[Product page ${i}] Product: Pet Cooling Item ${i} Vest Harness Mat\nPrice: AUD ${(39 + i).toFixed(2)}\nVariant: XS / S / M / L / XL\nURL: https://store.example/products/item-${i}\n` +
  `This cooling item ${i} helps dogs stay comfortable on hot summer days in Australia. Wet it, wring it out and put it on your dog. ` +
  `Sizes listed are XS, S, M, L and XL with chest measurements on the size guide. Material is gentle on fur and easy to clean. ` +
  `Christmas Sale: 20% off all cooling vests and mats this week only. Free shipping Australia-wide on every order.`,
).join('\n\n');
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `[Guide page ${i}] Caring for your pet in summer part ${i}. Keep fresh water available at all times. ` +
  `Shade and rest breaks help on hot days. Orders are dispatched within 1-3 business days and estimated delivery is 3-7 days. ` +
  `Wrong-size exchange is available within 30 days. Faulty or damaged items get a refund or replacement with photo proof. ` +
  `Customers across Australia use these products at home, in the car and on walks. Section ${i} ends here.`,
).join('\n\n');
const KB = `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nSizes listed are XS, S, M, L, XL.\nFree shipping Australia-wide.\n\n${PRODUCTS}\n\n${FILLER}`;
const WAG: any = {
  companyName: 'WagBreeze', business_type: 'ecommerce',
  businessType: 'salon', domain: 'wagbreeze-au.myshopify.com',
};
const HOME: any = {
  companyName: 'BurFlow', businessType: 'ecommerce',
  industry: 'SaaS software platform', domain: 'bur-flow.vercel.app',
};

describe('lat0053 capability memo: repeats are cheap', () => {
  it('same profile + knowledge repeats do not re-scan the corpus', () => {
    const warm = resolveCapabilityProfile(WAG, KB);
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 300; i++) {
      const cap = resolveCapabilityProfile(WAG, KB);
      if (cap.vertical === warm.vertical && cap.region === warm.region
        && cap.starters.join('|') === warm.starters.join('|')) same++;
    }
    expect(same).toBe(300);
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it('canonicalBusinessType repeats share the memo', () => {
    expect(canonicalBusinessType(WAG, KB)).toBe('pet');
    const t0 = Date.now();
    let same = 0;
    for (let i = 0; i < 300; i++) {
      if (canonicalBusinessType(WAG, KB) === 'pet') same++;
    }
    expect(same).toBe(300);
    expect(Date.now() - t0).toBeLessThan(150);
  });
});

describe('lat0053 guards: semantics unchanged', () => {
  it('WAG stale-alias shape and HOME saas shape resolve exactly', () => {
    expect(resolveCapabilityProfile(WAG, KB)).toEqual({
      kind: 'pet-store', vertical: 'pet', pet: true, ordering: true,
      booking: false, menu: false, listings: false, courses: false,
      quote: false, shipping: true, sizing: true, returns: true,
      trialDemo: false, region: 'australia', australia: true,
      starters: ['Check a price', 'Size help', 'Shipping & delivery', 'Returns & exchange'],
      allowedCtas: ['order', 'shipping', 'returns', 'contact'],
    });
    const home = resolveCapabilityProfile(HOME, KB);
    expect(home.vertical).toBe('saas');
    expect(home.trialDemo).toBe(true);
    expect(home.ordering).toBe(false);
    expect(home.starters).toEqual(['View Pricing', 'See Features', 'Book a Demo', 'Start Free']);
    // Warm repeats identical to cold.
    expect(resolveCapabilityProfile(WAG, KB)).toEqual(resolveCapabilityProfile(WAG, KB));
    expect(resolveCapabilityProfile(HOME, KB)).toEqual(home);
  });

  it('copy-on-return: caller mutation never poisons the memo', () => {
    const first = resolveCapabilityProfile(WAG, KB);
    first.starters.push('POISON');
    first.allowedCtas.length = 0;
    (first as any).vertical = 'saas';
    const again = resolveCapabilityProfile(WAG, KB);
    expect(again.vertical).toBe('pet');
    expect(again.starters).not.toContain('POISON');
    expect(again.allowedCtas).toEqual(['order', 'shipping', 'returns', 'contact']);
  });

  it('different knowledge never inherits region/flags; edited KB not stale', () => {
    const profile: any = { companyName: 'Acme', businessType: 'ecommerce' };
    const kbPk = '[Store] Product: Shoes. Price: PKR 4999. Karachi delivery available here. '
      + 'Our store sells shoes and clothing with a size chart for every item. '.repeat(30);
    expect(resolveCapabilityProfile(profile, kbPk).region).toBe('pakistan');
    expect(resolveCapabilityProfile(profile, KB).region).toBe('australia');
    expect(resolveCapabilityProfile(profile, kbPk).australia).toBe(false);
    // Same profile, knowledge edited inside the prefix: sizing
    // evidence removed -> sizing must drop, not serve stale.
    const noSizing = KB.replace(/size chart|sizing|chest measurement|which size/gi, 'fit notes');
    expect(resolveCapabilityProfile(WAG, KB).sizing).toBe(true);
    expect(resolveCapabilityProfile(WAG, noSizing).sizing).toBe(false);
    expect(resolveCapabilityProfile(WAG, KB).sizing).toBe(true);
  });

  it('profile change between calls is honoured; irrelevant fields do not leak', () => {
    const profile: any = { companyName: 'Acme', businessType: 'ecommerce', domain: 'acme.example' };
    expect(resolveCapabilityProfile(profile, KB).vertical).toBe('pet');
    profile.businessType = 'dental clinic';
    const clinic = resolveCapabilityProfile(profile, KB);
    expect(clinic.vertical).toBe('clinic');
    expect(clinic.booking).toBe(true);
    profile.businessType = 'ecommerce';
    expect(resolveCapabilityProfile(profile, KB).vertical).toBe('pet');
    // A renamed tenant with the same type fields + knowledge
    // resolves identically (companyName is not an input).
    expect(resolveCapabilityProfile({ ...profile, companyName: 'Other' }, KB))
      .toEqual(resolveCapabilityProfile(profile, KB));
  });

  it('small / empty knowledge still resolves fresh and exact', () => {
    expect(resolveCapabilityProfile(WAG).vertical).toBe('ecommerce');
    expect(resolveCapabilityProfile({ businessType: 'restaurant' }, 'Our menu.').vertical)
      .toBe('restaurant');
    expect(resolveCapabilityProfile({}, '').vertical).toBe('generic');
    expect(resolveCapabilityProfile(null as any, KB).vertical).toBe('pet');
    expect(resolveCapabilityProfile(undefined as any, KB).region).toBe('australia');
  });
});
