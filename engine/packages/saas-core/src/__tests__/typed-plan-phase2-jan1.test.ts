/**
 * Phase 2 slice A (2027-01-01) — Typed Plan schema + validator +
 * candidate supply (spec §3.2/§3.3, Phase 2 gate).
 * Pins: planner rejects 100% of price-bearing / unknown-ID /
 * uncovered-span test plans, capability-disallowed intents are
 * flagged for the deterministic capability response (never a
 * booking flow, never a generic decline), valid plans accept,
 * span accounting never silently drops content, candidate supply
 * is tenant-scoped, capability-filtered, bounded and price-free.
 * Fixture data only; no chat/answer path involved.
 */
import { describe, expect, it } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  BookingOptionRecord,
  PlanRecord,
  PolicyRecord,
  ProductRecord,
  ServiceRecord,
  TypedRecord,
} from '../catalogue/typed-records';
import {
  MAX_CANDIDATES,
  buildCandidateSupply,
  intentAllowedByCapability,
  uncoveredContentTokens,
  validateTypedPlan,
  type PlanSpan,
  type TypedPlan,
} from '../catalogue/typed-plan';

const TENANT = 'fixture-tenant-planner';
const NOW = '2027-01-01T00:00:00.000Z';

function base(id: string, title: string) {
  return {
    id,
    tenantId: TENANT,
    title,
    sourceUrl: 'https://fixture.example/page',
    sourceHash: 'fixture-hash',
    sourceKind: 'page-text' as const,
    observedAt: NOW,
    validUntil: null,
    confidence: 0.9,
    ownerApproved: false,
    status: 'active' as const,
  };
}

const vest: ProductRecord = {
  ...base('rec_vest', 'Dog Cooling Vest'),
  kind: 'product',
  productId: 'dog-cooling-vest',
  options: [
    {
      optionId: 'opt_vest_single', form: 'single', units: 1,
      variant: 'XL', priceCents: 5995, currency: 'AUD',
      compareAtCents: null, availability: 'in-stock',
    },
    {
      optionId: 'opt_vest_pack2', form: 'pack2', units: 2,
      variant: 'XL', priceCents: 9995, currency: 'AUD',
      compareAtCents: null, availability: 'in-stock',
    },
  ],
  compareAtCents: null,
  availability: 'in-stock',
  imageUrl: null,
  buyUrl: 'https://fixture.example/buy/vest',
  description: 'Cooling vest.',
};

const shippingPolicy: PolicyRecord = {
  ...base('rec_shipping', 'Shipping policy'),
  kind: 'policy',
  topic: 'shipping',
  freeShipping: true,
  shippingCents: null,
  currency: null,
  shippingScope: 'Australia-wide',
  dispatchDays: [1, 3],
  deliveryDays: [7, 17],
  returnWindowDays: null,
  exchangeWindowDays: null,
  conditions: [],
  sale: null,
  hours: null,
  contact: null,
  statement: 'Free shipping Australia-wide.',
};

const returnsPolicy: PolicyRecord = {
  ...shippingPolicy,
  ...base('rec_returns', 'Returns policy'),
  topic: 'returns',
  freeShipping: null,
  shippingScope: null,
  dispatchDays: null,
  deliveryDays: null,
  returnWindowDays: 30,
  statement: 'Returns within 30 days.',
};

const hoursPolicy: PolicyRecord = {
  ...shippingPolicy,
  ...base('rec_hours', 'Opening hours'),
  topic: 'hours',
  freeShipping: null,
  shippingScope: null,
  dispatchDays: null,
  deliveryDays: null,
  hours: [{ days: 'Mon-Fri', open: '09:00', close: '17:00' }],
  statement: 'Open Mon-Fri 09:00-17:00.',
};

const checkup: ServiceRecord = {
  ...base('rec_checkup', 'Dental checkup'),
  kind: 'service',
  serviceId: 'dental-checkup',
  options: [{
    optionId: 'opt_checkup', label: 'Initial consultation',
    priceCents: 8000, currency: 'AUD', priceBasis: 'fixed',
  }],
  durationMinutes: 30,
  bookingOptionId: 'rec_appt',
  description: null,
};

