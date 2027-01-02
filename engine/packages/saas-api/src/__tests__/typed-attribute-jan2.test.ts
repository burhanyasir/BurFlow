/**
 * Attribute yes/no binding (hunt 21:53 PKT 2027-01-02).
 *
 * Live fail: a WagBreeze visitor asked whether the cooling
 * vest is waterproof / can the dog swim in it; legacy answered
 * with the Hammock & Waterproof Seat Cover line + the vest
 * price — another product's attribute substituted, no direct
 * answer bound to the named product. Root: typed had no
 * attribute intent class at all (vest bound as price, the
 * attribute words tailed as an unresolved handoff, canary
 * fell back to legacy), and legacy grounds attribute claims
 * against tenant-wide knowledge text, not the named record.
 *
 * Class fix: intent 'attribute' binds the named product/
 * service; the executor verdicts per concept from THAT
 * record's own title/description only — stated (quoted
 * verbatim) or honest not-stated. Fixtures only, paisa 0,
 * checkout/WagBreeze store untouched.
 */
import { describe, expect, it } from 'vitest';
import {
  capabilityConfigForVertical, type CapabilityConfig,
} from '@conversation-engine/core-types';
import {
  buildCandidateSupply, executePlan, renderExecution,
  validateTypedPlan, type TypedRecord,
} from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan, TYPED_SERVABLE_SEGMENT_KINDS,
} from '../services/typed-shadow';

const TENANT = 'fixture-attribute';
const NOW = '2027-01-02T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title, sourceUrl: null,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}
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

// Live-shaped WagBreeze set: the vest record states no
// waterproof fact; the seat cover title carries "Waterproof"
// — the substitution source in the live fail.
const store: TypedRecord[] = [
  product('vest', 'Dog Cooling Vest', 5995, {
    buyUrl: 'https://wagbreeze.store/products/dog-cooling-vest',
    description: 'Evaporative cooling vest for hot days. '
      + 'Soak in cool water, wring out, and wear.',
  }),
  product('hammock', 'Dog Car Hammock & Waterproof Seat Cover', 7995),
  product('mat', 'XL Pet Cooling Mat', 6495, {
    description: 'Gel cooling mat. The cover is machine-washable. '
      + 'Not chew-proof — supervise chewing dogs.',
  }),
  product('bandana', 'Cooling Bandana 2-Pack', 2495),
  policy('pol-ship', 'shipping',
    'Free shipping Australia-wide. Dispatch 1-3 business days.', {
      freeShipping: true, shippingScope: 'Australia-wide',
      dispatchDays: [1, 3],
    }),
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

const petCap = capabilityConfigForVertical('pet', { sizingListed: true });

describe('attribute binding: vest waterproof live shape', () => {
  it('waterproof + swim: honest not-stated for the vest, no seat-cover substitution, no price dump', () => {
    const { plan, reply } = runTyped(
      'Is the cooling vest waterproof? Can my dog swim in it?',
      store, petCap);
    expect(plan.subrequests.map((s) => s.intent)).toEqual(['attribute']);
    expect(reply.segments.map((s) => s.kind)).toEqual(['attribute']);
    expect(reply.text).toContain('Dog Cooling Vest');
    expect(reply.text).toContain("doesn't say whether it's waterproof");
    expect(reply.text).toContain('suitable for swimming');
    expect(reply.text).not.toMatch(/Seat Cover|Hammock/);
    expect(reply.text).not.toMatch(/59\.95|A\$/);
    expect(reply.text).not.toMatch(/cannot confirm “|Leave your contact/);
    expect(reply.verification.ok).toBe(true);
  });

  it('attribute segment is canary-servable (legacy substitution cannot stand)', () => {
    expect(TYPED_SERVABLE_SEGMENT_KINDS.has('attribute')).toBe(true);
  });

  it('Roman Urdu shape binds the same way', () => {
    const { reply } = runTyped(
      'kya cooling vest waterproof hai?', store, petCap);
    expect(reply.text).toContain('Dog Cooling Vest');
    expect(reply.text).toContain('nahi likha');
    expect(reply.text).not.toMatch(/Seat Cover|59\.95/);
    expect(reply.verification.ok).toBe(true);
  });
});

describe('attribute binding: stated facts quote the named record', () => {
  it('washable mat: stated sentence quoted, bound to the mat', () => {
    const { reply } = runTyped(
      'Is the cooling mat washable?', store, petCap);
    expect(reply.text).toContain('XL Pet Cooling Mat');
    expect(reply.text).toContain('machine-washable');
    expect(reply.text).not.toMatch(/doesn't say/);
    expect(reply.verification.ok).toBe(true);
  });

  it('chew-proof mat: negated statement renders its negation, never a yes', () => {
    const { reply } = runTyped(
      'Is the cooling mat chew-proof?', store, petCap);
    expect(reply.text).toContain('Not chew-proof');
    expect(reply.text).not.toMatch(/doesn't say/);
    expect(reply.verification.ok).toBe(true);
  });

  it('title-stated attribute answers for that product itself', () => {
    const { reply } = runTyped(
      'Is the seat cover waterproof?', store, petCap);
    expect(reply.text).toContain('Waterproof Seat Cover');
    expect(reply.text).not.toMatch(/doesn't say/);
    expect(reply.verification.ok).toBe(true);
  });
});

describe('attribute binding: honest unknown + compound', () => {
  it('unknown attribute on a stated product: not-stated, nothing invented', () => {
    const { reply } = runTyped(
      'Is the cooling bandana chew-proof?', store, petCap);
    expect(reply.text).toContain('Cooling Bandana');
    expect(reply.text).toContain("doesn't say whether it's chew-proof");
    expect(reply.text).not.toMatch(/24\.95|A\$/);
    expect(reply.verification.ok).toBe(true);
  });

  it('compound attribute + shipping: both halves answer', () => {
    const { reply } = runTyped(
      'Is the cooling vest waterproof and is shipping free?',
      store, petCap);
    expect(reply.text).toContain("doesn't say whether it's waterproof");
    expect(reply.text).toMatch(/Free shipping/);
    expect(reply.text).not.toMatch(/Seat Cover|59\.95/);
    expect(reply.verification.ok).toBe(true);
  });

  it('bare shared head noun clarifies instead of guessing a product', () => {
    const twoMats: TypedRecord[] = [
      ...store,
      product('litter-mat', 'Cat Litter Mat', 3495),
    ];
    const { reply } = runTyped('Is the mat washable?', twoMats, petCap);
    expect(reply.text).toMatch(/Which one do you mean/);
    expect(reply.text).not.toMatch(/machine-washable/);
    expect(reply.verification.ok).toBe(true);
  });

  it('price ask about a waterproof-titled product stays a price ask', () => {
    const { plan, reply } = runTyped(
      'What is the price of the waterproof seat cover?',
      store, petCap);
    expect(plan.subrequests.map((s) => s.intent)).not.toContain('attribute');
    expect(reply.text).toContain('79.95');
    expect(reply.verification.ok).toBe(true);
  });
});
