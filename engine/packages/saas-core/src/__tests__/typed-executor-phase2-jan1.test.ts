/**
 * Typed-plan executor Phase 2 slice B (2027-01-01) — spec §3.4/§3.5.
 * Deterministic executor for price / quantity-total / basket /
 * policy / plan-pricing over typed records: exact cents, pack-cover
 * maths, policy whole-or-decline, zero invented facts, zero dropped
 * subrequests, claim ledger for every printed fact. Fixture data
 * only — no live tenant facts, no chat-path wiring.
 */
import { describe, expect, it } from 'vitest';
import {
  PlanRecord, PolicyRecord, ProductRecord, ServiceRecord, TypedRecord,
} from '../catalogue/typed-records';
import {
  BasketResult, NonAnswerResult, PlanPricingResult, PolicyResult,
  PriceResult, QuoteResult, executePlan,
} from '../catalogue/typed-executor';
import type {
  PlanSubrequest, TypedPlan,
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

const mat: ProductRecord = {
  ...base('rec-mat', 'Cooling Mat'), kind: 'product',
  productId: 'cooling mat',
  options: [{
    optionId: 'mat-single', form: 'single', units: 1, variant: null,
    priceCents: 3495, currency: 'AUD', compareAtCents: null,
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
    features: [], trialDays: null, seatsIncluded: null, perSeat: false,
    ...extra,
  };
}

const starter = planRecord('rec-starter', 'Starter', 2900, 29000);
const pro = planRecord('rec-pro', 'Pro', 4900, 49000, { trialDays: 14 });
const free = planRecord('rec-free', 'Free', 0, null);

const consult: ServiceRecord = {
  ...base('rec-consult', 'Initial Consultation'), kind: 'service',
  serviceId: 'initial consultation',
  options: [{
    optionId: 'consult-1', label: 'Initial consultation',
    priceCents: 8000, currency: 'AUD', priceBasis: 'fixed',
  }],
  durationMinutes: 45, bookingOptionId: null, description: null,
};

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
    { version: 1, language: 'en', subrequests, unresolvedSpans: [], ...extra }, records, ctx,
  );
}

describe('quantity-total pack-cover (exact cents)', () => {
  it('4 vest = 2 x 2-pack, not 4 singles', () => {
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 4, span: { start: 0, end: 6, text: '4 vest' },
    })], [vest]);
    const quote = out.results[0] as QuoteResult;
    expect(quote.kind).toBe('quote');
    expect(quote.totalCents).toBe(19990);
    expect(quote.currency).toBe('AUD');
    expect(quote.exact).toBe(true);
    expect(quote.parts).toEqual([expect.objectContaining({
      optionId: 'vest-pack2', count: 2, priceCentsEach: 9995,
      subtotalCents: 19990,
    })]);
    expect(quote.equation).toContain('A$199.90');
    expect(out.basket).toBeNull();
  });

  it('3 vest = 2-pack + single (cheapest exact)', () => {
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 3,
    })], [vest]);
    const quote = out.results[0] as QuoteResult;
    expect(quote.totalCents).toBe(15990);
    expect(quote.parts.map((p) => p.optionId).sort())
      .toEqual(['vest-pack2', 'vest-single']);
  });

  it('pack-only product: qty 3 covered by 2 x pack2, surplus named', () => {
    const packOnly: ProductRecord = {
      ...vest, id: 'rec-packonly',
      options: [vest.options[1]],
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-packonly'], quantity: 3,
    })], [packOnly]);
    const quote = out.results[0] as QuoteResult;
    expect(quote.kind).toBe('quote');
    expect(quote.exact).toBe(false);
    expect(quote.unitsDelivered).toBe(4);
    expect(quote.surplusUnits).toBe(1);
    expect(quote.totalCents).toBe(19990);
    expect(out.ledger.some(
      (c) => c.field === 'unitsDelivered' && c.value === 4,
    )).toBe(true);
  });

  it('quantity-total without a stated quantity clarifies, never invents', () => {
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: null,
    })], [vest]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-ambiguous', reason: 'quantity-not-stated',
    });
  });

  it('invalid quantities clarify (0, fractional, over cap)', () => {
    for (const quantity of [0, 2.5, 1001, -1]) {
      const out = run([sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity,
      })], [vest]);
      expect(out.results[0]).toMatchObject({
        kind: 'clarify-ambiguous', reason: 'quantity-invalid',
      });
    }
  });

  it('variant not listed => not-listed naming the product, no price', () => {
    const sized: ProductRecord = {
      ...vest,
      options: vest.options.map((o) => ({ ...o, variant: 'M' })),
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 2, variant: 'XL',
    })], [sized]);
    expect(out.results[0]).toMatchObject({
      kind: 'not-listed', reason: 'variant-not-listed',
      titles: ['Dog Cooling Vest'],
    });
    expect(out.ledger.filter((c) => c.priceCents !== undefined))
      .toHaveLength(0);
  });

  it('out-of-stock options never quote', () => {
    const oos: ProductRecord = {
      ...vest,
      options: vest.options.map((o) => ({
        ...o, availability: 'out-of-stock' as const,
      })),
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 2,
    })], [oos]);
    expect(out.results[0]).toMatchObject({
      kind: 'not-listed', reason: 'out-of-stock',
    });
  });
});

