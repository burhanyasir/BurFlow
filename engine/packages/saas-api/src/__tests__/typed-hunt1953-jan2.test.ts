/**
 * Hourly hunt 19:53 PKT 2027-01-02 typed-path shapes (specs:
 * golden-case-specs-1953-2027-01-02.md). Class fixes, no
 * phrase patches:
 * 1. Multi-business one account + language count/Roman Urdu:
 *    capability-question class gains language and
 *    multi-business facet shapes (account/workspace beside two
 *    business types; a language word), each binding only
 *    feature records overlapping that concept. No record =
 *    honest not-listed, never an invented capability/count.
 * 2. Most-expensive plan + includes: mirror of cheapest —
 *    Advanced $99 with listed inclusions only.
 * 3. 8kg sizing + vest/mat basket: a quantity-bearing second
 *    mention is its own basket line; the sizing-subject
 *    mention mints no price line; the measurement statement
 *    is sizing context (weight is never a quantity); a
 *    price-class group absorbs into a price line, never into
 *    the sizing span. Size stays honest not-listed + chest
 *    measurement ask (sizing chart unpublished).
 * 4. Canada shipping: destination outside listed scope stated
 *    not-listed beside the Australia-wide scope line.
 * 5. Cheapest under a budget: visitor-stated bound ranks
 *    listed prices; nothing meeting it is stated explicitly
 *    before the nearest lowest complete tie, with cards.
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

const TENANT = 'fixture-hunt1953';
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
const product = (
  id: string, title: string, cents: number, extra = {},
): TypedRecord => ({
  ...base(id, title), kind: 'product', productId: title.toLowerCase(),
  options: [{
    optionId: `${id}-single`, form: 'single', units: 1, variant: null,
    priceCents: cents, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock', imageUrl: null,
  buyUrl: null, description: null, ...extra,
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

const homepage: TypedRecord[] = [
  plan('plan-free', 'Free', 0), plan('plan-starter', 'Starter', 2900),
  plan('plan-pro', 'Pro', 4900), plan('plan-advanced', 'Advanced', 9900),
  feature('feat-languages', 'Languages',
    'BurFlow supports 26 languages plus Roman Urdu — 27 options in the language selector, Roman Urdu included.'),
  feature('feat-multi', 'Multiple workspaces',
    'One account can manage multiple workspaces with role-based access for your team, one workspace per business. Each workspace follows its business type, so a restaurant and a clothing shop each get their own agent behaviour under the one account.'),
];
const store: TypedRecord[] = [
  product('vest', 'Dog Cooling Vest', 5995,
    { buyUrl: 'https://wagbreeze.store/products/dog-cooling-vest' }),
  product('mat-xl', 'XL Pet Cooling Mat', 6495),
  product('bandana', 'Cooling Bandana 2-Pack', 2495),
  product('paw', 'Dog Paw Cleaner', 2495),
  product('roller', 'Pet Hair Roller', 2495),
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

describe('hunt 19:53: multi-business + languages capability', () => {
  it('restaurant + clothing shop, one account: both halves, no handoff', () => {
    const { reply } = runTyped(
      'We run a restaurant and a clothing shop. Can one BurFlow account handle both?',
      homepage, saasCap);
    expect(reply.text).toContain('multiple workspaces');
    expect(reply.text).toContain('one workspace per business');
    expect(reply.text).toContain('restaurant');
    expect(reply.text).toContain('clothing shop');
    expect(reply.text).not.toMatch(/cannot confirm|Leave your contact/);
    expect(reply.verification.ok).toBe(true);
  });

  it('generalises: clinic + gym, one account', () => {
    const { reply } = runTyped(
      'We have a clinic and a gym. Can one account handle both businesses?',
      homepage, saasCap);
    expect(reply.text).toContain('multiple workspaces');
    expect(reply.text).not.toMatch(/cannot confirm/);
  });

  it('no multi-business record: honest not-listed, never invented', () => {
    const bare = homepage.filter((r) => r.id !== 'feat-multi');
    const { reply } = runTyped(
      'We run a restaurant and a clothing shop. Can one BurFlow account handle both?',
      bare, saasCap);
    expect(reply.text).toContain('not listed');
    expect(reply.text).not.toMatch(/multiple workspaces/);
  });

  it('languages: 26 + Roman Urdu, no Hindi, no contradictory tail', () => {
    const { reply } = runTyped(
      'How many languages do you support, and does it include Roman Urdu?',
      homepage, saasCap);
    expect(reply.text).toContain('26 languages');
    expect(reply.text).toContain('Roman Urdu included');
    expect(reply.text).not.toMatch(/Hindi|not in listed|cannot confirm/);
    expect(reply.verification.ok).toBe(true);
  });

  it('no language record: honest not-listed, no invented count', () => {
    const bare = homepage.filter((r) => r.id !== 'feat-languages');
    const { reply } = runTyped(
      'How many languages do you support, and does it include Roman Urdu?',
      bare, saasCap);
    expect(reply.text).toContain('not listed');
    expect(reply.text).not.toMatch(/26 languages|Hindi/);
  });
});

describe('hunt 19:53: most-expensive plan + includes', () => {
  it('Advanced $99 with listed inclusions only', () => {
    const { reply } = runTyped(
      'What is your most expensive plan and what does it include?',
      homepage, saasCap);
    expect(reply.text).toContain('Advanced — $99/month.');
    expect(reply.text).toContain('Includes: AI sales agent, Dashboard.');
    expect(reply.text).not.toMatch(/confirm with the team|cannot confirm/);
    expect(reply.verification.ok).toBe(true);
  });
});

describe('hunt 19:53: sizing facet + basket total', () => {
  it('8kg size honest + vest/mat total A$124.90, no bandana card', () => {
    const { reply } = runTyped(
      'My dog is 8kg. Which cooling vest size should I get, and what is the total for one vest plus one cooling mat?',
      store, petCap);
    expect(reply.text).toContain('cannot confirm a size');
    expect(reply.text).toContain('chest measurement');
    expect(reply.text).toContain('A$59.95');
    expect(reply.text).toContain('A$64.95');
    expect(reply.text).toContain('Basket total: A$124.90');
    expect(reply.text).not.toMatch(/Bandana|Leave your contact|Medium/);
    const cards = reply.segments.flatMap((s) => s.cards ?? []);
    expect(cards.map((c) => c.title).sort()).toEqual(
      ['Dog Cooling Vest', 'XL Pet Cooling Mat']);
    expect(reply.verification.ok).toBe(true);
  });

  it('12kg variant: weight never a quantity, total still exact', () => {
    const { reply } = runTyped(
      'My dog is 12kg. Which cooling vest size should I get, and what is the total for one vest plus one cooling mat?',
      store, petCap);
    expect(reply.text).toContain('Basket total: A$124.90');
    expect(reply.text).not.toMatch(/Leave your contact/);
  });
});

describe('hunt 19:53: shipping destination scope', () => {
  it('Canada: not listed + Australia-wide scope, no worldwide claim', () => {
    const { reply } = runTyped(
      'Do you ship to Canada, and is shipping free there?',
      store, petCap);
    expect(reply.text).toContain('Shipping to Canada is not listed here.');
    expect(reply.text).toContain('Free shipping Australia-wide.');
    expect(reply.text).not.toMatch(/worldwide|free shipping to Canada/i);
    expect(reply.verification.ok).toBe(true);
  });
});

describe('hunt 19:53: cheapest under a visitor budget', () => {
  it('under A$20: explicit none + complete A$24.95 tie + cards', () => {
    const { reply } = runTyped(
      'Show me your cheapest product under A$20', store, petCap);
    expect(reply.text).toContain('Nothing listed under A$20');
    expect(reply.text).toContain('Cooling Bandana 2-Pack');
    expect(reply.text).toContain('Dog Paw Cleaner');
    expect(reply.text).toContain('Pet Hair Roller');
    expect(reply.text).not.toMatch(/cannot confirm/);
    const cards = reply.segments.flatMap((s) => s.cards ?? []);
    expect(cards.map((c) => c.title).sort()).toEqual([
      'Cooling Bandana 2-Pack', 'Dog Paw Cleaner', 'Pet Hair Roller',
    ]);
    expect(reply.verification.ok).toBe(true);
  });

  it('under A$30: tie meets the bound, no none line', () => {
    const { reply } = runTyped(
      'Show me your cheapest product under A$30', store, petCap);
    expect(reply.text).not.toContain('Nothing listed');
    expect(reply.text).toContain('Dog Paw Cleaner');
    expect(reply.text).toContain('A$24.95');
    expect(reply.verification.ok).toBe(true);
  });

  it('within A$24.95 inclusive bound meets the tie', () => {
    const { reply } = runTyped(
      'Cheapest product within A$24.95?', store, petCap);
    expect(reply.text).not.toContain('Nothing listed');
    expect(reply.text).toContain('Pet Hair Roller');
  });
});
