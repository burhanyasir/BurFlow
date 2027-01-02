/**
 * Typed shadow listing/feature kind-binding (Phase 4, 2027-01-01).
 * The two 21:53 hunt declines: consultant services list and
 * homepage visitor journey/dwell. Deterministic planner binds the
 * kind set over the whole span; shadow classification reads a
 * verified typed listing beside a legacy decline as legacy-wrong.
 * Legacy answer always stands; fixture records only, paisa 0.
 */
import { describe, expect, it, vi } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  FeatureRecord, ProductRecord, ServiceRecord, TypedRecord,
} from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan, runTypedShadowTurn,
} from '../services/typed-shadow';

const TENANT = 'fixture-tenant-listing';
const NOW = '2027-01-01T00:00:00.000Z';
const servicesCap = capabilityConfigForVertical('services');
const saasCap = capabilityConfigForVertical('saas');

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title,
    sourceUrl: `https://fixture.example/${id}`,
    sourceHash: 'fixture-hash', sourceKind: 'page-text' as const,
    observedAt: NOW, validUntil: null, confidence: 0.9,
    ownerApproved: false, status: 'active' as const,
  };
}

function service(id: string, title: string, cents: number): ServiceRecord {
  return {
    ...base(id, title), kind: 'service',
    serviceId: title.toLowerCase(),
    options: [{
      optionId: `${id}-opt`, label: title, priceCents: cents,
      currency: 'USD', priceBasis: 'fixed',
    }],
    durationMinutes: null, bookingOptionId: null, description: null,
  };
}

const consultantServices: ServiceRecord[] = [
  service('svc-strategy', 'Strategy Consultation', 15000),
  service('svc-discovery', 'Discovery Call', 0),
  service('svc-marketing', 'Marketing Audit', 49900),
  service('svc-ops', 'Operations Review', 89900),
  service('svc-advisory', 'Monthly Advisory', 120000),
];

const visitorFeature: FeatureRecord = {
  ...base('feat-visitor', 'Visitor signals'), kind: 'feature',
  featureId: 'visitor signals',
  statement: 'Visitor signals in the dashboard include visitor '
    + 'counts, page journeys, dwell time, add-to-cart actions '
    + 'and purchases (bought), in aggregate only.',
};
const analyticsFeature: FeatureRecord = {
  ...base('feat-analytics', 'Analytics dashboard'), kind: 'feature',
  featureId: 'analytics dashboard',
  statement: 'Analytics dashboard: time on page, entry pages, '
    + 'exit pages and top journeys. Visitor behaviour is '
    + 'aggregate only, with no per-visitor records or replay.',
};

describe('deterministic planner kind-binding', () => {
  it('consultant services list binds all services, whole span, roman-urdu', () => {
    const plan = buildDeterministicTypedPlan({
      message: 'Aap konsi consulting services dete hain? List bata dein',
      records: consultantServices,
    });
    expect(plan.language).toBe('roman-urdu');
    expect(plan.subrequests).toHaveLength(1);
    expect(plan.subrequests[0].intent).toBe('general-info');
    expect(plan.subrequests[0].candidateIds).toHaveLength(5);
    expect(plan.unresolvedSpans).toEqual([]);
  });

  it('chip "View services" binds the same set (chip/typed parity)', () => {
    const plan = buildDeterministicTypedPlan({
      message: 'View services', records: consultantServices,
    });
    expect(plan.subrequests[0].intent).toBe('general-info');
    expect(plan.subrequests[0].candidateIds).toHaveLength(5);
  });

  it('homepage visitor journey/dwell binds feature records', () => {
    const plan = buildDeterministicTypedPlan({
      message: 'Owner ko visitor kis page se kis page gaya aur '
        + 'kitni dair ruka, ye dikhta hai?',
      records: [visitorFeature, analyticsFeature],
    });
    expect(plan.language).toBe('roman-urdu');
    expect(plan.subrequests).toHaveLength(1);
    expect(plan.subrequests[0].intent).toBe('features');
    expect(plan.subrequests[0].candidateIds).toHaveLength(2);
    expect(plan.unresolvedSpans).toEqual([]);
  });

  it('add-to-cart/bought ask binds feature records', () => {
    const plan = buildDeterministicTypedPlan({
      message: 'Owner ko kitne visitors aaye, add-to-cart kiya '
        + 'aur bought bhi dikhta hai?',
      records: [visitorFeature],
    });
    expect(plan.subrequests[0].intent).toBe('features');
    expect(plan.subrequests[0].candidateIds).toEqual(['feat-visitor']);
  });

  it('compound guard: services + shipping does not swallow the policy facet', () => {
    const plan = buildDeterministicTypedPlan({
      message: 'Services list aur shipping bata dein',
      records: consultantServices,
    });
    // Compound: services listing AND shipping policy facet both
    // bind (jan2 facet batch) — neither half swallows the other.
    expect(plan.subrequests.some((s) => s.intent === 'policy'
      && s.policyTopic === 'shipping')).toBe(true);
    expect(plan.subrequests.some(
      (s) => s.intent === 'general-info')).toBe(true);
  });
});