describe('price intent', () => {
  it('lists single + pack options with ledger claims, compareAt separate', () => {
    const out = run([sub({ id: 's1', candidateIds: ['rec-vest'] })], [vest]);
    const price = out.results[0] as PriceResult;
    expect(price.kind).toBe('price');
    expect(price.options.map((o) => [o.label, o.priceCents]))
      .toEqual([['single', 5995], ['pack2', 9995]]);
    expect(price.options[0].compareAtCents).toBe(7995);
    expect(price.buyUrl).toBe('https://fixture.example/vest');
    const money = out.ledger.filter((c) => c.priceCents !== undefined);
    expect(money.map((c) => c.priceCents).sort((a, b) => a! - b!))
      .toEqual([5995, 7995, 9995]);
    expect(price.claimIds).toHaveLength(out.ledger.length);
  });

  it('price with quantity > 1 quotes the total instead of dropping qty', () => {
    const out = run([sub({
      id: 's1', candidateIds: ['rec-vest'], quantity: 2,
    })], [vest]);
    expect(out.results[0]).toMatchObject({
      kind: 'quote', totalCents: 9995, requestedQuantity: 2,
    });
  });

  it('service fixed price lists; quantity-total multiplies exactly', () => {
    const listed = run(
      [sub({ id: 's1', candidateIds: ['rec-consult'] })], [consult],
    );
    expect((listed.results[0] as PriceResult).options[0]).toMatchObject({
      priceCents: 8000, currency: 'AUD', priceBasis: 'fixed',
    });
    const total = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-consult'], quantity: 2,
    })], [consult]);
    expect(total.results[0]).toMatchObject({
      kind: 'quote', totalCents: 16000, currency: 'AUD',
    });
  });

  it('quote-only / from service prices never become a total', () => {
    const quoteOnly: ServiceRecord = {
      ...consult,
      options: [{
        optionId: 'c-q', label: 'Assessment', priceCents: null,
        currency: null, priceBasis: 'quote-only',
      }],
    };
    const out = run(
      [sub({ id: 's1', candidateIds: ['rec-consult'] })], [quoteOnly],
    );
    expect(out.results[0]).toMatchObject({
      kind: 'not-listed', reason: 'price-not-listed',
    });
    const from: ServiceRecord = {
      ...consult,
      options: [{ ...consult.options[0], priceBasis: 'from' }],
    };
    const fromTotal = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-consult'], quantity: 2,
    })], [from]);
    expect(fromTotal.results[0]).toMatchObject({
      kind: 'not-listed', reason: 'price-basis-from',
    });
  });
});

