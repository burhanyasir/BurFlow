/**
 * Typed-plan renderer Phase 3 slice A (2027-01-01) — spec §3.5.
 * Deterministic templates over executor SubResults + claim
 * ledger: money/dates only from ledger, cards/CTAs only from
 * bound records, capability/decline/clarify/unresolved honest,
 * zero dropped subrequests, chip vs typed identical claims.
 * Fixture data only — no live tenant facts, no chat-path wiring.
 */
import { describe, expect, it } from 'vitest';
import {
  PlanRecord, PolicyRecord, ProductRecord, TypedRecord,
} from '../catalogue/typed-records';
import { executePlan } from '../catalogue/typed-executor';
import { renderExecution } from '../catalogue/typed-renderer';
import { verifyRenderedReply } from '../catalogue/typed-verifier';
import type {
  CapabilityResponseFacet, PlanSubrequest, TypedPlan,
} from '../catalogue/typed-plan';

const TENANT = 'tenant-fixture';
const NOW = '2027-01-01T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title, sourceUrl: `https://fixture.example/${id}`,
    sourceHash: 'hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}

const vest: ProductRecord = {
  ...base('rec-vest', 'Dog Cooling Vest'), kind: 'product',
  productId: 'dog cooling vest',
  options: [
    {
      optionId: 'vest-single', form: 'single', units: 1, variant: null,
      priceCents: 5995, currency: 'AUD', compareAtCents: 7995,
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

// 2 × mat at A$64.95 + vest 2-pack A$99.95 = A$229.85 basket.
const mat: ProductRecord = {
  ...base('rec-mat', 'Cooling Mat'), kind: 'product',
  productId: 'cooling mat',
  options: [{
    optionId: 'mat-single', form: 'single', units: 1, variant: null,
    priceCents: 6495, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: null, buyUrl: 'https://fixture.example/mat', description: null,
};

const shipping: PolicyRecord = {
  ...base('rec-shipping', 'Shipping'), kind: 'policy', topic: 'shipping',
  freeShipping: true, shippingCents: null, currency: null,
  shippingScope: 'Australia-wide', dispatchDays: [1, 3],
  deliveryDays: [7, 17], returnWindowDays: null,
  exchangeWindowDays: null, conditions: [], sale: null, hours: null,
  contact: null,
  statement: 'Free shipping Australia-wide. Dispatch 1-3 business days.',
};

const sale: PolicyRecord = {
  ...base('rec-sale', 'Summer Sale'), kind: 'policy', topic: 'sale',
  freeShipping: null, shippingCents: null, currency: null,
  shippingScope: null, dispatchDays: null, deliveryDays: null,
  returnWindowDays: null, exchangeWindowDays: null, conditions: [],
  sale: {
    name: 'Summer Sale', startsAt: null, endsAt: null,
    timezone: null, autoExtend: false,
  },
  hours: null, contact: null, statement: 'Summer Sale is on.',
};

function planRecord(
  id: string, title: string, monthly: number, annual: number | null,
  extra: Partial<PlanRecord> = {},
): PlanRecord {
  return {
    ...base(id, title), kind: 'plan', planId: title.toLowerCase(),
    options: [
      {
        optionId: `${id}-m`, period: 'monthly', priceCents: monthly,
        currency: 'USD', caveat: null,
      },
      ...(annual === null ? [] : [{
        optionId: `${id}-a`, period: 'annual' as const,
        priceCents: annual, currency: 'USD', caveat: 'billed annually',
      }]),
    ],
    features: ['Listed feature'], trialDays: null,
    seatsIncluded: 3, perSeat: false, ...extra,
  };
}

const ladder: PlanRecord[] = [
  planRecord('rec-free', 'Free', 0, null),
  planRecord('rec-starter', 'Starter', 2900, 29000),
  planRecord('rec-pro', 'Pro', 4900, 49000, { trialDays: 14 }),
  planRecord('rec-advanced', 'Advanced', 9900, 99000),
];

function sub(
  partial: Partial<PlanSubrequest> & { id: string },
): PlanSubrequest {
  return {
    intent: 'price', candidateIds: [], quantity: null, variant: null,
    policyTopic: null, bookingKind: null, negated: false,
    confidence: 0.9,
    span: { start: 0, end: 0, text: '' }, ...partial,
  };
}

function run(
  subrequests: PlanSubrequest[],
  records: TypedRecord[],
  extra: Partial<TypedPlan> = {},
  ctx: Parameters<typeof executePlan>[2] = { tenantId: TENANT, now: NOW },
) {
  return executePlan(
    {
      version: 1, language: 'en', subrequests, unresolvedSpans: [],
      ...extra,
    },
    records, ctx,
  );
}

const basketSubs = () => [
  sub({
    id: 's1', intent: 'quantity-total', quantity: 2,
    candidateIds: ['rec-vest'],
    span: { start: 0, end: 9, text: '2 vest and' },
  }),
  sub({
    id: 's2', intent: 'quantity-total', quantity: 2,
    candidateIds: ['rec-mat'],
    span: { start: 10, end: 15, text: '2 mat' },
  }),
];

describe('typed renderer — basket + buy flows', () => {
  it('2 vest + 2 mat renders exact A$229.85 basket via executor', () => {
    const output = run(basketSubs(), [vest, mat]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('A$99.95');
    expect(reply.text).toContain('2 × single A$64.95 = A$129.90');
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).toContain('shipping not included');
    // Zero dropped: 2 line segments + 1 basket segment.
    expect(reply.segments.map((s) => s.subrequestId))
      .toEqual(['s1', 's2', 'basket']);
    // Cards/CTAs only from bound records.
    expect(reply.cards.map((c) => c.recordId))
      .toEqual(['rec-vest', 'rec-mat']);
    expect(reply.cards[0].imageUrl).toBe('https://fixture.example/vest.jpg');
    expect(reply.ctas.map((c) => c.url)).toEqual([
      'https://fixture.example/vest', 'https://fixture.example/mat',
    ]);
    // Every printed claim id resolves in the ledger.
    const ledgerIds = new Set(output.ledger.map((c) => c.claimId));
    for (const id of reply.claimIds) expect(ledgerIds.has(id)).toBe(true);
  });

  it('buy-vest (quantity 1) renders single price + order CTA', () => {
    const output = run([
      sub({
        id: 's1', intent: 'quantity-total', quantity: 1,
        candidateIds: ['rec-vest'],
        span: { start: 0, end: 8, text: 'buy vest' },
      }),
    ], [vest]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.text).toContain('Dog Cooling Vest');
    expect(reply.text).toContain('A$59.95');
    expect(reply.text).toContain('Order here: https://fixture.example/vest');
    expect(reply.text).not.toContain('A$99.95');
    expect(reply.verification.ok).toBe(true);
  });

  it('price ask renders every listed option with was-price', () => {
    const output = run([
      sub({ id: 's1', intent: 'price', candidateIds: ['rec-vest'] }),
    ], [vest]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.text).toContain('single: A$59.95 (was A$79.95)');
    expect(reply.text).toContain('2-pack: A$99.95');
    expect(reply.verification.ok).toBe(true);
  });

  it('chip vs typed same plan renders identical text and claims', () => {
    const chip = run(basketSubs(), [vest, mat]);
    const typedSubs = basketSubs().map((s, i) => ({
      ...s,
      span: {
        start: 0, end: 20,
        text: i === 0 ? 'mujhe 2 vest chahiye' : 'aur 2 mat bhi',
      },
    }));
    const typed = run(typedSubs, [vest, mat]);
    const a = renderExecution(chip, { language: 'en' });
    const b = renderExecution(typed, { language: 'en' });
    expect(b.text).toBe(a.text);
    expect(b.claimIds).toEqual(a.claimIds);
  });

  it('roman-urdu basket renders Urdu template, same money claims', () => {
    const output = run(basketSubs(), [vest, mat], {
      language: 'roman-urdu',
    });
    const reply = renderExecution(output, { language: 'roman-urdu' });
    expect(reply.locale).toBe('roman-urdu');
    expect(reply.localeFallback).toBe(false);
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).toContain('shipping shamil nahi');
    expect(reply.text).toContain('Yahan se order karein');
    expect(reply.verification.ok).toBe(true);
    const en = renderExecution(output, { language: 'en' });
    expect(reply.claimIds).toEqual(en.claimIds);
  });

  it('unsupported locale falls back to en template, flagged', () => {
    const output = run(basketSubs(), [vest, mat]);
    const reply = renderExecution(output, { language: 'ar' });
    expect(reply.locale).toBe('en');
    expect(reply.localeFallback).toBe(true);
    expect(reply.text).toContain('Basket total: A$229.85');
  });
});

describe('typed renderer — pricing ladder + policy whole', () => {
  it('pricing ladder renders Free/Starter/Pro/Advanced whole', () => {
    const output = run([
      sub({
        id: 's1', intent: 'plan-pricing',
        candidateIds: ladder.map((p) => p.id),
      }),
    ], ladder);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.text).toContain('Free $0/month.');
    expect(reply.text).toContain('Starter $29/month, $290/year (billed annually).');
    expect(reply.text).toContain('Pro $49/month, $490/year (billed annually).');
    expect(reply.text).toContain('Advanced $99/month, $990/year (billed annually).');
    // Code-computed annual saving + listed trial only.
    expect(reply.text).toContain('Annual billing saves $58 a year.');
    expect(reply.text).toContain('14-day trial listed.');
    // No invented ladder rungs, no un-ledgered features/seats.
    expect(reply.text).not.toMatch(/Growth|Enterprise/);
    expect(reply.text).not.toContain('Listed feature');
    expect(reply.cards).toEqual([]);
    expect(reply.ctas).toEqual([]);
    expect(reply.verification.ok).toBe(true);
  });

  it('policy renders whole: free shipping, scope, dispatch, delivery', () => {
    const output = run([
      sub({
        id: 's1', intent: 'policy', policyTopic: 'shipping',
        candidateIds: ['rec-shipping'],
      }),
    ], [shipping]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.text).toContain('Free shipping Australia-wide.');
    expect(reply.text).toContain('Dispatch takes 1–3 business days.');
    expect(reply.text).toContain('Delivery takes 7–17 days.');
    expect(reply.verification.ok).toBe(true);
  });

  it('sale with no published end renders no deadline', () => {
    const output = run([
      sub({
        id: 's1', intent: 'policy', policyTopic: 'sale',
        candidateIds: ['rec-sale'],
      }),
    ], [sale]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.text).toContain('Summer Sale is on.');
    expect(reply.text).toContain('No end date is listed for this sale.');
    expect(reply.text).not.toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/);
    expect(reply.verification.ok).toBe(true);
  });

  it('sale end date renders only from the ledger date claim', () => {
    const dated: PolicyRecord = {
      ...sale,
      sale: {
        name: 'Summer Sale', startsAt: null,
        endsAt: '2027-01-31T13:00:00.000Z',
        timezone: 'Australia/Sydney', autoExtend: false,
      },
    };
    const output = run([
      sub({
        id: 's1', intent: 'policy', policyTopic: 'sale',
        candidateIds: ['rec-sale'],
      }),
    ], [dated]);
    const reply = renderExecution(output, { language: 'en' });
    // 31 Jan 13:00 UTC is 1 Feb in Australia/Sydney (record tz).
    expect(reply.text).toContain('It ends on 1 Feb 2027.');
    expect(reply.verification.ok).toBe(true);
  });
});

describe('typed renderer — capability / decline / clarify / unknown', () => {
  it('dentist asked for shipping gets capability response, no leak', () => {
    // Executor would answer the policy; the capability facet from
    // plan validation must override at the renderer (§4).
    const output = run([
      sub({
        id: 's1', intent: 'policy', policyTopic: 'shipping',
        candidateIds: ['rec-shipping'],
      }),
    ], [shipping]);
    const facet: CapabilityResponseFacet = {
      subrequestId: 's1', intent: 'policy',
      policyTopic: 'shipping', bookingKind: null,
      starters: ['Book an appointment', 'View services'],
    };
    const reply = renderExecution(output, {
      language: 'en', capabilityResponses: [facet],
    });
    expect(reply.segments).toHaveLength(1);
    expect(reply.segments[0].kind).toBe('capability-decline');
    expect(reply.text).toContain('Shipping is not something this business offers.');
    expect(reply.text).not.toContain('Australia-wide');
    expect(reply.text).toContain(
      'I can help with: Book an appointment, View services.');
    expect(reply.claimIds).toEqual([]);
    expect(reply.cards).toEqual([]);
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
  });

  it('store asked for appointment gets capability response', () => {
    const output = run([
      sub({
        id: 's1', intent: 'booking', bookingKind: 'appointment',
        span: { start: 0, end: 16, text: 'book appointment' },
      }),
    ], [vest]);
    const facet: CapabilityResponseFacet = {
      subrequestId: 's1', intent: 'booking',
      policyTopic: null, bookingKind: 'appointment',
      starters: ['Check a price', 'Shipping & delivery'],
    };
    const reply = renderExecution(output, {
      language: 'en', capabilityResponses: [facet],
    });
    expect(reply.text).toContain(
      'Bookings or appointments are not something this business offers.',
    );
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
    expect(reply.segments).toHaveLength(1);
  });

  it('executor capability-decline renders honestly (no commerce)', () => {
    const output = run([
      sub({
        id: 's1', intent: 'quantity-total', quantity: 2,
        candidateIds: ['rec-vest'],
      }),
    ], [vest], {}, {
      tenantId: TENANT, now: NOW,
      capabilities: { productQuote: false },
    });
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.segments[0].kind).toBe('capability-decline');
    expect(reply.text).not.toContain('A$');
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
  });

  it('unknown candidate hands off, never canned decline', () => {
    const output = run([
      sub({ id: 's1', intent: 'price', candidateIds: ['rec-nope'] }),
    ], [vest]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.segments).toHaveLength(1);
    expect(reply.text).toContain('cannot confirm');
    expect(reply.text).toContain('team will follow up');
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
  });

  it('unresolved span renders its own segment (zero dropped)', () => {
    const output = run([
      sub({
        id: 's1', intent: 'quantity-total', quantity: 1,
        candidateIds: ['rec-vest'],
      }),
    ], [vest], {
      unresolvedSpans: [{ start: 9, end: 25, text: 'aur delivery kab' }],
    });
    const reply = renderExecution(output, { language: 'roman-urdu' });
    expect(reply.segments.map((s) => s.subrequestId))
      .toEqual(['s1', 'unresolved-1']);
    expect(reply.text).toContain('A$59.95');
    expect(reply.text).toContain('aur delivery kab');
    expect(reply.text).toContain('confirm nahi kar sakta');
  });

  it('ambiguous binding clarifies naming the tied titles', () => {
    const output = run([
      sub({
        id: 's1', intent: 'price',
        candidateIds: ['rec-vest', 'rec-mat'],
        span: { start: 0, end: 7, text: 'cooling' },
      }),
    ], [vest, mat]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.segments[0].kind).toBe('clarify-ambiguous');
    expect(reply.text).toContain('Dog Cooling Vest');
    expect(reply.text).toContain('Cooling Mat');
    expect(reply.text).not.toContain('A$');
  });

  it('out-of-scope declines only the out-of-scope facet', () => {
    const output = run([
      sub({ id: 's1', intent: 'out-of-scope' }),
      sub({
        id: 's2', intent: 'quantity-total', quantity: 1,
        candidateIds: ['rec-mat'],
      }),
    ], [mat]);
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.segments).toHaveLength(2);
    expect(reply.segments[0].kind).toBe('decline-out-of-scope');
    expect(reply.text).toContain('A$64.95');
  });

  it('compound ask: every subrequest renders exactly one segment', () => {
    const output = run([
      ...basketSubs(),
      sub({
        id: 's3', intent: 'policy', policyTopic: 'shipping',
        candidateIds: ['rec-shipping'],
      }),
      sub({ id: 's4', intent: 'out-of-scope' }),
    ], [vest, mat, shipping], {
      unresolvedSpans: [{ start: 0, end: 4, text: 'xyz?' }],
    });
    const reply = renderExecution(output, { language: 'en' });
    expect(reply.segments.map((s) => s.subrequestId)).toEqual([
      's1', 's2', 's3', 's4', 'unresolved-1', 'basket',
    ]);
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).toContain('Free shipping Australia-wide.');
    expect(reply.verification.ok).toBe(true);
  });
});

