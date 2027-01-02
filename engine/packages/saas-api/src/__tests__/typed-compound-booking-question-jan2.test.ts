/**
 * Compound booking/order + question facet (2027-01-02 21:53 PKT
 * hunt): demo restaurant visitor asked to book a table for 4
 * Friday 8pm AND asked about vegan options; booking was captured
 * but the vegan facet was ignored (PARTIAL). A compound message
 * must answer BOTH halves: booking request captured (never
 * confirmed) + the question facet answered from records, honest
 * not-listed when records do not state it. Fixtures only,
 * paisa 0, checkout/frontend/WagBreeze untouched.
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

const TENANT = 'fixture-compound';
const NOW = '2027-01-02T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title, sourceUrl: null,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}
const service = (
  id: string, title: string, cents: number, description: string | null = null,
): TypedRecord => ({
  ...base(id, title), kind: 'service', serviceId: title.toLowerCase(),
  options: [{
    optionId: `${id}-opt`, label: title, priceCents: cents,
    currency: 'EUR', priceBasis: 'fixed',
  }],
  durationMinutes: null, bookingOptionId: null, description,
});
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

const restaurant: TypedRecord[] = [
  service('pizza', 'Margherita Pizza', 2200, 'Tomato, mozzarella, basil.'),
  service('buddha-bowl', 'Buddha Bowl', 1800,
    'Quinoa, roasted vegetables, tahini. Vegan.'),
  service('steak', 'Grilled Steak', 3400, 'Beef steak with fries.'),
  booking('book-table', 'Make a reservation', 'table',
    ['name', 'contact', 'date', 'time', 'party-size']),
];
const restaurantNoVegan: TypedRecord[] = [
  service('pizza', 'Margherita Pizza', 2200, 'Tomato, mozzarella, basil.'),
  service('steak', 'Grilled Steak', 3400, 'Beef steak with fries.'),
  booking('book-table', 'Make a reservation', 'table',
    ['name', 'contact', 'date', 'time', 'party-size']),
];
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

const restaurantCap = capabilityConfigForVertical('restaurant');
const clinicCap = capabilityConfigForVertical('clinic');
const petCap = capabilityConfigForVertical('pet', { sizingListed: true });

describe('compound booking + question facet', () => {
  it('restaurant table booking + vegan: BOTH halves answered', () => {
    const { reply, execution, plan } = runTyped(
      'I would like to book a table for 4 on Friday at 8pm, '
      + 'and do you have vegan options?',
      restaurant, restaurantCap);
    // Booking half: request captured, never confirmed.
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(true);
    expect(reply.text).toContain('table reservation request');
    expect(reply.text).toContain('not confirmed yet');
    // Vegan half: answered from the listed vegan dish record.
    expect(reply.text).toMatch(/vegan/i);
    expect(reply.text).toContain('Buddha Bowl');
    // The non-vegan dishes are not presented as the vegan answer.
    expect(reply.text).not.toContain('Grilled Steak');
    // No facet tails as an unresolved handoff.
    expect(plan.unresolvedSpans).toEqual([]);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(reply.verification.ok).toBe(true);
  });

  it('restaurant booking + vegan not in records: honest unknown, booking kept', () => {
    const { reply, execution, plan } = runTyped(
      'Book a table for 4 on Friday at 8pm, and do you have vegan options?',
      restaurantNoVegan, restaurantCap);
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(true);
    expect(reply.text).toContain('not confirmed yet');
    // Honest unknown for the dietary half — never invented,
    // never silently dropped.
    expect(reply.text).toMatch(/not listed|cannot confirm/i);
    expect(reply.text).not.toMatch(/Buddha|vegan options are available/i);
    expect(plan.unresolvedSpans).toEqual([]);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('dentist appointment + price: BOTH halves answered', () => {
    const { reply, execution, plan } = runTyped(
      'I want to book an appointment on Friday, '
      + 'and how much is a checkup?',
      dentist, clinicCap);
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(true);
    expect(reply.text).toContain('not confirmed yet');
    expect(reply.text).toContain('120');
    expect(plan.unresolvedSpans).toEqual([]);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('commerce order + shipping: BOTH halves answered', () => {
    const { reply, plan } = runTyped(
      'I want to order 2 dog cooling vests, and how much is shipping?',
      store, petCap);
    expect(reply.text).toContain('119.90');
    expect(reply.text).toMatch(/free shipping/i);
    expect(plan.unresolvedSpans).toEqual([]);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('vegetarian record never answers a vegan ask', () => {
    const records: TypedRecord[] = [
      service('pomodoro', 'Spaghetti Pomodoro', 1400,
        'Tomato, basil, vegetarian.'),
      booking('book-table', 'Make a reservation', 'table',
        ['name', 'contact', 'date', 'time', 'party-size']),
    ];
    const { reply } = runTyped(
      'Book a table for 2 tonight, and do you have vegan options?',
      records, restaurantCap);
    expect(reply.text).toContain('not confirmed yet');
    expect(reply.text).not.toContain('Spaghetti Pomodoro');
    expect(reply.text).toMatch(/cannot confirm/i);
  });

  it('contains-gluten record never answers a gluten-free ask', () => {
    const records: TypedRecord[] = [
      service('loaf', 'Sourdough Loaf', 650,
        'Contains wheat and gluten.'),
      service('salad', 'Garden Salad', 1200,
        'Leaves, cucumber, lemon. Gluten-free.'),
      booking('book-table', 'Make a reservation', 'table',
        ['name', 'contact', 'date', 'time', 'party-size']),
    ];
    const { reply } = runTyped(
      'Book a table for 2 tonight, and do you have gluten-free options?',
      records, restaurantCap);
    expect(reply.text).toContain('Garden Salad');
    expect(reply.text).not.toContain('Sourdough Loaf');
    expect(reply.text).toContain('not confirmed yet');
  });

  it('pure booking regression: single booking segment, no invented facet', () => {
    const { reply, execution, plan } = runTyped(
      'I would like to book a table for 4 on Friday at 8pm',
      restaurant, restaurantCap);
    expect(execution.results.filter(
      (r) => r.kind === 'booking-request')).toHaveLength(1);
    expect(reply.text).toContain('table reservation request');
    expect(reply.text).toContain('not confirmed yet');
    expect(reply.text).not.toMatch(/vegan|Buddha/i);
    expect(plan.unresolvedSpans).toEqual([]);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });
});
