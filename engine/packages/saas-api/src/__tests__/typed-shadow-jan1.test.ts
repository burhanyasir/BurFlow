/**
 * Typed-plan shadow wiring (2027-01-01, spec §3/§5.6).
 * off = typed path not invoked; shadow = legacy answer stands
 * byte-identical, diff logged; live fail-safes to shadow until
 * the Phase 4 canary. Fixture records only, no chat route, no
 * network, paisa 0.
 */
import { describe, expect, it, vi } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  PlanRecord, PolicyRecord, ProductRecord, TypedRecord,
} from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan, extractMoneyAmounts,
  runTypedShadowTurn,
} from '../services/typed-shadow';

const TENANT = 'fixture-tenant-shadow';
const NOW = '2027-01-01T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });
const saas = capabilityConfigForVertical('saas');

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

function plan(id: string, title: string, cents: number): PlanRecord {
  return {
    ...base(id, title), kind: 'plan', planId: title.toLowerCase(),
    options: [{
      optionId: `${id}-monthly`, period: 'monthly',
      priceCents: cents, currency: 'USD', caveat: null,
    }],
    features: [], trialDays: null, seatsIncluded: null, perSeat: false,
  };
}
const plans: PlanRecord[] = [
  plan('rec-plan-free', 'Free', 0),
  plan('rec-plan-starter', 'Starter', 2900),
  plan('rec-plan-pro', 'Pro', 4900),
  plan('rec-plan-advanced', 'Advanced', 9900),
];

const records: TypedRecord[] = [vest, mat, shipping];

describe('typed shadow: mode reader', () => {
  it('off: typed path not invoked at all, no log', async () => {
    const loader = vi.fn(() => records);
    const planner = vi.fn(() => { throw new Error('must not run'); });
    const log = vi.fn();
    const legacy = 'Legacy answer A$249.80';
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat', legacyAnswer: legacy,
      tenantId: TENANT, capability: petStore,
      records: loader, planner, log, env: {},
    });
    expect(r.requestedMode).toBe('off');
    expect(r.ran).toBe(false);
    expect(loader).not.toHaveBeenCalled();
    expect(planner).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(legacy).toBe('Legacy answer A$249.80');
  });

  it('invalid mode value resolves to off', async () => {
    const loader = vi.fn(() => records);
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat', legacyAnswer: 'x',
      tenantId: TENANT, capability: petStore, records: loader,
      env: { BURFLOW_TYPED_PLAN_MODE: 'banana' },
    });
    expect(r.requestedMode).toBe('off');
    expect(r.ran).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it('live fail-safes to shadow with explicit deferral flag', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT, capability: petStore, records, log,
      env: { BURFLOW_TYPED_PLAN_MODE: 'live' }, now: NOW,
    });
    expect(r.requestedMode).toBe('live');
    expect(r.effectiveMode).toBe('shadow');
    expect(r.liveCutoverDeferred).toBe(true);
    expect(r.classification).toBe('legacy-wrong');
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0].liveCutoverDeferred).toBe(true);
  });
});

describe('typed shadow: diff classification', () => {
  it('basket: legacy A$249.80 vs record A$229.85 = legacy-wrong, diff logged', async () => {
    const log = vi.fn();
    const legacy = 'Your total is A$249.80 for 2 vests and 2 mats.';
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat', legacyAnswer: legacy,
      tenantId: TENANT, capability: petStore, records, log,
      mode: 'shadow', now: NOW,
    });
    expect(r.ran).toBe(true);
    expect(r.classification).toBe('legacy-wrong');
    expect(r.logRecord?.typedTotal)
      .toEqual({ cents: 22985, currency: 'AUD' });
    expect(r.logRecord?.legacyAmounts)
      .toContainEqual({ cents: 24980, currency: 'AUD' });
    expect(r.logRecord?.typedStatus).toBe('verified');
    expect(log).toHaveBeenCalledOnce();
    // Legacy reply is the caller's to send, untouched.
    expect(legacy).toBe('Your total is A$249.80 for 2 vests and 2 mats.');
    expect(r).not.toHaveProperty('answer');
  });

  it('basket: legacy already states A$229.85 = match', async () => {
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Basket total: A$229.85 with free shipping.',
      tenantId: TENANT, capability: petStore, records,
      mode: 'shadow', now: NOW,
    });
    expect(r.classification).toBe('match');
  });

  it('buy-vest decline (legacy money-free) vs typed quote = legacy-wrong', async () => {
    const r = await runTypedShadowTurn({
      message: 'buy 1 vest',
      legacyAnswer: "Sorry, that is not listed.",
      tenantId: TENANT, capability: petStore, records,
      mode: 'shadow', now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    expect(r.logRecord?.typedTotal)
      .toEqual({ cents: 5995, currency: 'AUD' });
  });

  it('roman-urdu basket binds and verifies the same total', async () => {
    const r = await runTypedShadowTurn({
      message: 'do vest aur do mat',
      legacyAnswer: 'Total A$249.80 hoga.',
      tenantId: TENANT, capability: petStore, records,
      mode: 'shadow', now: NOW,
    });
    expect(r.classification).toBe('legacy-wrong');
    expect(r.logRecord?.typedTotal)
      .toEqual({ cents: 22985, currency: 'AUD' });
  });

  it('plan pricing: typed ladder amounts logged beside legacy amounts', async () => {
    const r = await runTypedShadowTurn({
      message: 'what is your pricing?',
      legacyAnswer: 'Free $0, Starter $29, Growth $59, Advanced $99.',
      tenantId: TENANT, capability: saas, records: plans,
      mode: 'shadow', now: NOW,
    });
    expect(r.logRecord?.typedStatus).toBe('verified');
    const typed = r.logRecord?.typedAmounts as Array<{ cents: number }>;
    expect(typed.map((a) => a.cents)).toEqual(
      expect.arrayContaining([0, 2900, 4900, 9900]));
    expect(r.logRecord?.legacyAmounts).toContainEqual(
      { cents: 5900, currency: null });
  });

  it('other-tenant records never quote (tenant isolation)', async () => {
    const foreign = records.map((r) => ({ ...r, tenantId: 'other' }));
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT, capability: petStore, records: foreign,
      mode: 'shadow', now: NOW,
    });
    expect(r.logRecord?.typedTotal).toBeNull();
    expect(r.classification).not.toBe('legacy-wrong');
  });
});

