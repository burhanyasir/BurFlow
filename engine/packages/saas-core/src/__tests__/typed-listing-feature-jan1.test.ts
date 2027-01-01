/**
 * Typed listing/feature slice (Phase 4, 2027-01-01) — diagnosis
 * 21:53 hunt failures: consultant services list declined,
 * homepage visitor page-journey/dwell declined. Listing/features
 * execute over typed records (service/product/feature/plan) with
 * ledger claims; feature statements render verbatim with their
 * qualifiers; conflict/low-confidence records exclude whole and
 * mark the list partial. Shadow-only, legacy untouched.
 */
import { describe, expect, it } from 'vitest';
import {
  FeatureRecord, PlanRecord, ProductRecord, ServiceRecord,
  TypedRecord, flattenTypedRecord, regroupTypedRows,
  validateTypedRecord,
} from '../catalogue/typed-records';
import {
  ListingResult, NonAnswerResult, executePlan,
} from '../catalogue/typed-executor';
import { renderExecution } from '../catalogue/typed-renderer';
import { extractTypedRecords } from '../catalogue/typed-extractors';
import type { PlanSubrequest, TypedPlan } from '../catalogue/typed-plan';

const TENANT = 'tenant-fixture-listing';
const NOW = '2027-01-01T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title,
    sourceUrl: `https://fixture.example/${id}`,
    sourceHash: 'hash', sourceKind: 'page-text' as const,
    observedAt: NOW, validUntil: null, confidence: 0.9,
    ownerApproved: false, status: 'active' as const,
  };
}

function service(
  id: string, title: string, cents: number | null,
  basis: ServiceRecord['options'][number]['priceBasis'] = 'fixed',
): ServiceRecord {
  return {
    ...base(id, title), kind: 'service',
    serviceId: title.toLowerCase(),
    options: [{
      optionId: `${id}-opt`, label: title,
      priceCents: cents, currency: cents === null ? null : 'USD',
      priceBasis: basis,
    }],
    durationMinutes: null, bookingOptionId: null, description: null,
  };
}

// Live consultant shape (diagnosis-2153): five priced services.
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

const vest: ProductRecord = {
  ...base('rec-vest', 'Dog Cooling Vest'), kind: 'product',
  productId: 'dog cooling vest',
  options: [
    {
      optionId: 'vest-single', form: 'single', units: 1, variant: null,
      priceCents: 5995, currency: 'AUD', compareAtCents: null,
      availability: 'in-stock',
    },
    {
      optionId: 'vest-pack2', form: 'pack2', units: 2, variant: null,
      priceCents: 9995, currency: 'AUD', compareAtCents: null,
      availability: 'in-stock',
    },
  ],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: 'https://fixture.example/vest.jpg',
  buyUrl: 'https://fixture.example/vest', description: null,
};

const proPlan: PlanRecord = {
  ...base('rec-pro', 'Pro'), kind: 'plan', planId: 'pro',
  options: [{
    optionId: 'pro-m', period: 'monthly', priceCents: 4900,
    currency: 'USD', caveat: null,
  }],
  features: ['Advanced analytics', 'Visitor tracking'],
  trialDays: null, seatsIncluded: null, perSeat: false,
};

function run(
  intent: PlanSubrequest['intent'],
  records: TypedRecord[],
  language = 'en',
) {
  const plan: TypedPlan = {
    version: 1, language,
    subrequests: [{
      id: 's1', span: { start: 0, end: 1, text: 'x' }, intent,
      candidateIds: records.map((r) => r.id), quantity: null,
      variant: null, policyTopic: null, bookingKind: null,
      negated: false, confidence: 0.9,
    }],
    unresolvedSpans: [],
  };
  const output = executePlan(plan, records, { tenantId: TENANT, now: NOW });
  return { output, rendered: renderExecution(output, { language }) };
}

describe('listing: consultant services', () => {
  it('lists every bound service with its bound price, verified', () => {
    const { output, rendered } = run('general-info', consultantServices, 'roman-urdu');
    const result = output.results[0] as ListingResult;
    expect(result.kind).toBe('listing');
    expect(result.partial).toBe(false);
    expect(result.entries).toHaveLength(5);
    expect(rendered.verification.ok).toBe(true);
    for (const name of [
      'Strategy Consultation', 'Discovery Call', 'Marketing Audit',
      'Operations Review', 'Monthly Advisory',
    ]) expect(rendered.text).toContain(name);
    expect(rendered.text).toContain('$150.00');
    expect(rendered.text).toContain('$499.00');
    expect(rendered.text).toContain('US$1200.00');
    expect(rendered.text).not.toContain('listed nahi');
    // Every printed price is a ledger claim bound to its record.
    const money = output.ledger.filter((c) => c.priceCents !== undefined);
    expect(money).toHaveLength(5);
  });

  it('unpriced / quote-only service named without a number', () => {
    const quoteOnly = service('svc-custom', 'Custom Engagement', null, 'quote-only');
    const { rendered } = run('general-info', [...consultantServices, quoteOnly]);
    expect(rendered.verification.ok).toBe(true);
    expect(rendered.text).toContain('Custom Engagement');
    expect(rendered.text).toContain('price not listed');
  });

  it('conflict service excluded whole, list marked partial, no price picked', () => {
    const conflicted = {
      ...service('svc-marketing-2', 'Marketing Audit', 59900),
      status: 'conflict' as const,
    };
    const { output, rendered } = run(
      'general-info', [...consultantServices, conflicted]);
    const result = output.results[0] as ListingResult;
    expect(result.partial).toBe(true);
    expect(rendered.text).toContain('may be incomplete');
    expect(rendered.text).not.toContain('$599.00');
    expect(rendered.verification.ok).toBe(true);
  });

  it('low-confidence record excluded, partial named', () => {
    const weak = { ...service('svc-weak', 'Weak Service', 10000), confidence: 0.4 };
    const { output, rendered } = run('general-info', [...consultantServices, weak]);
    expect((output.results[0] as ListingResult).partial).toBe(true);
    expect(rendered.text).not.toContain('Weak Service');
    expect(rendered.text).not.toContain('$100.00');
  });

  it('no records bound = typed handoff, never a canned decline', () => {
    const { output } = run('general-info', []);
    const result = output.results[0] as NonAnswerResult;
    expect(result.kind).toBe('handoff-team');
    expect(result.reason).toBe('listing-no-records');
  });

  it('other tenant records never list', () => {
    const foreign = consultantServices.map((r) => ({
      ...r, tenantId: 'other-tenant',
    }));
    const { output, rendered } = run('general-info', foreign);
    expect(output.results[0].kind).toBe('handoff-team');
    expect(rendered.text).not.toContain('Strategy Consultation');
  });
});

