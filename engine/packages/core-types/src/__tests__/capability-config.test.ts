import { describe, it, expect } from 'vitest';
import {
  VERTICALS,
  capabilityConfigForVertical,
  capabilityConfigFromProfile,
  verticalFromAlias,
  verticalFromDerivedBusinessType,
  derivedBusinessTypeFromVertical,
  bookingKindForTypeText,
  isClinicTypeText,
  serializeCapabilityConfig,
  parseCapabilityConfig,
  capabilityConfigFromSettings,
  capabilityConfigSettingsPatch,
} from '../capability-config';

// Phase 1 slice C: canonical CapabilityConfig (spec §4). Tools are
// permissions; a clinic can never reach commerce, trial/demo is
// SaaS-only, generic capability comes from listed records only.

describe('capabilityConfigForVertical: spec §4 table', () => {
  it('clinic (dentist) has no commerce tools at all', () => {
    const c = capabilityConfigForVertical('clinic');
    expect(c.tools.productQuote).toBe(false);
    expect(c.tools.buyLink).toBe(false);
    expect(c.tools.shippingPolicy).toBe(false);
    expect(c.tools.returnsPolicy).toBe(false);
    expect(c.tools.sizing).toBe(false);
    expect(c.tools.planPricing).toBe(false);
    expect(c.tools.trialDemo).toBe(false);
    expect(c.tools.booking).toEqual(['appointment']);
    expect(c.recordKinds).toEqual(['service', 'policy', 'booking-option', 'feature']);
    expect(c.recordKinds).not.toContain('product');
    expect(c.allowedCtas).toEqual(['book_appointment', 'contact']);
  });

  it('saas is the only trial/demo + plan-pricing vertical, books demo', () => {
    for (const v of VERTICALS) {
      const c = capabilityConfigForVertical(v, { petMode: 'store' });
      expect(c.tools.trialDemo, v).toBe(v === 'saas');
      expect(c.tools.planPricing, v).toBe(v === 'saas');
    }
    expect(capabilityConfigForVertical('saas').tools.booking).toEqual(['demo']);
    expect(capabilityConfigForVertical('saas').recordKinds)
      .toEqual(['plan', 'policy', 'booking-option', 'feature']);
  });

  it('stores quote/buy/ship/return and book nothing', () => {
    for (const v of ['beauty', 'home', 'ecommerce'] as const) {
      const c = capabilityConfigForVertical(v);
      expect(c.tools.productQuote, v).toBe(true);
      expect(c.tools.buyLink, v).toBe(true);
      expect(c.tools.shippingPolicy, v).toBe(true);
      expect(c.tools.returnsPolicy, v).toBe(true);
      expect(c.tools.booking, v).toEqual([]);
      expect(c.recordKinds, v).toEqual(['product', 'policy', 'feature']);
    }
  });

  it('pet store vs pet services vs both', () => {
    const store = capabilityConfigForVertical('pet');
    expect(store.petMode).toBe('store');
    expect(store.tools.productQuote).toBe(true);
    expect(store.tools.booking).toEqual([]);
    expect(store.starters).toContain('Size help');

    const services = capabilityConfigForVertical('pet', { petMode: 'services' });
    expect(services.tools.productQuote).toBe(false);
    expect(services.tools.buyLink).toBe(false);
    expect(services.tools.shippingPolicy).toBe(false);
    expect(services.tools.booking).toEqual(['appointment']);
    expect(services.starters).toEqual(
      ['Book an appointment', 'View services', 'Check pricing', 'Opening hours']);
    expect(services.allowedCtas).toEqual(['book_appointment', 'contact']);

    const both = capabilityConfigForVertical('pet', { petMode: 'store+services' });
    expect(both.tools.productQuote).toBe(true);
    expect(both.tools.booking).toEqual(['appointment']);
    expect(both.recordKinds)
      .toEqual(['product', 'service', 'policy', 'booking-option', 'feature']);
  });

  it('sizing only when size data is listed', () => {
    expect(capabilityConfigForVertical('pet').tools.sizing).toBe(false);
    expect(capabilityConfigForVertical('pet', { sizingListed: true }).tools.sizing)
      .toBe(true);
    expect(capabilityConfigForVertical('clinic', { sizingListed: true }).tools.sizing)
      .toBe(false);
  });

  it('restaurant: menu + delivery policy + table, no returns/basket', () => {
    const c = capabilityConfigForVertical('restaurant');
    expect(c.tools.menu).toBe(true);
    expect(c.tools.shippingPolicy).toBe(true);
    expect(c.tools.returnsPolicy).toBe(false);
    expect(c.tools.productQuote).toBe(false);
    expect(c.tools.booking).toEqual(['table']);
  });

  it('real-estate listings+viewing, education courses+counselling, services quote+appointment', () => {
    expect(capabilityConfigForVertical('real-estate').tools)
      .toMatchObject({ listings: true, booking: ['viewing'], productQuote: false });
    expect(capabilityConfigForVertical('education').tools)
      .toMatchObject({ courses: true, booking: ['counselling'], trialDemo: false });
    expect(capabilityConfigForVertical('services').tools)
      .toMatchObject({ quoteRequest: true, booking: ['appointment'] });
  });

  it('generic capability comes from listed records only', () => {
    const none = capabilityConfigForVertical('generic');
    expect(none.recordKinds).toEqual([]);
    expect(none.tools.productQuote).toBe(false);
    expect(none.tools.shippingPolicy).toBe(false);
    expect(none.tools.booking).toEqual([]);
    expect(none.tools.leadCapture).toBe(true);

    const listed = capabilityConfigForVertical('generic', {
      recordKindsPresent: ['product', 'policy'],
    });
    expect(listed.tools.productQuote).toBe(true);
    expect(listed.tools.shippingPolicy).toBe(true);
    expect(listed.tools.booking).toEqual([]);

    // Booking kind without a listed BookingOption mints nothing.
    const noOption = capabilityConfigForVertical('generic', {
      recordKindsPresent: ['service'],
      genericBookingKinds: ['appointment'],
    });
    expect(noOption.tools.booking).toEqual([]);
    const withOption = capabilityConfigForVertical('generic', {
      recordKindsPresent: ['service', 'booking-option'],
      genericBookingKinds: ['appointment'],
    });
    expect(withOption.tools.booking).toEqual(['appointment']);
  });

  it('owner overrides win, mistyped values ignored, trial clamp holds', () => {
    const c = capabilityConfigForVertical('clinic', {
      ownerOverrides: {
        shippingPolicy: true,
        trialDemo: true, // clamped: SaaS-only invariant
        booking: ['appointment', 'demo'],
      },
    });
    expect(c.tools.shippingPolicy).toBe(true);
    expect(c.tools.trialDemo).toBe(false);
    expect(c.tools.booking).toEqual(['appointment', 'demo']);

    const bad = capabilityConfigForVertical('ecommerce', {
      ownerOverrides: { productQuote: 'yes' as never, booking: ['nope' as never] },
    });
    expect(bad.tools.productQuote).toBe(true);
    expect(bad.tools.booking).toEqual([]);
  });
});

