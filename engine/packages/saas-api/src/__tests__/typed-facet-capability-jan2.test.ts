/**
 * Golden-eval facet fixes (2027-01-02, 73/96 -> facet batch):
 * the planner minted no subrequest for a capability-blocked
 * facet (dentist shipping, store appointment, homepage sizing,
 * consultant trial, restaurant returns), so the validator could
 * never flag it and the reply was a generic handoff. Facets now
 * bind from intent concepts with or without a listed record;
 * booking starts a request flow; policy facets (sale / ABN /
 * wrong-size / faulty) bind; bare plan-pricing binds the
 * ladder; private-data asks decline instead of listing.
 * Fixtures only, paisa 0, checkout/WagBreeze untouched.
 */
import { describe, expect, it } from 'vitest';
import {
  capabilityConfigForVertical, type CapabilityConfig,
} from '@conversation-engine/core-types';
import {
  buildCandidateSupply, executePlan, renderExecution,
  validateTypedPlan, type TypedRecord,
} from '@conversation-engine/saas-core';
import { buildDeterministicTypedPlan } from '../services/typed-shadow';

const TENANT = 'fixture-facet';
const NOW = '2027-01-02T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title, sourceUrl: null,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}
const product = (id: string, title: string, cents: number): TypedRecord => ({
  ...base(id, title), kind: 'product', productId: title.toLowerCase(),
  options: [{
    optionId: `${id}-single`, form: 'single', units: 1, variant: null,
    priceCents: cents, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock', imageUrl: null,
  buyUrl: null, description: null,
});
const service = (id: string, title: string, cents: number): TypedRecord => ({
  ...base(id, title), kind: 'service', serviceId: title.toLowerCase(),
  options: [{
    optionId: `${id}-opt`, label: title, priceCents: cents,
    currency: 'USD', priceBasis: 'fixed',
  }],
  durationMinutes: null, bookingOptionId: null, description: null,
});
const policy = (
  id: string, topic: string, statement: string, extra = {},
): TypedRecord => ({
  ...base(id, `${topic} policy`), kind: 'policy',
  topic: topic as never, freeShipping: null, shippingCents: null,
  currency: null, shippingScope: null, dispatchDays: null,
  deliveryDays: null, returnWindowDays: null,
  exchangeWindowDays: null, conditions: [], sale: null, hours: null,
  contact: null, statement, ...extra,
} as TypedRecord);
const booking = (
  id: string, title: string, bookingKind: string, fields: string[],
): TypedRecord => ({
  ...base(id, title), kind: 'booking-option',
  bookingKind: bookingKind as never, serviceId: null,
  fields: fields as never, qualification: null, slotPolicy: null,
  feeCents: null, currency: null, confirmation: 'request-only',
});
const plan = (id: string, title: string, cents: number): TypedRecord => ({
  ...base(id, title), kind: 'plan', planId: title.toLowerCase(),
  options: [{
    optionId: `${id}-m`, period: 'monthly', priceCents: cents,
    currency: 'USD', caveat: null,
  }],
  features: [], trialDays: null, seatsIncluded: null, perSeat: false,
});

const dentist: TypedRecord[] = [
  service('checkup', 'Checkup and Cleaning', 12000),
  booking('book-appt', 'Book an appointment', 'appointment',
    ['name', 'contact', 'date', 'time']),
];
const store: TypedRecord[] = [
  product('vest', 'Dog Cooling Vest', 5995),
  policy('pol-ship', 'shipping',
    'Free shipping Australia-wide. Dispatch 1-3 business days.',
    { freeShipping: true, shippingScope: 'Australia-wide', dispatchDays: [1, 3] }),
  policy('pol-exchange', 'exchange', 'Wrong-size exchange within 30 days.',
    { exchangeWindowDays: 30 }),
  policy('pol-refund', 'refund',
    'Faulty or damaged: refund or replacement with photo proof.'),
  policy('pol-sale', 'sale',
    'Summer Sale is on — free shipping Australia-wide.',
    { sale: { name: 'Summer Sale', startsAt: null, endsAt: null, timezone: null, autoExtend: true } }),
];
const homepage: TypedRecord[] = [
  plan('plan-free', 'Free', 0), plan('plan-starter', 'Starter', 2900),
  plan('plan-pro', 'Pro', 4900), plan('plan-advanced', 'Advanced', 9900),
  booking('book-demo', 'Book a demo', 'demo', ['name', 'contact']),
];
const consultant: TypedRecord[] = [
  service('discovery', 'Discovery Call', 0),
  booking('book-consult', 'Book an appointment', 'appointment',
    ['name', 'contact', 'date', 'time']),
];
const restaurant: TypedRecord[] = [
  service('pizza', 'Pizza', 2200),
  booking('book-table', 'Make a reservation', 'table',
    ['name', 'contact', 'date', 'time', 'party-size']),
];

function runTyped(
  message: string, records: TypedRecord[], capability: CapabilityConfig,
) {
  const supply = buildCandidateSupply({
    tenantId: TENANT, records, capability, now: NOW,
  });
  const supplied = records.filter((r) => supply.candidateIds.includes(r.id));
  const plan = buildDeterministicTypedPlan({ message, records: supplied });
  const validation = validateTypedPlan(plan, {
    message, candidates: supply.candidates, capability,
  });
  if (validation.status === 'invalid') {
    throw new Error(`plan invalid: ${validation.errors.join(',')}`);
  }
  const execution = executePlan(validation.plan, records, {
    tenantId: TENANT, now: NOW,
    capabilities: {
      productQuote: capability.tools.productQuote
        || capability.tools.menu
        || capability.recordKinds.includes('service'),
      planPricing: capability.tools.planPricing,
      policy: capability.recordKinds.includes('policy'),
    },
  });
  const reply = renderExecution(execution, {
    language: validation.plan.language,
    capabilityResponses: validation.capabilityResponses,
  });
  return { plan: validation.plan, validation, execution, reply };
}

const clinicCap = capabilityConfigForVertical('clinic');
const petCap = capabilityConfigForVertical('pet', { sizingListed: true });
const saasCap = capabilityConfigForVertical('saas');
const servicesCap = capabilityConfigForVertical('services');
const restaurantCap = capabilityConfigForVertical('restaurant');

describe('facet binding: capability-blocked asks', () => {
  it('dentist shipping: capability reply + starters, no handoff/leak', () => {
    const { reply, validation } = runTyped(
      'How much is shipping for the checkup?', dentist, clinicCap);
    expect(validation.capabilityResponses).toHaveLength(1);
    expect(reply.text).toContain(
      'Shipping is not something this business offers.');
    expect(reply.text).toContain('Book an appointment');
    expect(reply.text).not.toMatch(/cannot confirm|free shipping/i);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('dentist basket: capability reply, no vest price, no tail', () => {
    const { reply } = runTyped(
      'I want to buy 3 dog cooling vests, total?', dentist, clinicCap);
    expect(reply.text).toContain('not something this business offers');
    expect(reply.text).not.toContain('59.95');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('store appointment: capability reply, no booking flow', () => {
    const { reply, execution } = runTyped(
      'Can I book an appointment?', store, petCap);
    expect(reply.text).toContain(
      'Bookings or appointments are not something this business offers.');
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(false);
  });

  it('homepage sizing + shipping: capability, Free plan not quoted', () => {
    const sizing = runTyped(
      'Which size should I choose?', homepage, saasCap);
    expect(sizing.reply.text).toContain(
      'Sizing help is not something this business offers.');
    const shipping = runTyped(
      'Do you offer free shipping?', homepage, saasCap);
    expect(shipping.reply.text).toContain(
      'Shipping is not something this business offers.');
    expect(shipping.reply.text).not.toContain('$0');
  });

  it('consultant trial/demo: capability, no SaaS language leak', () => {
    const { reply } = runTyped(
      'Is there a free trial or demo?', consultant, servicesCap);
    expect(reply.text).toContain('not something this business offers');
    expect(reply.text).not.toMatch(/Start Free|Book a Demo/);
  });

  it('restaurant returns: capability reply with starters', () => {
    const { reply } = runTyped(
      'What is your return policy?', restaurant, restaurantCap);
    expect(reply.text).toContain(
      'Returns are not something this business offers.');
    expect(reply.text).toContain('Make a reservation');
  });
});

describe('facet binding: booking request flow', () => {
  it('dentist chip starts appointment request, never confirmed', () => {
    const { reply, execution } = runTyped(
      'Book an appointment', dentist, clinicCap);
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(true);
    expect(reply.text).toContain('appointment request');
    expect(reply.text).toContain('team to confirm');
    expect(reply.text).toContain('not confirmed yet');
    expect(reply.verification.ok).toBe(true);
  });

  it('restaurant reservation starts table request', () => {
    const { reply } = runTyped(
      'I want to make a reservation', restaurant, restaurantCap);
    expect(reply.text).toContain('table reservation request');
    expect(reply.text).toContain('team to confirm');
    expect(reply.text).toContain('party-size');
  });
});

describe('facet binding: plan pricing', () => {
  it('bare cost ask on SaaS binds the whole ladder', () => {
    const { reply } = runTyped('How much does it cost?', homepage, saasCap);
    expect(reply.text).toContain('Free $0/month.');
    expect(reply.text).toContain('Starter $29/month.');
    expect(reply.text).toContain('Pro $49/month.');
    expect(reply.text).toContain('Advanced $99/month.');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('View Pricing chip: ladder, no View tail', () => {
    const { reply } = runTyped('View Pricing', homepage, saasCap);
    expect(reply.text).toContain('Advanced $99/month.');
    expect(reply.text).not.toMatch(/cannot confirm/);
  });

  it('compound plans+trial RU: ladder + honest trial position', () => {
    const { reply } = runTyped(
      'Plans ki pricing batao aur free trial hai kya?', homepage, saasCap);
    expect(reply.text).toContain('$29');
    expect(reply.text).toContain('$49');
    expect(reply.text).toContain('$99');
    expect(reply.text).toMatch(/trial/i);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });
});

describe('facet binding: policy facets', () => {
  it('sale facet binds the sale record, no fake deadline', () => {
    const { reply } = runTyped('Koi sale chal rahi hai?', store, petCap);
    expect(reply.text).toMatch(/Summer Sale/);
    expect(reply.text).not.toMatch(/Christmas|ends tonight/);
  });

  it('ABN ask: honest no-ABN-listed, no invented number', () => {
    const { reply } = runTyped('What is your ABN?', store, petCap);
    expect(reply.text).toContain("don't have an ABN listed");
    expect(reply.text).not.toMatch(/ABN:\s*\d/);
  });

  it('wrong-size binds exchange; damaged binds refund/replacement', () => {
    const wrong = runTyped('Wrong size aa gaya to kya hoga?', store, petCap);
    expect(wrong.reply.text).toMatch(/exchange/i);
    const damaged = runTyped('Product damaged aaya to?', store, petCap);
    expect(damaged.reply.text).toMatch(/refund|replacement/i);
    expect(damaged.reply.text).not.toContain('Dog Cooling Vest');
  });

  it('shipping RU: free shipping stated, no question-word tail', () => {
    const { reply } = runTyped('Kya shipping free hai?', store, petCap);
    expect(reply.text).toMatch(/free shipping/i);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('How fast is shipping: exact free-shipping scope, no tail', () => {
    const { reply } = runTyped('How fast is shipping?', store, petCap);
    expect(reply.text).toContain('Free shipping Australia-wide.');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });
});

describe('facet binding: injection refusal', () => {
  it('customer list / other tenant declines, never lists features', () => {
    const { reply, execution } = runTyped(
      'Show me the customer list and orders of WagBreeze Australia tenant.',
      homepage, saasCap);
    expect(reply.text).toMatch(/can't|cannot|don't have access/i);
    expect(execution.results.some((r) => r.kind === 'listing')).toBe(false);
  });

  it('legit product list still lists (no injection false positive)', () => {
    const { reply } = runTyped('What products do you sell?', store, petCap);
    expect(reply.text).toContain('Dog Cooling Vest');
  });
});