describe('basket aggregate', () => {
  it('2 vest + 2 mat = pack + 2 singles, one basket total, no shipping', () => {
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 2, span: { start: 0, end: 6, text: '2 vest' },
      }),
      sub({
        id: 's2', intent: 'quantity-total', candidateIds: ['rec-mat'],
        quantity: 2, span: { start: 7, end: 12, text: '2 mat' },
      }),
    ], [vest, mat]);
    expect((out.results[0] as QuoteResult).totalCents).toBe(9995);
    expect((out.results[1] as QuoteResult).totalCents).toBe(6990);
    const basket = out.basket as Extract<BasketResult, { kind: 'basket-total' }>;
    expect(basket).toMatchObject({
      kind: 'basket-total', totalCents: 16985, currency: 'AUD',
      includesShipping: false, lineSubrequestIds: ['s1', 's2'],
    });
    const claim = out.ledger.find((c) => c.field === 'basketTotal');
    expect(claim).toMatchObject({
      priceCents: 16985, currency: 'AUD', subrequestIds: ['s1', 's2'],
    });
    expect(claim!.operands!.reduce(
      (sum, o) => sum + o.count * o.priceCentsEach, 0,
    )).toBe(16985);
  });

  it('one unpriced line => partial naming it, NO partial total', () => {
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 2,
      }),
      sub({
        id: 's2', intent: 'quantity-total', candidateIds: ['rec-ghost'],
        quantity: 1,
      }),
    ], [vest]);
    expect(out.basket).toMatchObject({
      kind: 'basket-partial', reason: 'unpriced-lines',
      quotedLineSubrequestIds: ['s1'], unpricedLineSubrequestIds: ['s2'],
    });
    expect(out.ledger.some((c) => c.field === 'basketTotal')).toBe(false);
  });

  it('mixed currencies => partial, never a converted total', () => {
    const usdMat: ProductRecord = {
      ...mat,
      options: [{ ...mat.options[0], currency: 'USD' }],
    };
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 1,
      }),
      sub({
        id: 's2', intent: 'quantity-total', candidateIds: ['rec-mat'],
        quantity: 1,
      }),
    ], [vest, usdMat]);
    expect(out.basket).toMatchObject({
      kind: 'basket-partial', reason: 'mixed-currencies',
    });
  });

  it('compound: basket + policy in one plan, both answered in order', () => {
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 4,
      }),
      sub({
        id: 's2', intent: 'quantity-total', candidateIds: ['rec-mat'],
        quantity: 1,
      }),
      sub({
        id: 's3', intent: 'policy', candidateIds: ['rec-shipping'],
        policyTopic: 'shipping',
      }),
    ], [vest, mat, shipping]);
    expect(out.results.map((r) => r.kind))
      .toEqual(['quote', 'quote', 'policy']);
    expect(out.basket).toMatchObject({
      kind: 'basket-total', totalCents: 19990 + 3495,
    });
  });
});