describe('typed renderer — canonical claim-ledger verifier', () => {
  it('flags money, date, percent and duration not in the ledger', () => {
    // Phase 3 integrate: ONE canonical verifier
    // (verifyRenderedReply); the slice-A duplicate was deleted.
    const check = verifyRenderedReply({
      segments: [{
        subrequestId: 's1',
        text: 'Only A$12.34, ends 5 Feb 2027, 20% off, 3 days left.',
        claimIds: [],
      }],
      ledger: [],
      expectedSubrequestIds: ['s1'],
    });
    expect(check.status).toBe('handoff');
    if (check.status !== 'handoff') return;
    const kinds = check.incident.offending.map((o) => o.kind);
    expect(kinds).toContain('money');
    expect(kinds).toContain('date');
    expect(kinds).toContain('percent');
    expect(kinds).toContain('duration');
    expect(check.incident.offending.find((o) => o.kind === 'money'))
      .toMatchObject({ cents: 1234, currency: 'AUD' });
  });

  it('ungrounded executor money replaces whole reply with handoff', () => {
    const output = run(basketSubs(), [vest, mat]);
    // Corrupt the ledger: basket total claim removed, so the
    // renderer cannot ground A$229.85 and must not ship it.
    const corrupted = {
      ...output,
      ledger: output.ledger.filter((c) => c.field !== 'basketTotal'),
    };
    const reply = renderExecution(corrupted, { language: 'en' });
    expect(reply.verification.ok).toBe(false);
    expect(reply.text).not.toContain('A$229.85');
    // Whole reply replaced by the canonical verifier handoff.
    expect(reply.text).toContain('passed your question to the team');
    expect(reply.claimIds).toEqual([]);
    expect(reply.cards).toEqual([]);
  });
});