describe('typed shadow: failure never touches legacy', () => {
  it('records loader throws: logged incident, no throw, legacy stands', async () => {
    const log = vi.fn();
    const legacy = 'Legacy A$249.80';
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat', legacyAnswer: legacy,
      tenantId: TENANT, capability: petStore,
      records: () => { throw new Error('db down'); },
      log, mode: 'shadow', now: NOW,
    });
    expect(r.classification).toBe('unclassified');
    expect(r.logRecord?.basis).toBe('typed-shadow-error');
    expect(log).toHaveBeenCalledOnce();
    expect(legacy).toBe('Legacy A$249.80');
  });

  it('injected planner throws: deterministic fallback still measures', async () => {
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT, capability: petStore, records,
      planner: () => { throw new Error('llm down'); },
      mode: 'shadow', now: NOW,
    });
    expect(r.logRecord?.usedFallbackPlan).toBe(true);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('planner hangs: bounded timeout, fallback measures, legacy stands', async () => {
    const started = Date.now();
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT, capability: petStore, records,
      planner: () => new Promise(() => { /* never resolves */ }),
      mode: 'shadow', now: NOW, timeoutMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.logRecord?.usedFallbackPlan).toBe(true);
    expect(r.classification).toBe('legacy-wrong');
  });

  it('records loader hangs: bounded timeout logged, no throw', async () => {
    const started = Date.now();
    const r = await runTypedShadowTurn({
      message: '2 vest and 2 mat',
      legacyAnswer: 'Total A$249.80',
      tenantId: TENANT, capability: petStore,
      records: () => new Promise<TypedRecord[]>(() => { /* hang */ }),
      mode: 'shadow', now: NOW, timeoutMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.logRecord?.basis).toBe('typed-shadow-error');
    expect(r.logRecord?.errorName).toBe('TypedShadowTimeoutError');
  });

  it('visitor span with money/link never appears verbatim in the log', async () => {
    const log = vi.fn();
    const r = await runTypedShadowTurn({
      message: 'is it $999 at https://evil.example/x or what',
      legacyAnswer: 'Let me check that for you.',
      tenantId: TENANT, capability: petStore, records, log,
      mode: 'shadow', now: NOW,
    });
    const logged = JSON.stringify(log.mock.calls[0][0]);
    expect(logged).not.toContain('$999');
    expect(logged).not.toContain('evil.example');
    expect(JSON.stringify(r.logRecord)).not.toContain('evil.example');
  });
});

describe('deterministic planner + amount extraction', () => {
  it('basket plan: two quantity-total subrequests, spans exact', () => {
    const message = '2 vest and 2 mat';
    const p = buildDeterministicTypedPlan({ message, records });
    expect(p.subrequests.map((s) => [
      s.intent, s.candidateIds[0], s.quantity, s.span.text,
    ])).toEqual([
      ['quantity-total', 'rec-vest', 2, '2 vest'],
      ['quantity-total', 'rec-mat', 2, '2 mat'],
    ]);
    expect(p.unresolvedSpans).toEqual([]);
  });

  it('modifier-only mention never binds a product', () => {
    const p = buildDeterministicTypedPlan({
      message: 'something cooling please', records,
    });
    expect(p.subrequests.every(
      (s) => s.candidateIds.length === 0)).toBe(true);
  });

  it('extractMoneyAmounts: symbols, codes, bare dollar', () => {
    expect(extractMoneyAmounts('A$229.85, $29, EUR 49.00, £10'))
      .toEqual([
        { cents: 22985, currency: 'AUD' },
        { cents: 2900, currency: null },
        { cents: 4900, currency: 'EUR' },
        { cents: 1000, currency: 'GBP' },
      ]);
  });
});