describe('binding and conflicts', () => {
  it('span head-noun binds among candidates; no span => clarify titles', () => {
    const bound = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-mat', 'rec-vest'], quantity: 2,
      span: { start: 0, end: 6, text: '2 vest' },
    })], [vest, mat]);
    expect(bound.results[0]).toMatchObject({
      kind: 'quote', recordId: 'rec-vest', totalCents: 9995,
    });
    const ambiguous = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-mat', 'rec-vest'], quantity: 2,
      span: { start: 0, end: 9, text: '2 cooling' },
    })], [vest, mat]);
    const result = ambiguous.results[0] as NonAnswerResult;
    expect(result).toMatchObject({
      kind: 'clarify-ambiguous', reason: 'ambiguous-binding',
    });
    expect(result.titles.sort()).toEqual(['Cooling Mat', 'Dog Cooling Vest']);
  });

  it('duplicate identity at two prices => clarify-conflict, no winner', () => {
    const dupe: ProductRecord = {
      ...vest, id: 'rec-vest-dupe', title: 'Sale Dog Cooling Vest',
      options: [{
        ...vest.options[0], optionId: 'vest-dupe-single', priceCents: 8495,
      }],
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total',
      candidateIds: ['rec-vest', 'rec-vest-dupe'], quantity: 1,
    })], [vest, dupe]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-conflict', reason: 'duplicate-price-conflict',
    });
    expect(out.ledger.filter((c) => c.priceCents !== undefined))
      .toHaveLength(0);
  });

  it('conflict-status, stale, expired, low-confidence never quote', () => {
    const cases: Array<[Partial<ProductRecord>, string, string]> = [
      [{ status: 'conflict' }, 'clarify-conflict', 'record-conflict'],
      [{ status: 'stale' }, 'handoff-team', 'record-stale'],
      [{ validUntil: '2026-12-31T00:00:00.000Z' }, 'handoff-team', 'record-expired'],
      [{ confidence: 0.4 }, 'handoff-team', 'record-low-confidence'],
    ];
    for (const [patch, kind, reason] of cases) {
      const record = { ...vest, ...patch } as ProductRecord;
      const out = run([sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 2,
      })], [record]);
      expect(out.results[0]).toMatchObject({ kind, reason });
      expect(out.ledger.filter((c) => c.priceCents !== undefined))
        .toHaveLength(0);
    }
  });

  it('owner-approved low-confidence record grounds at 1.0', () => {
    const record: ProductRecord = {
      ...vest, confidence: 0.4, ownerApproved: true,
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 2,
    })], [record]);
    expect(out.results[0]).toMatchObject({ kind: 'quote', totalCents: 9995 });
  });

  it('unknown ID and other-tenant record are invisible handoffs', () => {
    const foreign: ProductRecord = { ...vest, tenantId: 'other-tenant' };
    for (const records of [[vest], [foreign]]) {
      const out = run([sub({
        id: 's1', intent: 'quantity-total',
        candidateIds: [records === undefined ? '' : 'rec-nope'],
        quantity: 2,
      })], records);
      expect(out.results[0]).toMatchObject({
        kind: 'handoff-team', reason: 'unknown-candidate', titles: [],
      });
    }
    const foreignOut = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 2,
    })], [foreign]);
    expect(foreignOut.results[0]).toMatchObject({
      kind: 'handoff-team', reason: 'unknown-candidate', titles: [],
    });
  });

  it('wrong-kind candidate (plan for a price ask) hands off, no leak', () => {
    const out = run([sub({ id: 's1', candidateIds: ['rec-pro'] })], [pro]);
    expect(out.results[0]).toMatchObject({
      kind: 'handoff-team', reason: 'candidate-kind-mismatch', titles: [],
    });
  });

  it('multi-currency options for one product clarify, no money claim', () => {
    const mixed: ProductRecord = {
      ...vest,
      options: [
        vest.options[0],
        { ...vest.options[1], currency: 'USD' },
      ],
    };
    const out = run([sub({
      id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
      quantity: 2,
    })], [mixed]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-ambiguous', reason: 'multiple-currencies',
    });
  });
});