describe('bare basket phrasing (golden basket-2vest-2mat-bare-ru)', () => {
  it('shared modifier binds both lines: 2 vest + 2 mat = A$229.85 typed', async () => {
    const product = (
      id: string, title: string,
      options: ProductRecord['options'],
    ): ProductRecord => ({
      ...base(id, title), kind: 'product',
      productId: title.toLowerCase(), options,
      compareAtCents: null, availability: 'in-stock',
      imageUrl: null, buyUrl: null, description: null,
    });
    const records: TypedRecord[] = [
      product('rec-vest', 'Dog Cooling Vest', [
        {
          optionId: 'v1', form: 'single', units: 1, variant: null,
          priceCents: 5995, currency: 'AUD', compareAtCents: null,
          availability: 'in-stock',
        },
        {
          optionId: 'v2', form: 'pack2', units: 2, variant: null,
          priceCents: 9995, currency: 'AUD', compareAtCents: null,
          availability: 'in-stock',
        },
      ]),
      product('rec-mat', 'Cooling Mat', [{
        optionId: 'm1', form: 'single', units: 1, variant: null,
        priceCents: 6495, currency: 'AUD', compareAtCents: null,
        availability: 'in-stock',
      }]),
    ];
    const plan = buildDeterministicTypedPlan({
      message: '2 cooling vest aur 2 cooling mat', records,
    });
    expect(plan.subrequests).toHaveLength(2);
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: '2 cooling vest aur 2 cooling mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT,
      capability: capabilityConfigForVertical('pet'),
      records, log,
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    expect(log.mock.calls[0][0].typedTotal)
      .toEqual({ cents: 22985, currency: 'AUD' });
  });
});

describe('shadow classification for listing/feature', () => {
  it('services list: typed listing vs legacy decline = legacy-wrong', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'Aap konsi consulting services dete hain? List bata dein',
      legacyAnswer: 'Options ki tafseel yahan listed nahi hai.',
      tenantId: TENANT, capability: servicesCap,
      records: consultantServices as TypedRecord[], log,
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    const rec = log.mock.calls[0][0];
    expect(rec.basis).toBe('typed-listing-legacy-decline');
    expect(rec.resultKinds).toEqual(['listing']);
    expect(rec.renderedVerificationOk).toBe(true);
    expect(rec.typedAmounts).toHaveLength(5);
  });

  it('visitor journey: typed features vs legacy decline = legacy-wrong', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'Owner ko visitor kis page se kis page gaya aur '
        + 'kitni dair ruka, ye dikhta hai?',
      legacyAnswer: 'Visitor page/time detail yahan listed nahi hai, '
        + 'main wada nahi kar sakta.',
      tenantId: TENANT, capability: saasCap,
      records: [visitorFeature, analyticsFeature] as TypedRecord[],
      log, env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    const rec = log.mock.calls[0][0];
    expect(rec.basis).toBe('typed-listing-legacy-decline');
    expect(rec.resultKinds).toEqual(['listing']);
    expect(rec.renderedVerificationOk).toBe(true);
  });

  it('services list: legacy stating every amount = match', async () => {
    const r = await runTypedShadowTurn({
      message: 'What services do you offer? List them',
      legacyAnswer: 'Strategy Consultation $150, Discovery Call $0, '
        + 'Marketing Audit $499, Operations Review $899, '
        + 'Monthly Advisory $1200.',
      tenantId: TENANT, capability: servicesCap,
      records: consultantServices as TypedRecord[],
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('match');
  });
});
