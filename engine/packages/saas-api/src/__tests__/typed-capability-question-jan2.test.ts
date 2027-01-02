/**
 * Hourly hunt 18:53 PKT 2027-01-02 typed-path fails:
 * 1. Cross-type capability question on the homepage
 *    ("Can BurFlow book appointments for a dentist and also
 *    sell products for an online store?") capability-declined
 *    the booking half and handed off the commerce half. It asks
 *    what the product does per business type, not the visitor
 *    booking with this business. Both halves now bind feature
 *    records by capability concept; no overlapping record =
 *    honest not-listed, never invented, never demo intake.
 * 2. "Cheapest plan and what does it include?" handed off
 *    whole: the includes clause supplied the superlative
 *    category head. Category words now come from the
 *    superlative's own clause; "paid" ranks paid records only;
 *    listed inclusions render, unlisted inclusions say so.
 * 3. "Do you ship to the UK, and is shipping free there?"
 *    left handoff tails and never stated UK availability.
 *    Ship verb forms mint the shipping facet in both clauses,
 *    facet anchors merge into a pre-bound policy match, and a
 *    destination country outside the listed scope is stated
 *    not-listed beside the scope line.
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

const TENANT = 'fixture-capability-question';
const NOW = '2027-01-02T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title, sourceUrl: null,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}
const plan = (id: string, title: string, cents: number): TypedRecord => ({
  ...base(id, title), kind: 'plan', planId: title.toLowerCase(),
  options: [{
    optionId: `${id}-m`, period: 'monthly', priceCents: cents,
    currency: 'USD', caveat: null,
  }],
  features: ['AI sales agent', 'Dashboard'], trialDays: null,
  seatsIncluded: null, perSeat: false,
});
const feature = (
  id: string, title: string, statement: string,
): TypedRecord => ({
  ...base(id, title), kind: 'feature', featureId: title.toLowerCase(),
  statement,
});
const booking = (
  id: string, title: string, bookingKind: string, fields: string[],
): TypedRecord => ({
  ...base(id, title), kind: 'booking-option',
  bookingKind: bookingKind as never, serviceId: null,
  fields: fields as never, qualification: null, slotPolicy: null,
  feeCents: null, currency: null, confirmation: 'request-only',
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

const homepage: TypedRecord[] = [
  plan('plan-free', 'Free', 0), plan('plan-starter', 'Starter', 2900),
  plan('plan-pro', 'Pro', 4900), plan('plan-advanced', 'Advanced', 9900),
  feature('feat-booking', 'Booking by business type',
    'For booking businesses such as a dentist or clinic, BurFlow can take an appointment request in chat for the team to confirm; for a restaurant it can take a table reservation request. Booking behaviour follows the business type.'),
  feature('feat-commerce', 'Commerce by business type',
    'For an online store, BurFlow can help sell products in chat, quoting listed prices and sharing buy links. Commerce behaviour follows the business type.'),
  booking('book-demo', 'Book a demo', 'demo', ['name', 'contact']),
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
  const planBuilt = buildDeterministicTypedPlan({
    message, records: supplied,
  });
  const validation = validateTypedPlan(planBuilt, {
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

const saasCap = capabilityConfigForVertical('saas');
const petCap = capabilityConfigForVertical('pet', { sizingListed: true });

describe('capability question: cross-type product capability', () => {
  it('dentist booking + online store selling: both halves from records', () => {
    const { reply, execution } = runTyped(
      'Can BurFlow book appointments for a dentist and also sell products for an online store?',
      homepage, saasCap);
    expect(reply.text).toContain('appointment request');
    expect(reply.text).toContain('sell products');
    expect(reply.text).not.toMatch(/cannot confirm|not something this business offers/);
    expect(execution.results.some(
      (r) => r.kind === 'booking-request')).toBe(false);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(reply.verification.ok).toBe(true);
  });

  it('generalises: restaurant reservations + fashion store', () => {
    const { reply } = runTyped(
      'Can BurFlow handle table reservations for a restaurant and also sell clothes for a fashion store?',
      homepage, saasCap);
    expect(reply.text).toContain('table reservation');
    expect(reply.text).toContain('sell products');
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
  });

  it('support frame: does it support booking appointments', () => {
    const { reply } = runTyped(
      'Does BurFlow support booking appointments?', homepage, saasCap);
    expect(reply.text).toContain('appointment request');
    expect(reply.text).not.toMatch(/not something this business offers/);
  });

  it('no overlapping feature record: honest not-listed, no invention', () => {
    const bare = homepage.filter((r) => r.kind !== 'feature');
    const { reply } = runTyped(
      'Can BurFlow book appointments for a dentist?', bare, saasCap);
    expect(reply.text).toContain('not listed');
    expect(reply.text).not.toMatch(/appointment request in chat/);
  });

  it('own booking still capability-gated / demo intake untouched', () => {
    const own = runTyped('Can I book an appointment?', homepage, saasCap);
    expect(own.reply.text).toContain(
      'Bookings or appointments are not something this business offers.');
    const demo = runTyped('Book a demo', homepage, saasCap);
    expect(demo.reply.text).toContain('demo request');
    expect(demo.reply.text).toContain('not confirmed yet');
  });
});

describe('superlative plan + includes facet', () => {
  it('cheapest plan + include: Free $0 with listed inclusions', () => {
    const { reply } = runTyped(
      'What is your cheapest plan and what does it include?',
      homepage, saasCap);
    expect(reply.text).toContain('Free — $0/month.');
    expect(reply.text).toContain('Includes: AI sales agent, Dashboard.');
    expect(reply.text).not.toMatch(/cannot confirm/);
    expect(reply.verification.ok).toBe(true);
  });

  it('cheapest paid plan + include: Starter $29, Free never wins', () => {
    const { reply } = runTyped(
      'What is your cheapest paid plan and what does it include?',
      homepage, saasCap);
    expect(reply.text).toContain('Starter — $29/month.');
    expect(reply.text).toContain('Includes: AI sales agent, Dashboard.');
    expect(reply.text).not.toContain('Free — $0');
  });

  it('includes-first phrasing: what does the cheapest plan include', () => {
    const { reply } = runTyped(
      'What does the cheapest plan include?', homepage, saasCap);
    expect(reply.text).toContain('Free — $0/month.');
    expect(reply.text).toContain('Includes:');
  });

  it('named plan include: ladder with listed inclusions', () => {
    const { reply } = runTyped(
      'What does the Starter plan include?', homepage, saasCap);
    expect(reply.text).toContain('Starter $29/month.');
    expect(reply.text).toContain('Includes: AI sales agent, Dashboard.');
    expect(reply.verification.ok).toBe(true);
  });
});

describe('shipping destination scope', () => {
  it('UK compound: destination not-listed, scope kept, no tail', () => {
    const { reply } = runTyped(
      'Do you ship to the UK, and is shipping free there?',
      store, petCap);
    expect(reply.text).toContain(
      'Shipping to the UK is not listed here.');
    expect(reply.text).toContain('Free shipping Australia-wide.');
    expect(reply.text).not.toMatch(/cannot confirm|free shipping to/i);
    expect(reply.segments.some((s) => s.kind === 'handoff-team')).toBe(false);
    expect(reply.verification.ok).toBe(true);
  });

  it('generalises: Canada, United Kingdom, worldwide', () => {
    const canada = runTyped(
      'Do you deliver to Canada? Is delivery free there?', store, petCap);
    expect(canada.reply.text).toContain(
      'Shipping to Canada is not listed here.');
    const uk = runTyped('Is shipping free to the United Kingdom?',
      store, petCap);
    expect(uk.reply.text).toContain(
      'Shipping to the United Kingdom is not listed here.');
    const world = runTyped('Do you ship worldwide?', store, petCap);
    expect(world.reply.text).toContain('not listed here');
    expect(world.reply.text).toContain('Free shipping Australia-wide.');
  });

  it('in-scope destination and bare free-shipping ask unchanged', () => {
    const au = runTyped(
      'Do you deliver to Australia? Is delivery free there?',
      store, petCap);
    expect(au.reply.text).toContain('Free shipping Australia-wide.');
    expect(au.reply.text).not.toContain('not listed');
    const bare = runTyped('Is shipping free?', store, petCap);
    expect(bare.reply.text).toContain('Free shipping Australia-wide.');
    expect(bare.reply.text).not.toContain('not listed');
  });
});