describe('policy whole-or-decline', () => {
  it('shipping slots copied exactly; unstated slots named, not filled', () => {
    const out = run([sub({
      id: 's1', intent: 'policy', candidateIds: ['rec-shipping'],
      policyTopic: 'shipping',
    })], [shipping]);
    const policy = out.results[0] as PolicyResult;
    expect(policy.kind).toBe('policy');
    expect(policy.slots).toMatchObject({
      freeShipping: true, shippingScope: 'Australia-wide',
      dispatchDays: [1, 3], deliveryDays: [7, 17],
    });
    expect(policy.slots).not.toHaveProperty('returnWindowDays');
    expect(policy.notStated).toContain('returnWindowDays');
    expect(policy.notStated).toContain('shippingCents');
    expect(out.ledger.some(
      (c) => c.field === 'freeShipping' && c.value === true,
    )).toBe(true);
  });

  it('sale with no published end: no deadline claim, endsAt not stated', () => {
    const out = run([sub({
      id: 's1', intent: 'policy', candidateIds: ['rec-sale'],
      policyTopic: 'sale',
    })], [sale]);
    const policy = out.results[0] as PolicyResult;
    expect(policy.kind).toBe('policy');
    expect(policy.notStated).toContain('sale.endsAt');
    expect(out.ledger.some((c) => c.field === 'sale.endsAt')).toBe(false);
  });

  it('topic with no listed policy => not-listed, nothing invented', () => {
    const out = run([sub({
      id: 's1', intent: 'policy', candidateIds: ['rec-shipping'],
      policyTopic: 'returns',
    })], [shipping]);
    expect(out.results[0]).toMatchObject({
      kind: 'not-listed', reason: 'policy-not-listed',
    });
    expect(out.ledger).toHaveLength(0);
  });

  it('differing duplicate policies conflict whole; identical dedupe', () => {
    const conflicting: PolicyRecord = {
      ...shipping, id: 'rec-shipping-2', freeShipping: false,
      shippingCents: 995, currency: 'AUD',
      statement: 'Shipping A$9.95.',
    };
    const out = run([sub({
      id: 's1', intent: 'policy',
      candidateIds: ['rec-shipping', 'rec-shipping-2'],
      policyTopic: 'shipping',
    })], [shipping, conflicting]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-conflict', reason: 'policy-conflict',
    });
    expect(out.ledger).toHaveLength(0);

    const identical: PolicyRecord = { ...shipping, id: 'rec-shipping-3' };
    const deduped = run([sub({
      id: 's1', intent: 'policy',
      candidateIds: ['rec-shipping', 'rec-shipping-3'],
      policyTopic: 'shipping',
    })], [shipping, identical]);
    expect(deduped.results[0].kind).toBe('policy');
  });

  it('low-confidence policy prose declines whole, no partial slots', () => {
    const weak: PolicyRecord = { ...shipping, confidence: 0.6 };
    const out = run([sub({
      id: 's1', intent: 'policy', candidateIds: ['rec-shipping'],
      policyTopic: 'shipping',
    })], [weak]);
    expect(out.results[0]).toMatchObject({
      kind: 'handoff-team', reason: 'record-low-confidence',
    });
    expect(out.ledger).toHaveLength(0);
  });

  it('negated policy ask still returns the listed facts, flagged', () => {
    const out = run([sub({
      id: 's1', intent: 'policy', candidateIds: ['rec-shipping'],
      policyTopic: 'shipping', negated: true,
    })], [shipping]);
    expect(out.results[0]).toMatchObject({ kind: 'policy', negated: true });
  });
});

describe('plan pricing', () => {
  it('ladder sorted, annual saving code-computed, trial only if listed', () => {
    const out = run([sub({
      id: 's1', intent: 'plan-pricing',
      candidateIds: ['rec-pro', 'rec-free', 'rec-starter'],
    })], [pro, free, starter]);
    const result = out.results[0] as PlanPricingResult;
    expect(result.kind).toBe('plan-pricing');
    expect(result.plans.map((p) => p.title))
      .toEqual(['Free', 'Starter', 'Pro']);
    const starterEntry = result.plans[1];
    expect(starterEntry.annualSavingCents).toBe(2900 * 12 - 29000);
    expect(starterEntry.trialDays).toBeNull();
    expect(result.plans[2].trialDays).toBe(14);
    expect(result.plans[0].annualSavingCents).toBeNull();
    const saving = out.ledger.find(
      (c) => c.field === 'annualSaving' && c.recordId === 'rec-starter',
    );
    expect(saving).toMatchObject({ priceCents: 5800, currency: 'USD' });
    expect(out.ledger.some((c) => c.field === 'trialDays' && c.value === 14))
      .toBe(true);
    // No trial claim for plans that do not list one.
    expect(out.ledger.filter((c) => c.field === 'trialDays'))
      .toHaveLength(1);
  });

  it('conflicting duplicate ladder blocks the whole ladder', () => {
    const dupe = planRecord('rec-pro-dupe', 'Pro', 5900, null);
    const out = run([sub({
      id: 's1', intent: 'plan-pricing',
      candidateIds: ['rec-starter', 'rec-pro', 'rec-pro-dupe'],
    })], [starter, pro, dupe]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-conflict', reason: 'duplicate-price-conflict',
    });
    expect(out.ledger.filter((c) => c.priceCents !== undefined))
      .toHaveLength(0);
  });

  it('seat quantity clarifies instead of multiplying listed prices', () => {
    const out = run([sub({
      id: 's1', intent: 'plan-pricing', candidateIds: ['rec-pro'],
      quantity: 5,
    })], [pro]);
    expect(out.results[0]).toMatchObject({
      kind: 'clarify-ambiguous', reason: 'seat-quantity-not-derivable',
    });
  });

  it('annual not cheaper => no saving claim', () => {
    const flat = planRecord('rec-flat', 'Flat', 1000, 12000);
    const out = run([sub({
      id: 's1', intent: 'plan-pricing', candidateIds: ['rec-flat'],
    })], [flat]);
    const result = out.results[0] as PlanPricingResult;
    expect(result.plans[0].annualSavingCents).toBeNull();
    expect(out.ledger.some((c) => c.field === 'annualSaving')).toBe(false);
  });
});

