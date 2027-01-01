import { describe, it, expect } from 'vitest';
import {
  bookingKindForBusinessType,
  isClinicBusinessType,
} from '../services/booking';
import {
  resolveCapabilityProfile,
  canonicalBusinessType,
} from '@conversation-engine/conversation-orchestrator';
import {
  capabilityConfigFromProfile,
  capabilityConfigForVertical,
} from '@conversation-engine/core-types';

// Phase 1 slice C equivalence: booking.ts delegates its kind/clinic
// maps to the canonical capability config, and the config that
// resolveCapabilityProfile outputs (capabilityConfigFromProfile)
// carries the profile's starters/CTAs/tools unchanged. The private
// VERTICAL_STARTERS/CTAS copy in tenant-grounding cannot drift from
// the canonical table without failing here.

describe('booking adapter equivalence', () => {
  it('kind map identical across the type matrix', () => {
    const matrix: Array<[string, string | undefined]> = [
      ['saas', 'demo'], ['software platform', 'demo'],
      ['clinic', 'appointment'], ['dental clinic', 'appointment'],
      ['services', 'appointment'], ['consultant', 'appointment'],
      ['consulting', 'appointment'], ['salon', 'appointment'],
      ['pet services', 'appointment'], ['pet grooming', 'appointment'],
      ['dog training', 'appointment'], ['barber shop', 'appointment'],
      ['hair salon', 'appointment'], ['home cleaning', 'appointment'],
      ['restaurant', 'table'], ['cafe', 'table'], ['coffee shop', 'table'],
      ['real-estate', 'viewing'], ['real estate', 'viewing'],
      ['education', 'counselling'], ['academy', 'counselling'],
      ['ecommerce', 'none'], ['e-commerce store', 'none'], ['pet', 'none'],
      ['pet store', 'none'], ['beauty', 'none'], ['home', 'none'],
      ['retail', 'none'], ['shop', 'none'], ['fashion', 'none'],
      ['furniture', 'none'], ['pet supplies', 'none'],
      ['', undefined], ['general', undefined],
    ];
    for (const [type, kind] of matrix) {
      expect(bookingKindForBusinessType(type), type).toBe(kind);
    }
    expect(bookingKindForBusinessType(undefined)).toBeUndefined();
  });

  it('clinic gate identical', () => {
    for (const t of ['dental clinic', 'healthcare', 'medical centre', 'vet']) {
      expect(isClinicBusinessType(t), t).toBe(true);
    }
    for (const t of ['services', 'consulting', 'salon', 'pet services', 'legal', '']) {
      expect(isClinicBusinessType(t), t).toBe(false);
    }
  });
});

const KB = {
  petStore: 'Pet supplies and pet products. [Dog Cooling Vest] Product: Dog Cooling Vest Price: A$59.95 dog harness and cat food. '
    + 'Free shipping Australia-wide. Size chart: measure chest. '
    + 'Returns and exchange within 30 days. Add to cart. /products/dog-cooling-vest',
  saas: 'BurFlow pricing plans per user per month. Book a demo. '
    + 'Free trial. Dashboard integrations and API. Software platform.',
  clinic: 'Dental clinic. Teeth whitening and implants. Doctor and patients. '
    + 'Treatment and therapy. Insurance accepted. Book an appointment.',
  restaurant: 'Our menu: biryani, burger, pizza. Reservation for dining. '
    + 'Restaurant chef, takeaway and delivery options.',
  consultant: 'Consulting agency. Our services: book an appointment, '
    + 'consultation and quote. Law firm advisors.',
};

