/**
 * Group A intent/feature routing root-cause fixes (2027-01-02).
 * Live hunt 23:53 + ship-271 probes: visitor-journey page/time
 * phrasing declined while cart/bought passed; "track visitors who
 * add to cart and buy" misread as order/not-listed; cheapest
 * service ignored the free Discovery Call (US$150 stated).
 * Typed/shadow path only — legacy answer always stands, paisa 0.
 */
import { describe, expect, it, vi } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  FeatureRecord, PlanRecord, ServiceRecord, TypedRecord,
} from '@conversation-engine/saas-core';
import {
  executePlan, extractTypedRecords, renderExecution,
} from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan, runTypedShadowTurn,
} from '../services/typed-shadow';

const TENANT = 'fixture-tenant-groupa';
const NOW = '2027-01-02T00:00:00.000Z';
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

function service(
  id: string, title: string, cents: number | null,
): ServiceRecord {
  return {
    ...base(id, title), kind: 'service',
    serviceId: title.toLowerCase(),
    options: [{
      optionId: `${id}-opt`, label: title, priceCents: cents,
      currency: cents === null ? null : 'USD', priceBasis: 'fixed',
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

function plan(id: string, title: string, cents: number): PlanRecord {
  return {
    ...base(id, title), kind: 'plan', planId: title.toLowerCase(),
    options: [{
      optionId: `${id}-m`, period: 'monthly', priceCents: cents,
      currency: 'USD', caveat: null,
    }],
    features: ['AI sales agent', 'Dashboard'],
    trialDays: null, seatsIncluded: null, perSeat: false,
  };
}
const homepagePlans: PlanRecord[] = [
  plan('plan-free', 'Free', 0),
  plan('plan-starter', 'Starter', 2900),
  plan('plan-pro', 'Pro', 4900),
  plan('plan-advanced', 'Advanced', 9900),
];

function renderedText(message: string, records: TypedRecord[]): string {
  const typedPlan = buildDeterministicTypedPlan({ message, records });
  const execution = executePlan(typedPlan, records, {
    tenantId: TENANT, now: NOW,
  });
  const rendered = renderExecution(execution, {
    language: typedPlan.language,
  });
  expect(rendered.verification.ok).toBe(true);
  return rendered.segments.map((s) => s.text).join('\n');
}

describe('visitor-journey feature facet routing (issue 1)', () => {
  it('exact live RU phrasing binds feature records', () => {
    const p = buildDeterministicTypedPlan({
      message: 'visitor kis page se kis page gaya aur kitni dair ruka',
      records: [visitorFeature, analyticsFeature],
    });
    expect(p.subrequests[0].intent).toBe('features');
    expect(p.subrequests[0].candidateIds).toHaveLength(2);
  });

  it('page/time facet without the word visitor still binds', () => {
    const p = buildDeterministicTypedPlan({
      message: 'kis page se kis page gaya aur kitni dair ruka, dikhta hai?',
      records: [visitorFeature, analyticsFeature],
    });
    expect(p.subrequests[0].intent).toBe('features');
    expect(p.subrequests[0].candidateIds).toHaveLength(2);
  });

  it('"track visitors who add to cart and buy" is a feature ask, not order', () => {
    const text = renderedText(
      'Can you track visitors who add to cart and buy?',
      [visitorFeature, analyticsFeature],
    );
    expect(text).toMatch(/add-to-cart/);
    expect(text).toMatch(/aggregate only/);
    expect(text).not.toMatch(/not listed/i);
  });

  it('specific signal facet never substitutes plan records', () => {
    // Homepage today: plans exist, feature records not yet entered.
    // A plan-features listing does not state page journeys/dwell,
    // so binding plans would present a partial as the answer.
    const p = buildDeterministicTypedPlan({
      message: 'visitor kis page se kis page gaya aur kitni dair ruka',
      records: homepagePlans,
    });
    expect(p.subrequests.every(
      (s) => s.intent !== 'features'
        || s.candidateIds.length === 0)).toBe(true);
  });

  it('generic features ask may still bind plan features', () => {
    const p = buildDeterministicTypedPlan({
      message: 'What features do you offer?',
      records: homepagePlans,
    });
    expect(p.subrequests[0].intent).toBe('features');
    expect(p.subrequests[0].candidateIds).toHaveLength(4);
  });

  it('labelled Feature blocks mint the homepage visitor records', () => {
    const r = extractTypedRecords([
      'Feature: Visitor signals',
      'Statement: Visitor signals in the dashboard include visitor '
        + 'counts, page journeys, dwell time, add-to-cart actions '
        + 'and purchases (bought), in aggregate only.',
      '',
      'Feature: Analytics dashboard',
      'Statement: Analytics dashboard: time on page, entry pages, '
        + 'exit pages and top journeys. Visitor behaviour is '
        + 'aggregate only, with no per-visitor records or replay.',
    ].join('\n'), { tenantId: TENANT, observedAt: NOW });
    expect(r.features.map((f) => f.title).sort())
      .toEqual(['Analytics dashboard', 'Visitor signals']);
    expect(r.features[0].statement).toMatch(/aggregate only/);
  });
});

describe('cheapest-service selection incl. free (issue 5/12)', () => {
  it('services listing still lists every service with prices (issue 12 holds)', () => {
    const text = renderedText(
      'Aap konsi consulting services dete hain? List bata dein',
      consultantServices,
    );
    for (const title of [
      'Strategy Consultation', 'Discovery Call', 'Marketing Audit',
      'Operations Review', 'Monthly Advisory',
    ]) expect(text).toContain(title);
    expect(text).toMatch(/Discovery Call: (free|muft)/i);
  });

  it('cheapest service selects the free Discovery Call, not US$150', () => {
    const p = buildDeterministicTypedPlan({
      message: 'What is your cheapest service?',
      records: consultantServices,
    });
    expect(p.subrequests[0].intent).toBe('compare');
    const text = renderedText(
      'What is your cheapest service?', consultantServices);
    expect(text).toMatch(/Discovery Call/);
    expect(text).toMatch(/free/i);
    expect(text).not.toMatch(/Strategy Consultation/);
    expect(text).not.toMatch(/150/);
  });

  it('roman-urdu cheapest service selects the free call', () => {
    const text = renderedText(
      'Sab se sasti service konsi hai?', consultantServices);
    expect(text).toMatch(/Discovery Call/);
    expect(text).not.toMatch(/Strategy Consultation/);
  });

  it('unpriced service never wins cheapest and marks partial', () => {
    const records = [
      ...consultantServices,
      service('svc-quote', 'Custom Engagement', null),
    ];
    const p = buildDeterministicTypedPlan({
      message: 'What is your cheapest service?', records,
    });
    const execution = executePlan(p, records, {
      tenantId: TENANT, now: NOW,
    });
    const listing = execution.results.find((r) => r.kind === 'listing');
    expect(listing?.kind).toBe('listing');
    if (listing?.kind === 'listing') {
      expect(listing.entries.map((e) => e.title))
        .toEqual(['Discovery Call']);
      expect(listing.partial).toBe(true);
    }
  });

  it('shadow: legacy cheapest US$150 beside typed free = legacy-wrong', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'What is your cheapest service?',
      legacyAnswer: 'Our cheapest service is Strategy Consultation at US$150.',
      tenantId: TENANT, capability: servicesCap,
      records: consultantServices as TypedRecord[], log,
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    expect(log.mock.calls[0][0].typedAmounts)
      .toEqual([{ cents: 0, currency: 'USD' }]);
  });

  it('shadow: legacy naming the free call = match, not missing-amount', async () => {
    const r = await runTypedShadowTurn({
      message: 'What is your cheapest service?',
      legacyAnswer: 'The Discovery Call is free.',
      tenantId: TENANT, capability: servicesCap,
      records: consultantServices as TypedRecord[],
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('match');
  });

  it('visitor journey shadow vs legacy decline stays legacy-wrong', async () => {
    const r = await runTypedShadowTurn({
      message: 'visitor kis page se kis page gaya aur kitni dair ruka',
      legacyAnswer: 'Ye detail yahan listed nahi hai.',
      tenantId: TENANT, capability: saasCap,
      records: [visitorFeature, analyticsFeature] as TypedRecord[],
      env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' }, now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
  });
});