const starterPlan: PlanRecord = {
  ...base('rec_starter', 'Starter'),
  kind: 'plan',
  planId: 'starter',
  options: [{
    optionId: 'opt_starter_m', period: 'monthly',
    priceCents: 2900, currency: 'USD', caveat: null,
  }],
  features: ['1 agent'],
  trialDays: null,
  seatsIncluded: null,
  perSeat: false,
};

const appointment: BookingOptionRecord = {
  ...base('rec_appt', 'Book an appointment'),
  kind: 'booking-option',
  bookingKind: 'appointment',
  serviceId: 'dental-checkup',
  fields: ['name', 'contact', 'date', 'time'],
  qualification: null,
  slotPolicy: null,
  feeCents: null,
  currency: null,
  confirmation: 'request-only',
};

const demoBooking: BookingOptionRecord = {
  ...appointment,
  ...base('rec_demo', 'Book a demo'),
  bookingKind: 'demo',
  serviceId: null,
};

const petStore = capabilityConfigForVertical('pet', { sizingListed: true });
const clinic = capabilityConfigForVertical('clinic');
const saas = capabilityConfigForVertical('saas');
const restaurant = capabilityConfigForVertical('restaurant');

function spanOf(message: string, text: string): PlanSpan {
  const start = message.indexOf(text);
  if (start < 0) throw new Error(`fixture span not in message: ${text}`);
  return { start, end: start + text.length, text };
}

function sub(
  message: string,
  text: string,
  intent: TypedPlan['subrequests'][number]['intent'],
  extra: Partial<TypedPlan['subrequests'][number]> = {},
): TypedPlan['subrequests'][number] {
  return {
    id: 's1',
    span: spanOf(message, text),
    intent,
    candidateIds: [],
    quantity: null,
    variant: null,
    policyTopic: null,
    bookingKind: null,
    negated: false,
    confidence: 0.9,
    ...extra,
  };
}

function planOf(
  subrequests: TypedPlan['subrequests'],
  unresolvedSpans: PlanSpan[] = [],
  language = 'en',
): TypedPlan {
  return { version: 1, language, subrequests, unresolvedSpans };
}

const storeCandidates = ['rec_vest', 'rec_shipping', 'rec_returns'];

// ─── Valid plans accept ──────────────────────────────────────────