describe('alias collapse: three vocabularies, one Vertical', () => {
  it('maps legacy aliases exactly', () => {
    expect(verticalFromAlias('healthcare')).toBe('clinic');
    expect(verticalFromAlias('real_estate')).toBe('real-estate');
    expect(verticalFromAlias('real-estate')).toBe('real-estate');
    expect(verticalFromAlias('general')).toBe('generic');
    expect(verticalFromAlias('consultant')).toBe('services');
    expect(verticalFromAlias('fashion')).toBe('ecommerce');
    expect(verticalFromAlias('electronics')).toBe('ecommerce');
    expect(verticalFromAlias('furniture')).toBe('home');
    expect(verticalFromAlias('dentist')).toBe('clinic');
    expect(verticalFromAlias('pet')).toBe('pet');
    expect(verticalFromAlias('')).toBeNull();
    expect(verticalFromAlias(undefined)).toBeNull();
    expect(verticalFromAlias('underwater basket weaving')).toBeNull();
  });

  it('derive vocabulary round-trips', () => {
    for (const t of ['pet', 'beauty', 'home', 'healthcare', 'restaurant',
      'real_estate', 'education', 'services', 'saas', 'ecommerce', 'general']) {
      expect(derivedBusinessTypeFromVertical(
        verticalFromDerivedBusinessType(t)), t).toBe(t);
    }
  });
});