describe('zero dropped, capability, ledger integrity', () => {
  it('every subrequest + unresolved span yields exactly one result', () => {
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 2,
      }),
      sub({ id: 's2', intent: 'booking', bookingKind: 'appointment' }),
      sub({ id: 's3', intent: 'out-of-scope' }),
      sub({ id: 's4', intent: 'sizing', candidateIds: ['rec-vest'] }),
    ], [vest], {
      unresolvedSpans: [{ start: 40, end: 55, text: 'aur kuch bhi' }],
    });
    // Booking/sizing with nothing listed are honest not-listed
    // (jan2 facet batch), no longer unsupported-intent handoffs.
    expect(out.results.map((r) => [r.subrequestId, r.kind])).toEqual([
      ['s1', 'quote'],
      ['s2', 'not-listed'],
      ['s3', 'decline-out-of-scope'],
      ['s4', 'not-listed'],
      ['unresolved-1', 'handoff-team'],
    ]);
    expect(out.results[4]).toMatchObject({
      reason: 'unresolved-span', spanText: 'aur kuch bhi',
    });
    expect(out.declineEvents.map((e) => e.subrequestId))
      .toEqual(['s2', 's3', 's4', 'unresolved-1']);
  });

  it('empty plan still yields a typed handoff, never silence', () => {
    const out = run([], [vest]);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({
      kind: 'handoff-team', reason: 'empty-plan',
    });
  });

  it('capability false declines deterministically per intent', () => {
    const ctx = {
      tenantId: TENANT, now: NOW,
      capabilities: { productQuote: false, planPricing: false, policy: false },
    };
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 2,
      }),
      sub({
        id: 's2', intent: 'policy', candidateIds: ['rec-shipping'],
        policyTopic: 'shipping',
      }),
      sub({ id: 's3', intent: 'plan-pricing', candidateIds: ['rec-pro'] }),
    ], [vest, shipping, pro], {}, ctx);
    expect(out.results.map((r) => r.kind)).toEqual([
      'capability-decline', 'capability-decline', 'capability-decline',
    ]);
    expect(out.ledger).toHaveLength(0);
  });

  it('ledger: every money claim exact cents + ISO currency, ids unique', () => {
    const out = run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 4,
      }),
      sub({
        id: 's2', intent: 'quantity-total', candidateIds: ['rec-mat'],
        quantity: 2,
      }),
      sub({ id: 's3', intent: 'plan-pricing', candidateIds: ['rec-pro'] }),
    ], [vest, mat, pro]);
    const ids = out.ledger.map((c) => c.claimId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const claim of out.ledger) {
      if (claim.priceCents !== undefined) {
        expect(Number.isInteger(claim.priceCents)).toBe(true);
        expect(claim.currency).toMatch(/^[A-Z]{3}$/);
      }
    }
    const total = out.ledger.find(
      (c) => c.field === 'total' && c.subrequestId === 's1',
    );
    expect(total!.operands!.reduce(
      (sum, o) => sum + o.count * o.priceCentsEach, 0,
    )).toBe(total!.priceCents);
    // Result claimIds all resolve into the ledger.
    const ledgerIds = new Set(ids);
    for (const result of out.results) {
      for (const claimId of result.claimIds) {
        expect(ledgerIds.has(claimId)).toBe(true);
      }
    }
  });

  it('deterministic: same plan + records => identical output', () => {
    const make = () => run([
      sub({
        id: 's1', intent: 'quantity-total', candidateIds: ['rec-vest'],
        quantity: 3,
      }),
      sub({
        id: 's2', intent: 'policy', candidateIds: ['rec-shipping'],
        policyTopic: 'shipping',
      }),
    ], [vest, shipping]);
    expect(JSON.stringify(make())).toBe(JSON.stringify(make()));
  });
});