describe('validateTypedPlan — valid plans', () => {
  it('accepts a single price subrequest bound to a supplied candidate', () => {
    const message = 'What is the price of the cooling vest?';
    const result = validateTypedPlan(
      planOf([sub(message, message, 'price', { candidateIds: ['rec_vest'] })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
    if (result.status === 'accepted') {
      expect(result.plan.subrequests).toHaveLength(1);
      expect(result.capabilityResponses).toEqual([]);
    }
  });

  it('accepts a Roman Urdu compound: teen vest total + delivery', () => {
    const message = 'teen vest ka total aur delivery kab hogi';
    const result = validateTypedPlan(
      planOf([
        sub(message, 'teen vest ka total', 'quantity-total', {
          id: 's1', candidateIds: ['rec_vest'], quantity: 3,
        }),
        sub(message, 'delivery kab hogi', 'policy', {
          id: 's2', candidateIds: ['rec_shipping'], policyTopic: 'shipping',
        }),
      ], [], 'roman-urdu'),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
  });

  it('accepts digit quantity and variant label', () => {
    const message = '2 XL cooling vests total please';
    const result = validateTypedPlan(
      planOf([sub(message, '2 XL cooling vests total', 'quantity-total', {
        candidateIds: ['rec_vest'], quantity: 2, variant: 'XL',
      })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
  });

  it('greeting/filler tokens need no span coverage', () => {
    const message = 'Hello, what is the price of the cooling vest? Thanks';
    const result = validateTypedPlan(
      planOf([
        sub(message, 'Hello', 'greeting', { id: 's1' }),
        sub(message, 'what is the price of the cooling vest', 'price', {
          id: 's2', candidateIds: ['rec_vest'],
        }),
      ]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
  });

  it('an unresolved span covering extra content accepts (clarify material)', () => {
    const message = 'cooling vest price and warranty details';
    const result = validateTypedPlan(
      planOf(
        [sub(message, 'cooling vest price', 'price', { candidateIds: ['rec_vest'] })],
        [spanOf(message, 'warranty details')],
      ),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
    if (result.status === 'accepted') {
      expect(result.plan.unresolvedSpans).toHaveLength(1);
    }
  });

  it('visitor-stated price inside a verified span is not planner price-bearing', () => {
    // Span text is byte-equal to the visitor message: the visitor
    // is stating a claim to check, the planner emitted no fact.
    const message = 'is the cooling vest $59.95?';
    const result = validateTypedPlan(
      planOf([sub(message, message, 'price', { candidateIds: ['rec_vest'] })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
  });
});

// ─── Rule 1: price-bearing / off-schema rejects the whole plan ──

describe('validateTypedPlan — price-bearing plans reject 100%', () => {
  const message = 'cooling vest price';
  const valid = () => planOf([
    sub(message, message, 'price', { candidateIds: ['rec_vest'] }),
  ]) as unknown as Record<string, unknown>;
  const ctx = { message, candidates: storeCandidates, capability: petStore };

  const priceBearing: Array<[string, (p: Record<string, any>) => void]> = [
    ['extra priceCents key on subrequest', (p) => { p.subrequests[0].priceCents = 5995; }],
    ['extra price key on plan', (p) => { p.price = 59.95; }],
    ['extra total key', (p) => { p.subrequests[0].total = 'A$119.90'; }],
    ['currency key', (p) => { p.subrequests[0].currency = 'AUD'; }],
    ['currency symbol in variant', (p) => { p.subrequests[0].variant = '$59.95'; }],
    ['money string in variant', (p) => { p.subrequests[0].variant = '59 dollars'; }],
    ['ISO code + number in variant', (p) => { p.subrequests[0].variant = 'AUD 59'; }],
    ['number + ISO code in variant', (p) => { p.subrequests[0].variant = '59 AUD'; }],
    ['money string in id', (p) => { p.subrequests[0].id = 's1 $59'; }],
    ['extra key inside span', (p) => { p.subrequests[0].span.price = 1; }],
    ['prose answer key', (p) => { p.answer = 'The vest is A$59.95'; }],
  ];

  it.each(priceBearing)('rejects: %s', (_name, mutate) => {
    const raw = valid();
    mutate(raw as Record<string, any>);
    const result = validateTypedPlan(raw, ctx);
    expect(result.status).toBe('invalid');
  });

  it('rejects non-object, wrong version, unknown intent, bad counts', () => {
    expect(validateTypedPlan('not json object', ctx).status).toBe('invalid');
    expect(validateTypedPlan(null, ctx).status).toBe('invalid');
    const v2 = valid(); v2.version = 2;
    expect(validateTypedPlan(v2, ctx).status).toBe('invalid');
    const badIntent = valid();
    (badIntent.subrequests as any[])[0].intent = 'checkout-now';
    expect(validateTypedPlan(badIntent, ctx).status).toBe('invalid');
    const empty = valid(); empty.subrequests = [];
    expect(validateTypedPlan(empty, ctx).status).toBe('invalid');
    const tooMany = valid();
    tooMany.subrequests = Array.from({ length: 7 }, (_, i) => ({
      ...(valid().subrequests as any[])[0], id: `s${i}`,
    }));
    expect(validateTypedPlan(tooMany, ctx).status).toBe('invalid');
  });

  it('rejects >5 candidateIds, duplicate ids, confidence out of range', () => {
    const many = valid();
    (many.subrequests as any[])[0].candidateIds =
      ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(validateTypedPlan(many, ctx).status).toBe('invalid');
    const dupSub = planOf([
      sub(message, 'cooling vest', 'price', { id: 's1' }),
      sub(message, 'price', 'price', { id: 's1' }),
    ]);
    expect(validateTypedPlan(dupSub, ctx).status).toBe('invalid');
    const conf = valid();
    (conf.subrequests as any[])[0].confidence = 1.5;
    expect(validateTypedPlan(conf, ctx).status).toBe('invalid');
  });

  it('rejects quantity 0 / 1001 / fractional, topic/kind iff violations', () => {
    for (const q of [0, 1001, 2.5]) {
      const raw = valid();
      (raw.subrequests as any[])[0].quantity = q;
      expect(validateTypedPlan(raw, ctx).status).toBe('invalid');
    }
    const noTopic = planOf([sub(message, message, 'policy')]);
    expect(validateTypedPlan(noTopic, ctx).status).toBe('invalid');
    const strayTopic = planOf([
      sub(message, message, 'price', { policyTopic: 'shipping' }),
    ]);
    expect(validateTypedPlan(strayTopic, ctx).status).toBe('invalid');
    const noKind = planOf([sub(message, message, 'booking')]);
    expect(validateTypedPlan(noKind, ctx).status).toBe('invalid');
  });
});

// ─── Rule 2: unknown candidate ID rejects that subrequest ───────

describe('validateTypedPlan — unknown candidate IDs', () => {
  it('rejects only the offending subrequest, span becomes unresolved', () => {
    const message = 'cooling vest price and delivery time';
    const result = validateTypedPlan(
      planOf([
        sub(message, 'cooling vest price', 'price', {
          id: 's1', candidateIds: ['rec_vest'],
        }),
        sub(message, 'delivery time', 'policy', {
          id: 's2', candidateIds: ['rec_invented'], policyTopic: 'shipping',
        }),
      ]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted-with-unresolved');
    if (result.status === 'accepted-with-unresolved') {
      expect(result.plan.subrequests.map((s) => s.id)).toEqual(['s1']);
      expect(result.rejectedSubrequests).toHaveLength(1);
      expect(result.rejectedSubrequests[0].reason)
        .toBe('unknown-candidate-id');
      expect(result.plan.unresolvedSpans.map((s) => s.text))
        .toEqual(['delivery time']);
    }
  });

  it('all subrequests unknown-ID: zero kept, all spans unresolved, none dropped', () => {
    const message = 'cooling vest price';
    const result = validateTypedPlan(
      planOf([sub(message, message, 'price', { candidateIds: ['rec_nope'] })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted-with-unresolved');
    if (result.status === 'accepted-with-unresolved') {
      expect(result.plan.subrequests).toEqual([]);
      expect(result.plan.unresolvedSpans.map((s) => s.text))
        .toEqual([message]);
    }
  });

  it('candidate objects (not just ids) define the supplied set', () => {
    const message = 'cooling vest price';
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: [vest], capability: petStore, now: NOW,
    });
    const ok = validateTypedPlan(
      planOf([sub(message, message, 'price', { candidateIds: ['rec_vest'] })]),
      { message, candidates: supply.candidates, capability: petStore },
    );
    expect(ok.status).toBe('accepted');
    const bad = validateTypedPlan(
      planOf([sub(message, message, 'price', { candidateIds: ['rec_shipping'] })]),
      { message, candidates: supply.candidates, capability: petStore },
    );
    expect(bad.status).toBe('accepted-with-unresolved');
  });
});

// ─── Rule 3: span accounting ─────────────────────────────────────

describe('validateTypedPlan — uncovered spans', () => {
  it('dropped facet rejects the plan and hands back uncovered spans', () => {
    const message = 'cooling vest price and delivery time';
    const result = validateTypedPlan(
      planOf([sub(message, 'cooling vest price', 'price', {
        candidateIds: ['rec_vest'],
      })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.errors).toContain('uncovered-span');
      expect(result.uncoveredSpans.map((s) => s.text))
        .toEqual(['delivery time']);
    }
  });

  it('partial token coverage counts as uncovered', () => {
    const message = 'cooling vest price';
    const result = validateTypedPlan(
      planOf([{
        ...sub(message, 'cooling vest', 'price'),
        span: { start: 0, end: 15, text: message.slice(0, 15) },
      }]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.uncoveredSpans.map((s) => s.text)).toEqual(['price']);
    }
  });

  it('span text mismatch, overlap and out-of-order reject', () => {
    const message = 'cooling vest price delivery';
    const mismatch = planOf([{
      ...sub(message, 'cooling vest', 'price'),
      span: { start: 0, end: 12, text: 'something else' },
    }], [spanOf(message, 'price delivery')]);
    expect(validateTypedPlan(mismatch, {
      message, candidates: storeCandidates, capability: petStore,
    }).status).toBe('invalid');

    const overlap = planOf([
      sub(message, 'cooling vest price', 'price', { id: 's1' }),
      sub(message, 'price delivery', 'policy', {
        id: 's2', policyTopic: 'shipping',
      }),
    ]);
    expect(validateTypedPlan(overlap, {
      message, candidates: storeCandidates, capability: petStore,
    }).status).toBe('invalid');

    const outOfOrder = planOf([
      sub(message, 'price delivery', 'policy', {
        id: 's1', policyTopic: 'shipping',
      }),
      sub(message, 'cooling vest', 'price', { id: 's2' }),
    ]);
    expect(validateTypedPlan(outOfOrder, {
      message, candidates: storeCandidates, capability: petStore,
    }).status).toBe('invalid');
  });

  it('uncoveredContentTokens is exact about filler vs content', () => {
    const message = 'Hello, teen vest ka total aur delivery kab hogi, thanks';
    const uncovered = uncoveredContentTokens(message, [
      spanOf(message, 'teen vest ka total'),
    ]);
    expect(uncovered.map((t) => t.text)).toEqual(['delivery', 'kab', 'hogi']);
  });
});

// ─── Rule 4: capability-disallowed intents ───────────────────────

describe('validateTypedPlan — capability gating', () => {
  it('clinic asked quantity-total/shipping/plan-pricing/sizing: capability facets', () => {
    const cases: Array<[string, TypedPlan['subrequests'][number]]> = [
      ['3 checkups total', sub('3 checkups total', '3 checkups total',
        'quantity-total', { quantity: 3 })],
      ['shipping cost', sub('shipping cost', 'shipping cost', 'policy',
        { policyTopic: 'shipping' })],
      ['monthly plan pricing', sub('monthly plan pricing',
        'monthly plan pricing', 'plan-pricing')],
      ['size chart', sub('size chart', 'size chart', 'sizing')],
    ];
    for (const [message, s] of cases) {
      const result = validateTypedPlan(planOf([s]), {
        message, candidates: ['rec_checkup'], capability: clinic,
      });
      expect(result.status).toBe('accepted');
      if (result.status === 'accepted') {
        expect(result.capabilityResponses.map((c) => c.subrequestId))
          .toEqual(['s1']);
      }
    }
  });

  it('clinic booking appointment allowed, booking table capability facet', () => {
    const message = 'book an appointment tomorrow';
    const ok = validateTypedPlan(
      planOf([sub(message, message, 'booking', {
        candidateIds: ['rec_appt'], bookingKind: 'appointment',
      })]),
      { message, candidates: ['rec_appt'], capability: clinic },
    );
    expect(ok.status).toBe('accepted');
    if (ok.status === 'accepted') expect(ok.capabilityResponses).toEqual([]);

    const table = validateTypedPlan(
      planOf([sub(message, message, 'booking', { bookingKind: 'table' })]),
      { message, candidates: [], capability: clinic },
    );
    expect(table.status).toBe('accepted');
    if (table.status === 'accepted') {
      expect(table.capabilityResponses).toHaveLength(1);
    }
  });

  it('store asked for appointment: capability facet, never a booking flow', () => {
    const message = 'book an appointment';
    const result = validateTypedPlan(
      planOf([sub(message, message, 'booking', { bookingKind: 'appointment' })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted');
    if (result.status === 'accepted') {
      expect(result.capabilityResponses[0].intent).toBe('booking');
    }
  });

  it('restaurant: delivery (shipping topic) allowed, returns disallowed', () => {
    expect(intentAllowedByCapability('policy', restaurant,
      { policyTopic: 'shipping' })).toBe(true);
    expect(intentAllowedByCapability('policy', restaurant,
      { policyTopic: 'returns' })).toBe(false);
    expect(intentAllowedByCapability('booking', restaurant,
      { bookingKind: 'table' })).toBe(true);
  });

  it('saas: plan-pricing + demo allowed, sizing/shipping/quantity-total not', () => {
    expect(intentAllowedByCapability('plan-pricing', saas)).toBe(true);
    expect(intentAllowedByCapability('booking', saas,
      { bookingKind: 'demo' })).toBe(true);
    expect(intentAllowedByCapability('sizing', saas)).toBe(false);
    expect(intentAllowedByCapability('policy', saas,
      { policyTopic: 'shipping' })).toBe(false);
    expect(intentAllowedByCapability('quantity-total', saas)).toBe(false);
    expect(intentAllowedByCapability('price', clinic)).toBe(true);
  });
});

// ─── Rule 5: planner-invented quantity ───────────────────────────

describe('validateTypedPlan — quantity must be visitor-stated', () => {
  it('invented quantity rejects the subrequest to unresolved', () => {
    const message = 'cooling vest total';
    const result = validateTypedPlan(
      planOf([sub(message, message, 'quantity-total', {
        candidateIds: ['rec_vest'], quantity: 3,
      })]),
      { message, candidates: storeCandidates, capability: petStore },
    );
    expect(result.status).toBe('accepted-with-unresolved');
    if (result.status === 'accepted-with-unresolved') {
      expect(result.rejectedSubrequests[0].reason).toBe('quantity-not-stated');
      expect(result.plan.unresolvedSpans.map((s) => s.text)).toEqual([message]);
    }
  });

  it('mismatched stated quantity rejects; word and digit forms accept', () => {
    const mismatchMsg = 'do vest total';
    const mismatch = validateTypedPlan(
      planOf([sub(mismatchMsg, mismatchMsg, 'quantity-total', { quantity: 3 })]),
      { message: mismatchMsg, candidates: storeCandidates, capability: petStore },
    );
    expect(mismatch.status).toBe('accepted-with-unresolved');

    for (const [message, quantity] of [
      ['two vests total', 2],
      ['2 vests total', 2],
      ['paanch vest total', 5],
    ] as Array<[string, number]>) {
      const result = validateTypedPlan(
        planOf([sub(message, message, 'quantity-total', {
          candidateIds: ['rec_vest'], quantity,
        })]),
        { message, candidates: storeCandidates, capability: petStore },
      );
      expect(result.status).toBe('accepted');
    }
  });
});

// ─── Candidate supply (§3.2) ─────────────────────────────────────

describe('buildCandidateSupply', () => {
  const allRecords: TypedRecord[] = [
    vest, shippingPolicy, returnsPolicy, hoursPolicy,
    checkup, starterPlan, appointment, demoBooking,
  ];

  it('clinic supply: no product, no shipping policy, no plan; service/hours/appointment yes', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: allRecords, capability: clinic, now: NOW,
    });
    expect(supply.candidateIds.sort()).toEqual(
      ['rec_appt', 'rec_checkup', 'rec_hours'],
    );
    expect(supply.counts.excludedByCapability).toBe(5);
  });

  it('pet store supply: product + policies, no plan/booking/service', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: allRecords, capability: petStore, now: NOW,
    });
    expect(supply.candidateIds.sort()).toEqual(
      ['rec_hours', 'rec_returns', 'rec_shipping', 'rec_vest'],
    );
  });

  it('saas supply: plan + demo, no product/shipping', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: allRecords, capability: saas, now: NOW,
    });
    expect(supply.candidateIds).toContain('rec_starter');
    expect(supply.candidateIds).toContain('rec_demo');
    expect(supply.candidateIds).not.toContain('rec_vest');
    expect(supply.candidateIds).not.toContain('rec_shipping');
  });

  it('candidates carry no prices, currency, buy URL or description', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: allRecords, capability: petStore, now: NOW,
    });
    const json = JSON.stringify(supply.candidates);
    expect(json).not.toContain('5995');
    expect(json).not.toContain('priceCents');
    expect(json).not.toContain('AUD');
    expect(json).not.toContain('buy');
    const vestCandidate = supply.candidates.find((c) => c.id === 'rec_vest');
    expect(vestCandidate?.optionLabels).toEqual(['single XL', 'pack2 XL']);
    expect(Object.keys(vestCandidate ?? {}).sort()).toEqual(
      ['fromSession', 'id', 'kind', 'optionLabels', 'title'],
    );
  });

  it('bounded at 40 with deterministic truncation; larger cap clamps', () => {
    const many: TypedRecord[] = Array.from({ length: 60 }, (_, i) => ({
      ...vest,
      ...base(`rec_p${String(i).padStart(2, '0')}`, `Product ${String(i).padStart(2, '0')}`),
      kind: 'product' as const,
      productId: `product-${i}`,
    }));
    const supply = buildCandidateSupply({
      tenantId: TENANT, records: many, capability: petStore,
      cap: 500, now: NOW,
    });
    expect(supply.cap).toBe(MAX_CANDIDATES);
    expect(supply.candidates).toHaveLength(40);
    expect(supply.counts.truncated).toBe(20);
    expect(supply.candidateIds[0]).toBe('rec_p00');
    expect(supply.candidateIds[39]).toBe('rec_p39');
  });

  it('retrieval ranking orders first; session records flagged, never invented', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT,
      records: [vest, shippingPolicy, returnsPolicy],
      capability: petStore,
      rankedRecordIds: ['rec_returns', 'rec_missing'],
      sessionRecordIds: ['rec_vest', 'rec_ghost'],
      now: NOW,
    });
    expect(supply.candidateIds[0]).toBe('rec_returns');
    expect(supply.candidates.find((c) => c.id === 'rec_vest')?.fromSession)
      .toBe(true);
    expect(supply.candidateIds).not.toContain('rec_ghost');
    expect(supply.counts.sessionIdsNotSupplied).toBe(1);
  });

  it('other-tenant, conflict/stale/expired and duplicate records excluded + counted', () => {
    const otherTenant = { ...vest, id: 'rec_other', tenantId: 'other-tenant' };
    const conflict = { ...vest, id: 'rec_conflict', status: 'conflict' as const };
    const stale = { ...vest, id: 'rec_stale', status: 'stale' as const };
    const expired = {
      ...vest, id: 'rec_expired', validUntil: '2026-12-31T00:00:00.000Z',
    };
    const lowConfidence = { ...vest, id: 'rec_lowconf', confidence: 0.4 };
    const supply = buildCandidateSupply({
      tenantId: TENANT,
      records: [vest, vest, otherTenant, conflict, stale, expired, lowConfidence],
      capability: petStore,
      now: NOW,
    });
    // Low-confidence active stays visible (clarify/handoff grounding);
    // claim grounding is the executor's canGroundClaim gate.
    expect(supply.candidateIds.sort()).toEqual(['rec_lowconf', 'rec_vest']);
    expect(supply.counts.excludedOtherTenant).toBe(1);
    expect(supply.counts.excludedInactiveOrExpired).toBe(3);
    expect(supply.counts.duplicatesDropped).toBe(1);
  });

  it('restaurant supply excludes returns policy, keeps shipping (delivery)', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT,
      records: [shippingPolicy, returnsPolicy, checkup],
      capability: restaurant,
      now: NOW,
    });
    expect(supply.candidateIds).toContain('rec_shipping');
    expect(supply.candidateIds).not.toContain('rec_returns');
  });
});