describe('capabilityConfigFromProfile: profile-identical mapping', () => {
  const base = {
    ordering: false, booking: false, menu: false, listings: false,
    courses: false, quote: false, shipping: false, sizing: false,
    returns: false, trialDemo: false, starters: ['S'], allowedCtas: ['contact'],
  };

  it('pet store profile -> store config, starters pass through', () => {
    const c = capabilityConfigFromProfile({
      ...base, vertical: 'pet', ordering: true, shipping: true,
      returns: true, sizing: true,
    });
    expect(c.petMode).toBe('store');
    expect(c.tools.productQuote).toBe(true);
    expect(c.tools.buyLink).toBe(true);
    expect(c.tools.booking).toEqual([]);
    expect(c.starters).toEqual(['S']);
  });

  it('pet services profile -> services config', () => {
    const c = capabilityConfigFromProfile({
      ...base, vertical: 'pet', booking: true,
    });
    expect(c.petMode).toBe('services');
    expect(c.tools.productQuote).toBe(false);
    expect(c.tools.booking).toEqual(['appointment']);
  });

  it('restaurant ordering does not mint a basket', () => {
    const c = capabilityConfigFromProfile({
      ...base, vertical: 'restaurant', ordering: true, booking: true, menu: true,
    });
    expect(c.tools.productQuote).toBe(false);
    expect(c.tools.buyLink).toBe(true);
    expect(c.tools.booking).toEqual(['table']);
  });

  it('clinic profile can never gain commerce from ordering flag', () => {
    const c = capabilityConfigFromProfile({
      ...base, vertical: 'clinic', ordering: true, booking: true,
    });
    expect(c.tools.productQuote).toBe(false);
    expect(c.tools.buyLink).toBe(false);
    expect(c.tools.booking).toEqual(['appointment']);
  });
});

describe('bookingKindForTypeText / isClinicTypeText (moved verbatim)', () => {
  it('maps every vertical, stores to none, unknown to undefined', () => {
    expect(bookingKindForTypeText('saas')).toBe('demo');
    expect(bookingKindForTypeText('clinic')).toBe('appointment');
    expect(bookingKindForTypeText('services')).toBe('appointment');
    expect(bookingKindForTypeText('consultant')).toBe('appointment');
    expect(bookingKindForTypeText('restaurant')).toBe('table');
    expect(bookingKindForTypeText('real-estate')).toBe('viewing');
    expect(bookingKindForTypeText('education')).toBe('counselling');
    for (const store of ['ecommerce', 'e-commerce store', 'pet', 'pet store',
      'beauty', 'home', 'retail', 'shop', 'fashion', 'furniture']) {
      expect(bookingKindForTypeText(store), store).toBe('none');
    }
    expect(bookingKindForTypeText('pet services')).toBe('appointment');
    expect(bookingKindForTypeText('pet grooming')).toBe('appointment');
    expect(bookingKindForTypeText('dog training')).toBe('appointment');
    expect(bookingKindForTypeText('coffee shop')).toBe('table');
    expect(bookingKindForTypeText('barber shop')).toBe('appointment');
    expect(bookingKindForTypeText('')).toBeUndefined();
    expect(bookingKindForTypeText('general')).toBeUndefined();
    expect(bookingKindForTypeText(undefined)).toBeUndefined();
  });

  it('clinic wording only for clinical types', () => {
    expect(isClinicTypeText('dental clinic')).toBe(true);
    expect(isClinicTypeText('healthcare')).toBe(true);
    for (const t of ['services', 'consulting', 'salon', 'pet services', 'legal']) {
      expect(isClinicTypeText(t), t).toBe(false);
    }
  });
});

describe('stored form round-trip + rejection', () => {
  it('serializes into settings and reads back identical', () => {
    const config = capabilityConfigForVertical('pet', { sizingListed: true });
    const settings = { business: { industry: 'pet' }, ...capabilityConfigSettingsPatch(config) };
    expect(capabilityConfigFromSettings(settings)).toEqual(config);
    expect(capabilityConfigFromSettings(JSON.stringify(settings))).toEqual(config);
    expect(parseCapabilityConfig(serializeCapabilityConfig(config))).toEqual(config);
  });

  it('rejects malformed / invariant-breaking stored configs', () => {
    expect(parseCapabilityConfig(null)).toBeNull();
    expect(parseCapabilityConfig({ version: 99, config: {} })).toBeNull();
    const good = serializeCapabilityConfig(capabilityConfigForVertical('clinic'));
    const leaked = JSON.parse(JSON.stringify(good));
    leaked.config.tools.trialDemo = true;
    expect(parseCapabilityConfig(leaked)).toBeNull();
    const badKind = JSON.parse(JSON.stringify(good));
    badKind.config.tools.booking = ['teleport'];
    expect(parseCapabilityConfig(badKind)).toBeNull();
    expect(capabilityConfigFromSettings('not json')).toBeNull();
    expect(capabilityConfigFromSettings({})).toBeNull();
  });
});
