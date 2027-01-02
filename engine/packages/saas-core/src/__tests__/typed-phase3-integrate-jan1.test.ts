/**
 * Phase 3 integration (2027-01-01) — renderer slice A + verifier
 * slice B + eval runner, unified: candidate supply -> validate
 * -> execute -> render (en + roman-urdu) -> ONE canonical
 * verifier (verifyRenderedReply) over the renderer's own
 * segments. Executor ledgers buyUrl/contact link claims so a
 * legit CTA verifies and an unledgered link still hands off.
 * Tampered rendered total => whole-reply handoff. Capability
 * cross-vertical (dentist shipping, store appointment) renders
 * + verifies with no leak. Fixture data only; chat/answer path
 * untouched, flag default off, nothing imports this yet.
 */
import { describe, expect, it } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  PolicyRecord, ProductRecord, TypedRecord,
} from '../catalogue/typed-records';
import {
  buildCandidateSupply, validateTypedPlan,
  type PlanSpan, type TypedPlan,
} from '../catalogue/typed-plan';
import { executePlan } from '../catalogue/typed-executor';
import { renderExecution } from '../catalogue/typed-renderer';
import {
  runGuardedTypedTurn, verifyRenderedReply,
} from '../catalogue/typed-verifier';

const TENANT = 'fixture-tenant-phase3';
const NOW = '2027-01-01T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });
const clinic = capabilityConfigForVertical('clinic');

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
  buyUrl: 'https://fixture.example/buy/vest', description: null,
};