describe('profile -> canonical config consistency', () => {
  it('pet store: config starters/CTAs/tools match profile', () => {
    const profile = resolveCapabilityProfile(
      { business_type: 'ecommerce', domain: 'fixture.myshopify.com' }, KB.petStore);
    expect(profile.vertical).toBe('pet');
    const config = capabilityConfigFromProfile(profile);
    expect(config.vertical).toBe('pet');
    expect(config.petMode).toBe('store');
    expect(config.starters).toEqual(profile.starters);
    expect(config.allowedCtas).toEqual(profile.allowedCtas);
    expect(config.tools.productQuote).toBe(profile.ordering);
    expect(config.tools.shippingPolicy).toBe(profile.shipping);
    expect(config.tools.returnsPolicy).toBe(profile.returns);
    expect(config.tools.sizing).toBe(profile.sizing);
    expect(config.tools.booking).toEqual([]);
    // Canonical table agrees with the profile copy.
    const canonical = capabilityConfigForVertical('pet', { sizingListed: true });
    expect(canonical.starters).toEqual(profile.starters);
    expect(canonical.allowedCtas).toEqual(profile.allowedCtas);
  });

  it('saas homepage shape: plan/trial/demo only here', () => {
    const profile = resolveCapabilityProfile(
      { business_type: 'ecommerce', industry: 'saas' }, KB.saas);
    expect(canonicalBusinessType(
      { business_type: 'ecommerce', industry: 'saas' }, KB.saas)).toBe('saas');
    const config = capabilityConfigFromProfile(profile);
    expect(config.vertical).toBe('saas');
    expect(config.tools.planPricing).toBe(true);
    expect(config.tools.trialDemo).toBe(profile.trialDemo);
    expect(config.tools.productQuote).toBe(false);
    expect(config.tools.booking).toEqual(['demo']);
    expect(config.starters).toEqual(profile.starters);
    expect(capabilityConfigForVertical('saas').starters).toEqual(profile.starters);
    expect(capabilityConfigForVertical('saas').allowedCtas).toEqual(profile.allowedCtas);
  });

  it('clinic: no commerce tools, appointment booking, table agrees', () => {
    const profile = resolveCapabilityProfile(
      { business_type: 'dentist' }, KB.clinic);
    expect(profile.vertical).toBe('clinic');
    const config = capabilityConfigFromProfile(profile);
    expect(config.tools.productQuote).toBe(false);
    expect(config.tools.buyLink).toBe(false);
    expect(config.tools.shippingPolicy).toBe(false);
    expect(config.tools.booking).toEqual(['appointment']);
    expect(capabilityConfigForVertical('clinic').starters).toEqual(profile.starters);
    expect(capabilityConfigForVertical('clinic').allowedCtas).toEqual(profile.allowedCtas);
  });

  it('restaurant + consultant: kinds and tables agree', () => {
    const rest = resolveCapabilityProfile({ business_type: 'restaurant' }, KB.restaurant);
    expect(rest.vertical).toBe('restaurant');
    const restConfig = capabilityConfigFromProfile(rest);
    expect(restConfig.tools.menu).toBe(true);
    expect(restConfig.tools.booking).toEqual(['table']);
    expect(restConfig.tools.returnsPolicy).toBe(false);
    expect(capabilityConfigForVertical('restaurant').starters).toEqual(rest.starters);

    const cons = resolveCapabilityProfile({ business_type: 'consultant' }, KB.consultant);
    expect(cons.vertical).toBe('services');
    const consConfig = capabilityConfigFromProfile(cons);
    expect(consConfig.tools.quoteRequest).toBe(cons.quote);
    expect(consConfig.tools.booking).toEqual(['appointment']);
    expect(consConfig.tools.trialDemo).toBe(false);
    expect(capabilityConfigForVertical('services').starters).toEqual(cons.starters);
    expect(capabilityConfigForVertical('services').allowedCtas).toEqual(cons.allowedCtas);
  });
});

describe('snapshot fixture capability = canonical config (no JSON drift)', () => {
  it('every eval snapshot stamps the canonical config for its vertical', async () => {
    const { readdirSync, readFileSync } = await import('fs');
    const { join } = await import('path');
    const dir = join(__dirname, '../../../../../eval/fixtures/snapshots');
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBe(8);
    for (const file of files) {
      const snap = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      const stamped = snap.capability.config;
      const canonical = capabilityConfigForVertical(stamped.vertical, {
        petMode: stamped.petMode,
        sizingListed: stamped.tools.sizing,
      });
      expect(stamped, file).toEqual(canonical);
    }
  });
});
