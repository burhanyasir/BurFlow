/**
 * Phase 3 slice B (2027-01-01) — claim-ledger verifier (§3.5)
 * + §3.6 fault-injection seam. Renderer is simulated as plain
 * segments; planner/validator/executor are the real Phase 2
 * modules where the seam is exercised. Fixture data only.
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
  executePlan, type Claim, type ExecutorOutput,
} from '../catalogue/typed-executor';
import {
  handoffText, runGuardedTypedTurn, verifyRenderedReply,
  type RenderedSegment,
} from '../catalogue/typed-verifier';

const TENANT = 'fixture-tenant-verifier';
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
  statement: 'Free shipping Australia-wide.',
};
const records: TypedRecord[] = [vest, mat, shipping];
const MESSAGE = 'do vest aur teen mat ka total aur delivery kab hogi';
function spanOf(text: string): PlanSpan {
  const start = MESSAGE.indexOf(text);
  return { start, end: start + text.length, text };
}
function compoundPlan(): TypedPlan {
  const sub = (
    id: string, text: string,
    intent: TypedPlan['subrequests'][number]['intent'],
    extra: Partial<TypedPlan['subrequests'][number]> = {},
  ): TypedPlan['subrequests'][number] => ({
    id, span: spanOf(text), intent, candidateIds: [],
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
function executeCompound(): { plan: TypedPlan; out: ExecutorOutput } {
  const supply = buildCandidateSupply({
    tenantId: TENANT, records, capability: petStore, now: NOW,
  });
  const validation = validateTypedPlan(compoundPlan(), {
    message: MESSAGE, candidates: supply.candidates,
    capability: petStore,
  });
  if (validation.status === 'invalid') throw new Error('fixture plan invalid');
  return {
    plan: validation.plan,
    out: executePlan(validation.plan, records, { tenantId: TENANT, now: NOW }),
  };
}
function goodSegments(out: ExecutorOutput): RenderedSegment[] {
  const basketClaim = out.ledger.find((c) => c.field === 'basketTotal');
  return [
    {
      subrequestId: 's1', recordId: 'rec_vest',
      text: 'Dog Cooling Vest: 2 × A$49.98 = A$99.95 for the 2-pack.',
      claimIds: out.results[0].claimIds,
    },
    {
      subrequestId: 's2', recordId: 'rec_mat',
      text: 'Cooling Mat: 3 × A$34.95 = A$104.85.',
      claimIds: out.results[1].claimIds,
    },
    {
      subrequestId: 's3', recordId: 'rec_shipping',
      text: 'Free shipping Australia-wide. Dispatch in 1-3 business '
        + 'days, delivery in 7-17 days.',
      claimIds: out.results[2].claimIds,
    },
    {
      subrequestId: 'basket',
      text: 'Basket total: A$204.80 (shipping not included).',
      claimIds: basketClaim ? [basketClaim.claimId] : [],
    },
  ];
}

describe('verifier: grounded replies pass', () => {
  it('compound basket + policy verifies against the real ledger', () => {
    const { plan, out } = executeCompound();
    // Note: A$49.98 per-unit is NOT in the ledger (pack is
    // A$99.95) — a renderer printing it must fail, so the good
    // segment below uses only ledger money.
    const segments = goodSegments(out);
    segments[0].text = 'Dog Cooling Vest 2-pack: A$99.95.';
    const result = verifyRenderedReply({
      segments, ledger: out.ledger, plan,
      expectedSubrequestIds: out.results.map((r) => r.subrequestId),
      now: NOW,
    });
    expect(result.status).toBe('verified');
    expect(result.text).toContain('A$204.80');
    expect(result.incident).toBeNull();
  });

  it('per-unit derived price not in ledger fails (no invented maths)', () => {
    const { plan, out } = executeCompound();
    const result = verifyRenderedReply({
      segments: goodSegments(out), ledger: out.ledger, plan,
      expectedSubrequestIds: ['s1', 's2', 's3'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status !== 'handoff') return;
    expect(result.incident.offending).toContainEqual(
      expect.objectContaining({ kind: 'money', cents: 4998 }));
    expect(result.text).not.toContain('A$');
  });

  it('equation operands ground (count × unit = total)', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_mat',
      field: 'total', value: 10485, priceCents: 10485, currency: 'AUD',
      operands: [{
        optionId: 'opt_mat_single', count: 3,
        priceCentsEach: 3495, currency: 'AUD',
      }],
    }];
    const result = verifyRenderedReply({
      segments: [{
        subrequestId: 's1',
        text: '3 × A$34.95 = A$104.85 for 3 items.',
      }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(result.status).toBe('verified');
  });

  it('ledger date grounds in rendered date formats', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_sale',
      field: 'sale.endsAt', value: '2027-01-31T00:00:00.000Z',
    }];
    for (const text of [
      'Sale ends 31 January 2027.', 'Sale ends January 31, 2027.',
      'Sale ends 2027-01-31.',
    ]) {
      expect(verifyRenderedReply({
        segments: [{ subrequestId: 's1', text }],
        ledger, expectedSubrequestIds: ['s1'], now: NOW,
      }).status).toBe('verified');
    }
  });
});

describe('verifier: fault injection on rendered text', () => {
  it('tampered basket total A$249.80 vs ledger 22985 => whole-reply handoff', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c9', subrequestId: 's1',
      subrequestIds: ['s1', 's2'], recordId: null,
      field: 'basketTotal', value: 22985, priceCents: 22985,
      currency: 'AUD',
      operands: [
        { optionId: 'opt_vest_pack2', count: 1, priceCentsEach: 9995, currency: 'AUD' },
        { optionId: 'opt_mat_single', count: 2, priceCentsEach: 6495, currency: 'AUD' },
      ],
    }];
    const result = verifyRenderedReply({
      segments: [
        { subrequestId: 's1', text: 'Vest 2-pack: A$99.95.' },
        {
          subrequestId: 'basket',
          text: 'Basket total: A$249.80.',
          claimIds: ['s1:c9'],
        },
      ],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status !== 'handoff') return;
    // Whole reply replaced: no surviving grounded sentence.
    expect(result.text).not.toContain('99.95');
    expect(result.text).not.toContain('249.80');
    expect(result.text.toLowerCase()).not.toContain('temporarily unavailable');
    expect(result.incident.offending).toContainEqual(
      expect.objectContaining({ kind: 'money', cents: 24980, currency: 'AUD' }));
    expect(result.incident.ledger).toEqual(ledger);
  });

  it('swapped product-price binding fails even though both prices exist', () => {
    const { plan, out } = executeCompound();
    const segments = goodSegments(out);
    segments[0].text = 'Dog Cooling Vest 2-pack: A$104.85.'; // mat total
    segments[1].text = 'Cooling Mat: A$99.95.'; // vest total
    const result = verifyRenderedReply({
      segments, ledger: out.ledger, plan,
      expectedSubrequestIds: ['s1', 's2', 's3'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status !== 'handoff') return;
    const money = result.incident.offending.filter((o) => o.kind === 'money');
    expect(money.map((o) => o.segmentSubrequestId).sort()).toEqual(['s1', 's2']);
  });

  it('currency mismatch fails (US$ printed, AUD ledger)', () => {
    const { out } = executeCompound();
    const result = verifyRenderedReply({
      segments: [{ subrequestId: 's1', text: 'Vest 2-pack: US$99.95.' }],
      ledger: out.ledger, expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(result.status).toBe('handoff');
  });

  it('invented deadline fails when sale has no end date claim', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_sale',
      field: 'sale', value: 'Summer Sale',
    }];
    for (const text of [
      'Summer Sale ends 31 January 2027 — order now!',
      'Summer Sale ends tonight!',
    ]) {
      const result = verifyRenderedReply({
        segments: [{ subrequestId: 's1', text }],
        ledger, expectedSubrequestIds: ['s1'], now: NOW,
      });
      expect(result.status).toBe('handoff');
      if (result.status === 'handoff') {
        expect(result.incident.offending[0].kind).toBe('date');
      }
    }
  });

  it('dropped subrequest segment fails', () => {
    const { plan, out } = executeCompound();
    const segments = goodSegments(out);
    segments[0].text = 'Dog Cooling Vest 2-pack: A$99.95.';
    const dropped = segments.filter((s) => s.subrequestId !== 's3');
    const result = verifyRenderedReply({
      segments: dropped, ledger: out.ledger, plan,
      expectedSubrequestIds: ['s1', 's2', 's3'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status !== 'handoff') return;
    expect(result.incident.offending).toContainEqual(
      expect.objectContaining({
        kind: 'missing-segment', segmentSubrequestId: 's3',
      }));
  });

  it('unledgered link, percent, quantity and duration each fail', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_vest',
      field: 'option.single.price', value: 5995,
      priceCents: 5995, currency: 'AUD',
    }];
    for (const text of [
      'Vest A$59.95 — buy at https://evil.example/buy',
      'Vest A$59.95, now 20% off!',
      'Vest A$59.95 for 5 items.',
      'Vest A$59.95, arrives in 2 days.',
    ]) {
      expect(verifyRenderedReply({
        segments: [{ subrequestId: 's1', text }],
        ledger, expectedSubrequestIds: ['s1'], now: NOW,
      }).status).toBe('handoff');
    }
    // CTA link declared on the segment is checked too.
    expect(verifyRenderedReply({
      segments: [{
        subrequestId: 's1', text: 'Vest A$59.95.',
        links: ['https://fixture.example/buy/vest'],
      }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    }).status).toBe('handoff');
  });

  it('quantity claim does not ground a percent (field-aware binding)', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_vest',
      field: 'quantity', value: 20,
    }];
    expect(verifyRenderedReply({
      segments: [{ subrequestId: 's1', text: 'Now 20% off!' }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    }).status).toBe('handoff');
  });

  it('ledgered link grounds; unknown declared claimId fails', () => {
    const ledger: Claim[] = [
      {
        claimId: 's1:c1', subrequestId: 's1', recordId: 'rec_vest',
        field: 'buyUrl', value: 'https://fixture.example/buy/vest',
      },
    ];
    expect(verifyRenderedReply({
      segments: [{
        subrequestId: 's1', text: 'Order here.',
        links: ['https://fixture.example/buy/vest'],
        claimIds: ['s1:c1'],
      }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    }).status).toBe('verified');
    const bad = verifyRenderedReply({
      segments: [{
        subrequestId: 's1', text: 'Order here.', claimIds: ['s1:nope'],
      }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(bad.status).toBe('handoff');
    if (bad.status === 'handoff') {
      expect(bad.incident.offending[0].kind).toBe('unknown-claim-id');
    }
  });

  it('tampered ledger (operands do not sum) never grounds', () => {
    const ledger: Claim[] = [{
      claimId: 's1:c1', subrequestId: 's1', recordId: null,
      field: 'basketTotal', value: 24980, priceCents: 24980,
      currency: 'AUD',
      operands: [
        { optionId: 'a', count: 1, priceCentsEach: 9995, currency: 'AUD' },
        { optionId: 'b', count: 2, priceCentsEach: 6495, currency: 'AUD' },
      ],
    }];
    const result = verifyRenderedReply({
      segments: [{ subrequestId: 's1', text: 'Total A$249.80.' }],
      ledger, expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status === 'handoff') {
      expect(result.incident.offending[0].kind).toBe('ledger-inconsistent');
    }
  });

  it('banned failure phrase in rendered text fails; malformed input handoffs', () => {
    const banned = verifyRenderedReply({
      segments: [{
        subrequestId: 's1',
        text: 'Sorry, that is temporarily unavailable.',
      }],
      ledger: [], expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(banned.status).toBe('handoff');
    const malformed = verifyRenderedReply({
      segments: undefined as unknown as RenderedSegment[],
      ledger: null as unknown as Claim[], now: NOW,
    });
    expect(malformed.status).toBe('handoff');
    expect(malformed.text).toBe(handoffText({}));
  });

  it('incident carries no visitor span text (no PII)', () => {
    const { plan, out } = executeCompound();
    const result = verifyRenderedReply({
      segments: [{ subrequestId: 's1', text: 'Vest A$1.00.' }],
      ledger: out.ledger, plan,
      expectedSubrequestIds: ['s1'], now: NOW,
    });
    expect(result.status).toBe('handoff');
    if (result.status !== 'handoff') return;
    expect(JSON.stringify(result.incident)).not.toContain(MESSAGE);
    expect(result.incident.plan?.subrequests).toHaveLength(3);
  });
});

describe('§3.6 seam fault injection', () => {
  function seamDeps(overrides: Record<string, unknown> = {}) {
    const supply = buildCandidateSupply({
      tenantId: TENANT, records, capability: petStore, now: NOW,
    });
    return {
      planner: async () => compoundPlan(),
      validate: (raw: unknown) => validateTypedPlan(raw, {
        message: MESSAGE, candidates: supply.candidates,
        capability: petStore,
      }),
      execute: (plan: TypedPlan) => executePlan(plan, records, {
        tenantId: TENANT, now: NOW,
      }),
      render: (out: ExecutorOutput) => {
        const segments = goodSegments(out);
        segments[0].text = 'Dog Cooling Vest 2-pack: A$99.95.';
        return segments;
      },
      locale: 'roman-urdu',
      now: NOW,
      ...overrides,
    };
  }

  it('happy path verifies end to end', async () => {
    const result = await runGuardedTypedTurn(seamDeps());
    expect(result.status).toBe('verified');
    expect(result.text).toContain('A$204.80');
    expect(result.usedFallbackPlan).toBe(false);
  });

  it('planner timeout => handoff, executor never runs', async () => {
    const execute = vi.fn(seamDeps().execute);
    const result = await runGuardedTypedTurn(seamDeps({
      planner: () => new Promise(() => { /* never resolves */ }),
      plannerTimeoutMs: 20,
      execute,
    }));
    expect(result.status).toBe('handoff');
    expect(execute).not.toHaveBeenCalled();
    expect(result.incident?.reasons).toContain('planner-timeout');
    expect(result.text.toLowerCase()).not.toContain('temporarily unavailable');
  });

  it('planner invalid JSON => handoff; valid JSON string parses', async () => {
    const bad = await runGuardedTypedTurn(seamDeps({
      planner: async () => '{"version":1, broken',
    }));
    expect(bad.status).toBe('handoff');
    expect(bad.incident?.reasons).toContain('planner-invalid-json');
    const good = await runGuardedTypedTurn(seamDeps({
      planner: async () => JSON.stringify(compoundPlan()),
    }));
    expect(good.status).toBe('verified');
  });

  it('unknown candidate IDs => unresolved handoff segment, rest verifies', async () => {
    const plan = compoundPlan();
    plan.subrequests[1].candidateIds = ['rec_does_not_exist'];
    const result = await runGuardedTypedTurn(seamDeps({
      planner: async () => plan,
      render: (out: ExecutorOutput) => out.results.map((r) => ({
        subrequestId: r.subrequestId,
        text: r.kind === 'quote'
          ? `Total A$${(r.totalCents / 100).toFixed(2)}.`
          : r.kind === 'policy'
            ? 'Free shipping Australia-wide.'
            : 'Is hisse par team confirm karegi.',
        claimIds: r.claimIds,
      })),
    }));
    expect(result.validationStatus).toBe('accepted-with-unresolved');
    expect(result.status).toBe('verified');
    expect(result.text).toContain('A$99.95');
    expect(result.text).not.toContain('A$104.85');
  });

  it('executor throw => handoff with stage=execute', async () => {
    const result = await runGuardedTypedTurn(seamDeps({
      execute: () => { throw new Error('boom with visitor text'); },
    }));
    expect(result.status).toBe('handoff');
    expect(result.incident?.stage).toBe('execute');
    expect(JSON.stringify(result.incident)).not.toContain('visitor text');
  });

  it('renderer throw / malformed segments => handoff', async () => {
    const thrown = await runGuardedTypedTurn(seamDeps({
      render: () => { throw new Error('template missing'); },
    }));
    expect(thrown.status).toBe('handoff');
    expect(thrown.incident?.stage).toBe('render');
    const malformed = await runGuardedTypedTurn(seamDeps({
      render: () => 'a plain string' as unknown as RenderedSegment[],
    }));
    expect(malformed.status).toBe('handoff');
  });

  it('invalid plan uses deterministic fallback plan when supplied', async () => {
    const priceBearing = compoundPlan() as unknown as Record<string, any>;
    priceBearing.subrequests[0].priceCents = 5995;
    const result = await runGuardedTypedTurn(seamDeps({
      planner: async () => priceBearing,
      fallbackPlan: async () => compoundPlan(),
    }));
    expect(result.status).toBe('verified');
    expect(result.usedFallbackPlan).toBe(true);
    expect(result.incident?.reasons.join()).toContain('plan-invalid');
  });

  it('tampered rendered total through the seam => handoff + incident', async () => {
    const result = await runGuardedTypedTurn(seamDeps({
      render: (out: ExecutorOutput) => {
        const segments = goodSegments(out);
        segments[0].text = 'Dog Cooling Vest 2-pack: A$99.95.';
        segments[3].text = 'Basket total: A$249.80.';
        return segments;
      },
    }));
    expect(result.status).toBe('handoff');
    expect(result.incident?.stage).toBe('verify');
    expect(result.text).not.toContain('249.80');
  });
});