// 2 vest = 2-pack A$99.95; 2 mat = 2 x A$64.95; basket A$229.85.
const mat: ProductRecord = {
  ...base('rec-mat', 'Cooling Mat'), kind: 'product',
  productId: 'cooling mat',
  options: [{
    optionId: 'mat-single', form: 'single', units: 1, variant: null,
    priceCents: 6495, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: null, buyUrl: 'https://fixture.example/buy/mat',
  description: null,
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

const contact: PolicyRecord = {
  ...base('rec-contact', 'Contact'), kind: 'policy', topic: 'contact',
  freeShipping: null, shippingCents: null, currency: null,
  shippingScope: null, dispatchDays: null, deliveryDays: null,
  returnWindowDays: null, exchangeWindowDays: null, conditions: [],
  sale: null, hours: null,
  contact: {
    email: 'hello@fixture.example', phone: null, handle: null,
    contactPageUrl: 'https://fixture.example/contact',
  },
  statement: 'Contact us.',
};

const records: TypedRecord[] = [vest, mat, shipping, contact];

function spanOf(message: string, text: string): PlanSpan {
  const start = message.indexOf(text);
  if (start < 0) throw new Error(`fixture span not in message: ${text}`);
  return { start, end: start + text.length, text };
}

type Sub = TypedPlan['subrequests'][number];
function sub(
  message: string, id: string, text: string,
  intent: Sub['intent'], extra: Partial<Sub> = {},
): Sub {
  return {
    id, span: spanOf(message, text), intent, candidateIds: [],
    quantity: null, variant: null, policyTopic: null,
    bookingKind: null, negated: false, confidence: 0.9, ...extra,
  };
}

/** supply -> validate -> execute -> render -> canonical verify. */
function pipeline(
  message: string, plan: TypedPlan,
  capability = petStore, language = 'en',
) {
  const supply = buildCandidateSupply({
    tenantId: TENANT, records, capability, now: NOW,
  });
  const validation = validateTypedPlan(plan, {
    message, candidates: supply.candidates, capability,
  });
  expect(validation.status).not.toBe('invalid');
  if (validation.status === 'invalid') throw new Error('invalid plan');
  const output = executePlan(validation.plan, records, {
    tenantId: TENANT, now: NOW,
  });
  const reply = renderExecution(output, {
    language,
    capabilityResponses: validation.capabilityResponses,
  });
  // Renderer segments feed the canonical verifier directly —
  // no adapter, no second verifier.
  const verified = verifyRenderedReply({
    segments: reply.segments,
    ledger: output.ledger,
    plan: validation.plan,
    expectedSubrequestIds: output.results.map((r) => r.subrequestId),
    locale: language,
  });
  return { supply, validation, output, reply, verified };
}

function basketPlan(message: string, language: string): TypedPlan {
  const vestSpan = language === 'roman-urdu' ? 'do vest' : '2 vest';
  const matSpan = language === 'roman-urdu' ? 'do mat' : '2 mat';
  return {
    version: 1, language, unresolvedSpans: [],
    subrequests: [
      sub(message, 's1', vestSpan, 'quantity-total', {
        candidateIds: ['rec-vest'], quantity: 2,
      }),
      sub(message, 's2', matSpan, 'quantity-total', {
        candidateIds: ['rec-mat'], quantity: 2,
      }),
    ],
  };
}

describe('phase3 integrate: plan -> validate -> execute -> render -> verify', () => {
  it('basket 2 vest + 2 mat renders and verifies A$229.85 (en)', () => {
    const message = '2 vest and 2 mat';
    const { output, reply, verified } = pipeline(
      message, basketPlan(message, 'en'),
    );
    expect(reply.verification.ok).toBe(true);
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.segments.map((s) => s.subrequestId))
      .toEqual(['s1', 's2', 'basket']);
    expect(verified.status).toBe('verified');
    // Legit CTAs verify because the executor ledgers buyUrl,
    // bound to the quoted record only.
    const buyClaims = output.ledger.filter((c) => c.field === 'buyUrl');
    expect(buyClaims.map((c) => [c.recordId, c.value])).toEqual([
      ['rec-vest', 'https://fixture.example/buy/vest'],
      ['rec-mat', 'https://fixture.example/buy/mat'],
    ]);
    if (verified.status === 'verified') {
      for (const claim of buyClaims) {
        expect(verified.matchedClaimIds).toContain(claim.claimId);
      }
    }
  });

  it('basket renders and verifies in roman-urdu, same total', () => {
    const message = 'do vest aur do mat';
    const { reply, verified } = pipeline(
      message, basketPlan(message, 'roman-urdu'),
      petStore, 'roman-urdu',
    );
    expect(reply.locale).toBe('roman-urdu');
    expect(reply.text).toContain('Basket total: A$229.85');
    expect(reply.text).toContain('shipping shamil nahi');
    expect(reply.verification.ok).toBe(true);
    expect(verified.status).toBe('verified');
  });

  it('buy-vest renders single price + CTA and verifies', () => {
    const message = 'buy 1 vest';
    const plan: TypedPlan = {
      version: 1, language: 'en', unresolvedSpans: [],
      subrequests: [sub(message, 's1', message, 'quantity-total', {
        candidateIds: ['rec-vest'], quantity: 1,
      })],
    };
    const { reply, verified } = pipeline(message, plan);
    expect(reply.text).toContain('A$59.95');
    expect(reply.text)
      .toContain('Order here: https://fixture.example/buy/vest');
    expect(reply.text).not.toContain('A$99.95');
    expect(verified.status).toBe('verified');
  });

  it('contact email + page link verify from ledger link claims', () => {
    const message = 'contact details';
    const plan: TypedPlan = {
      version: 1, language: 'en', unresolvedSpans: [],
      subrequests: [sub(message, 's1', message, 'policy', {
        candidateIds: ['rec-contact'], policyTopic: 'contact',
      })],
    };
    const { output, reply, verified } = pipeline(message, plan);
    expect(reply.text).toContain('hello@fixture.example');
    expect(reply.text).toContain('https://fixture.example/contact');
    expect(output.ledger.some(
      (c) => c.field === 'contact.email'
        && c.value === 'hello@fixture.example',
    )).toBe(true);
    expect(verified.status).toBe('verified');
  });

  it('tampered rendered total => whole-reply handoff, no partial ship', () => {
    const message = '2 vest and 2 mat';
    const { output, reply } = pipeline(message, basketPlan(message, 'en'));
    const tampered = reply.segments.map((s) => ({
      ...s, text: s.text.replace('A$229.85', 'A$249.80'),
    }));
    const result = verifyRenderedReply({
      segments: tampered,
      ledger: output.ledger,
      expectedSubrequestIds: output.results.map((r) => r.subrequestId),
    });
    expect(result.status).toBe('handoff');
    expect(result.text).not.toContain('A$');
    expect(result.text).toContain('passed your question to the team');
    if (result.status === 'handoff') {
      expect(result.incident.offending).toContainEqual(
        expect.objectContaining({ kind: 'money', cents: 24980 }),
      );
    }
  });

  it('unledgered CTA link still fails even beside a legit reply', () => {
    const message = 'buy 1 vest';
    const plan: TypedPlan = {
      version: 1, language: 'en', unresolvedSpans: [],
      subrequests: [sub(message, 's1', message, 'quantity-total', {
        candidateIds: ['rec-vest'], quantity: 1,
      })],
    };
    const { output, reply } = pipeline(message, plan);
    const poisoned = reply.segments.map((s) => ({
      ...s,
      text: s.text.replace(
        'https://fixture.example/buy/vest',
        'https://evil.example/buy/vest',
      ),
      links: ['https://evil.example/buy/vest'],
    }));
    const result = verifyRenderedReply({
      segments: poisoned,
      ledger: output.ledger,
      expectedSubrequestIds: ['s1'],
    });
    expect(result.status).toBe('handoff');
    if (result.status === 'handoff') {
      expect(result.incident.offending.some((o) => o.kind === 'link'))
        .toBe(true);
    }
  });

  it('dentist asked shipping: capability rendered + verified, no leak', () => {
    const message = 'do you offer shipping';
    const plan: TypedPlan = {
      version: 1, language: 'en', unresolvedSpans: [],
      subrequests: [sub(message, 's1', message, 'policy', {
        policyTopic: 'shipping',
      })],
    };
    const { supply, validation, reply, verified } = pipeline(
      message, plan, clinic,
    );
    // Clinic supply never offers the shipping policy record.
    expect(supply.candidateIds).not.toContain('rec-shipping');
    expect(validation.capabilityResponses).toHaveLength(1);
    expect(reply.segments[0].kind).toBe('capability-decline');
    expect(reply.text)
      .toContain('Shipping is not something this business offers.');
    expect(reply.text).not.toContain('Australia-wide');
    expect(reply.text).not.toContain('A$');
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
    expect(verified.status).toBe('verified');
  });

  it('store asked appointment: capability rendered + verified, no leak', () => {
    const message = 'book an appointment';
    const plan: TypedPlan = {
      version: 1, language: 'en', unresolvedSpans: [],
      subrequests: [sub(message, 's1', message, 'booking', {
        bookingKind: 'appointment',
      })],
    };
    const { validation, reply, verified } = pipeline(message, plan);
    expect(validation.capabilityResponses).toHaveLength(1);
    expect(reply.segments[0].kind).toBe('capability-decline');
    expect(reply.text)
      .toContain('Bookings or appointments are not something this business offers.');
    expect(reply.text).not.toContain('A$');
    expect(reply.text).not.toContain('Dog Cooling Vest');
    expect(reply.text).not.toMatch(/temporarily unavailable/i);
    expect(verified.status).toBe('verified');
  });

  it('guarded seam with real deps verifies the basket end to end', async () => {
    const message = '2 vest and 2 mat';
    const supply = buildCandidateSupply({
      tenantId: TENANT, records, capability: petStore, now: NOW,
    });
    const result = await runGuardedTypedTurn({
      planner: () => basketPlan(message, 'en'),
      validate: (raw) => validateTypedPlan(raw, {
        message, candidates: supply.candidates, capability: petStore,
      }),
      execute: (plan) => executePlan(plan, records, {
        tenantId: TENANT, now: NOW,
      }),
      render: (execution, plan) => renderExecution(execution, {
        language: plan.language,
      }).segments,
    });
    expect(result.status).toBe('verified');
    expect(result.text).toContain('A$229.85');
    expect(result.usedFallbackPlan).toBe(false);
  });
});
