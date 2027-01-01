/**
 * Phase 2 integration (2027-01-01) — planner slice A + executor
 * slice B end to end over the ONE canonical plan type
 * (typed-plan.ts): candidate supply (§3.2, price-free) ->
 * validateTypedPlan (§3.3) -> executePlan (§3.4) -> SubResults +
 * claim ledger (§3.5). A price-bearing plan is rejected by the
 * validator and never reaches the executor. Fixture data only;
 * no chat/answer path involved.
 */
import { describe, expect, it, vi } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  PolicyRecord, ProductRecord, TypedRecord,
} from '../catalogue/typed-records';
import {
  buildCandidateSupply, validateTypedPlan,
  type PlanSpan, type TypedPlan,
} from '../catalogue/typed-plan';
import {
  executePlan, type QuoteResult,
} from '../catalogue/typed-executor';

const TENANT = 'fixture-tenant-integrate';
const NOW = '2027-01-01T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });

function base(id: string, title: string) {
  return {
    id, tenantId: TENANT, title,
    sourceUrl: `https://fixture.example/${id}`,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}

const vest: ProductRecord = {
  ...base('rec_vest', 'Dog Cooling Vest'), kind: 'product',
  productId: 'dog-cooling-vest',
  options: [
    {
      optionId: 'opt_vest_single', form: 'single', units: 1,
      variant: null, priceCents: 5995, currency: 'AUD',
      compareAtCents: null, availability: 'in-stock',
    },
    {
      optionId: 'opt_vest_pack2', form: 'pack2', units: 2,
      variant: null, priceCents: 9995, currency: 'AUD',
      compareAtCents: null, availability: 'in-stock',
    },
  ],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: null, buyUrl: 'https://fixture.example/buy/vest',
  description: null,
};

const mat: ProductRecord = {
  ...base('rec_mat', 'Cooling Mat'), kind: 'product',
  productId: 'cooling-mat',
  options: [{
    optionId: 'opt_mat_single', form: 'single', units: 1,
    variant: null, priceCents: 3495, currency: 'AUD',
    compareAtCents: null, availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: null, buyUrl: 'https://fixture.example/buy/mat',
  description: null,
};

const shipping: PolicyRecord = {
  ...base('rec_shipping', 'Shipping policy'), kind: 'policy',
  topic: 'shipping', freeShipping: true, shippingCents: null,
  currency: null, shippingScope: 'Australia-wide',
  dispatchDays: [1, 3], deliveryDays: [7, 17],
  returnWindowDays: null, exchangeWindowDays: null,
  conditions: [], sale: null, hours: null, contact: null,
  statement: 'Free shipping Australia-wide. Dispatch 1-3 business days.',
};

const records: TypedRecord[] = [vest, mat, shipping];

function spanOf(message: string, text: string): PlanSpan {
  const start = message.indexOf(text);
  if (start < 0) throw new Error(`fixture span not in message: ${text}`);
  return { start, end: start + text.length, text };
}

const MESSAGE = 'do vest aur teen mat ka total aur delivery kab hogi';

function compoundPlan(): TypedPlan {
  const sub = (
    id: string, text: string,
    intent: TypedPlan['subrequests'][number]['intent'],
    extra: Partial<TypedPlan['subrequests'][number]> = {},
  ): TypedPlan['subrequests'][number] => ({
    id, span: spanOf(MESSAGE, text), intent, candidateIds: [],
    quantity: null, variant: null, policyTopic: null,
    bookingKind: null, negated: false, confidence: 0.9, ...extra,
  });
  return {
    version: 1, language: 'roman-urdu', unresolvedSpans: [],
    subrequests: [
      sub('s1', 'do vest', 'quantity-total', {
        candidateIds: ['rec_vest'], quantity: 2,
      }),
      sub('s2', 'teen mat ka total', 'quantity-total', {
        candidateIds: ['rec_mat'], quantity: 3,
      }),
      sub('s3', 'delivery kab hogi', 'policy', {
        candidateIds: ['rec_shipping'], policyTopic: 'shipping',
      }),
    ],
  };
}

describe('phase2 integrate: supply -> validated plan -> executor', () => {
  it('compound Roman Urdu basket executes with exact totals + ledger', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records, capability: petStore, now: NOW,
    });
    expect(supply.candidateIds).toEqual(
      expect.arrayContaining(['rec_vest', 'rec_mat', 'rec_shipping']),
    );
    // §3.2: the planner never sees a price.
    expect(JSON.stringify(supply.candidates)).not.toMatch(
      /priceCents|currency|5995|9995|3495/,
    );

    const validation = validateTypedPlan(compoundPlan(), {
      message: MESSAGE, candidates: supply.candidates,
      capability: petStore,
    });
    expect(validation.status).toBe('accepted');
    if (validation.status !== 'accepted') return;
    expect(validation.capabilityResponses).toEqual([]);

    const out = executePlan(validation.plan, records, {
      tenantId: TENANT, now: NOW,
    });
    expect(out.results.map((r) => r.kind)).toEqual(
      ['quote', 'quote', 'policy'],
    );
    const [vestQuote, matQuote] = out.results as QuoteResult[];
    // 2 vest = one 2-pack (9995), never 2 singles (11990).
    expect(vestQuote).toMatchObject({
      recordId: 'rec_vest', requestedQuantity: 2,
      totalCents: 9995, currency: 'AUD', exact: true,
    });
    // 3 mat = 3 x 3495.
    expect(matQuote).toMatchObject({
      recordId: 'rec_mat', requestedQuantity: 3,
      totalCents: 10485, currency: 'AUD', exact: true,
    });
    expect(out.results[2]).toMatchObject({
      kind: 'policy', topic: 'shipping',
    });
    // Basket: 9995 + 10485, shipping never folded in.
    expect(out.basket).toMatchObject({
      kind: 'basket-total', totalCents: 20480, currency: 'AUD',
      includesShipping: false,
    });
    expect(out.declineEvents).toEqual([]);

    // Ledger (§3.5): every claimId named by a result/basket
    // resolves, and every printed money total is a ledger claim.
    const ledgerIds = new Set(out.ledger.map((c) => c.claimId));
    for (const result of out.results) {
      for (const claimId of result.claimIds) {
        expect(ledgerIds.has(claimId)).toBe(true);
      }
    }
    for (const claimId of out.basket?.claimIds ?? []) {
      expect(ledgerIds.has(claimId)).toBe(true);
    }
    const moneyClaims = out.ledger
      .filter((c) => c.priceCents !== undefined)
      .map((c) => c.priceCents);
    expect(moneyClaims).toEqual(
      expect.arrayContaining([9995, 10485, 20480]),
    );
    const basketClaim = out.ledger.find((c) => c.field === 'basketTotal');
    expect(basketClaim).toMatchObject({
      priceCents: 20480, currency: 'AUD',
    });
    expect(basketClaim?.operands?.length).toBeGreaterThan(0);
  });

  it('price-bearing plan is rejected before the executor runs', () => {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records, capability: petStore, now: NOW,
    });
    const raw = compoundPlan() as unknown as Record<string, any>;
    raw.subrequests[0].priceCents = 5995;

    const runExecutor = vi.fn(executePlan);
    const validation = validateTypedPlan(raw, {
      message: MESSAGE, candidates: supply.candidates,
      capability: petStore,
    });
    expect(validation.status).toBe('invalid');
    if (validation.status === 'invalid') {
      expect(validation.errors.join(' ')).toMatch(/priceCents/);
    }
    // The seam contract: only an accepted normalized plan may be
    // executed — an invalid plan has no plan to hand over.
    if (validation.status !== 'invalid') {
      runExecutor(validation.plan, records, { tenantId: TENANT, now: NOW });
    }
    expect(runExecutor).not.toHaveBeenCalled();
  });
});