describe('features: homepage visitor signals', () => {
  it('visitor journey/dwell/cart/bought statement verbatim with aggregate qualifier', () => {
    const { output, rendered } = run(
      'features', [visitorFeature, analyticsFeature], 'roman-urdu');
    expect(output.results[0].kind).toBe('listing');
    expect(rendered.verification.ok).toBe(true);
    for (const term of [
      'visitor counts', 'page journeys', 'dwell time',
      'add-to-cart', 'bought', 'aggregate only',
      'time on page', 'entry pages', 'exit pages',
    ]) expect(rendered.text).toContain(term);
  });

  it('plan features state features only, never re-quote the ladder', () => {
    const { rendered } = run('features', [proPlan]);
    expect(rendered.verification.ok).toBe(true);
    expect(rendered.text).toContain('Advanced analytics');
    expect(rendered.text).not.toContain('$49');
  });

  it('plan with no listed features = not-listed, nothing invented', () => {
    const bare = { ...proPlan, features: [] };
    const { output } = run('features', [bare]);
    expect(output.results[0].kind).toBe('not-listed');
  });

  it('statement carrying unledgered money fails verification whole', () => {
    const tampered: FeatureRecord = {
      ...visitorFeature,
      statement: 'Visitor signals cost $999 per visitor.',
    };
    const { rendered } = run('features', [tampered]);
    expect(rendered.verification.ok).toBe(false);
    expect(rendered.text).not.toContain('$999');
  });

  it('duplicate feature with differing statement excluded as conflict', () => {
    const other: FeatureRecord = {
      ...visitorFeature, id: 'feat-visitor-2',
      statement: 'Visitor signals include per-visitor replay.',
    };
    const { output, rendered } = run('features', [visitorFeature, other]);
    expect(output.results[0].kind).toBe('clarify-conflict');
    expect(rendered.text).not.toContain('per-visitor replay');
  });
});

describe('listing: products', () => {
  it('product listing carries options, card image and buy CTA from ledger', () => {
    const { rendered } = run('general-info', [vest]);
    expect(rendered.verification.ok).toBe(true);
    expect(rendered.text).toContain('Dog Cooling Vest');
    expect(rendered.text).toContain('A$59.95');
    expect(rendered.text).toContain('2-pack');
    expect(rendered.text).toContain('A$99.95');
    expect(rendered.cards).toHaveLength(1);
    expect(rendered.cards[0].imageUrl).toBe('https://fixture.example/vest.jpg');
    expect(rendered.ctas[0].url).toBe('https://fixture.example/vest');
  });
});

describe('feature record storage + extraction', () => {
  it('validate/flatten/regroup round-trips a feature record', () => {
    expect(validateTypedRecord(visitorFeature)).toEqual([]);
    const rows = flattenTypedRecord(visitorFeature);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('feature');
    expect(rows[0].form).toBe('feature');
    expect(rows[0].priceCents).toBeNull();
    const [back] = regroupTypedRows(rows) as FeatureRecord[];
    expect(back.kind).toBe('feature');
    expect(back.statement).toBe(visitorFeature.statement);
    expect(back.title).toBe('Visitor signals');
  });

  it('labelled Feature block extracts; unlabelled prose does not mint one', () => {
    const labelled = extractTypedRecords([
      'Feature: Visitor signals',
      'Visitor signals in the dashboard include visitor counts, '
        + 'page journeys, dwell time, add-to-cart actions and '
        + 'purchases (bought), in aggregate only.',
    ].join('\n'), { tenantId: TENANT, observedAt: NOW });
    expect(labelled.features).toHaveLength(1);
    expect(labelled.features[0].statement).toContain('aggregate only');
    expect(labelled.features[0].confidence).toBeGreaterThanOrEqual(0.8);

    const prose = extractTypedRecords(
      'Our dashboard shows visitor journeys and dwell time for owners.',
      { tenantId: TENANT, observedAt: NOW });
    expect(prose.features).toHaveLength(0);
  });

  it('feature block with no statement is skipped with a counted reason', () => {
    const r = extractTypedRecords('Feature: Empty thing\n',
      { tenantId: TENANT, observedAt: NOW });
    expect(r.features).toHaveLength(0);
    expect(r.skipped.byReason['feature-no-statement']).toBe(1);
  });
});
