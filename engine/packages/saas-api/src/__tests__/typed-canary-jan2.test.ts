/**
 * Typed-plan canary serving (2027-01-02, Phase 4 gate slice B).
 * ONLY a per-tenant override of 'live' may serve the typed
 * answer; env live stays shadow fail-safe. Grounded/clarify
 * serves whole with cards/options; error/timeout/handoff falls
 * back to legacy unchanged. Shadow diff logging retained.
 * Fixture records only, paisa 0, checkout untouched.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'http';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type {
  ProductRecord, TypedRecord,
} from '@conversation-engine/saas-core';
import { runTypedCanaryTurn } from '../services/typed-shadow';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

const TENANT = 'fixture-tenant-canary';
const NOW = '2027-01-02T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });

function base(id: string, title: string, tenantId = TENANT) {
  return {
    id, tenantId, title,
    sourceUrl: `https://fixture.example/products/${id}`,
    sourceHash: 'fixture-hash', sourceKind: 'shopify-feed' as const,
    observedAt: NOW, validUntil: null, confidence: 0.95,
    ownerApproved: false, status: 'active' as const,
  };
}

function product(
  id: string, title: string, priceCents: number,
  extra: Partial<ProductRecord> = {}, tenantId = TENANT,
): ProductRecord {
  return {
    ...base(id, title, tenantId), kind: 'product',
    productId: title.toLowerCase(),
    options: [{
      optionId: `${id}-single`, form: 'single', units: 1,
      variant: null, priceCents, currency: 'AUD',
      compareAtCents: null, availability: 'in-stock',
    }],
    compareAtCents: null, availability: 'in-stock',
    imageUrl: `https://fixture.example/${id}.jpg`,
    buyUrl: `https://fixture.example/products/${id}`,
    description: null, ...extra,
  };
}

// 2 vest = 2-pack A$99.95; 2 mat = 2 x A$64.95; basket A$229.85.
const vest = product('rec-vest', 'Dog Cooling Vest', 5995, {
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
});
const coolingMat = product('rec-cooling-mat', 'Pet Cooling Mat', 6495);
const litterMat = product('rec-litter-mat', 'Cat Litter Mat', 3495);
const records: TypedRecord[] = [vest, coolingMat];
const ambiguousRecords: TypedRecord[] = [vest, coolingMat, litterMat];

const LEGACY_WRONG = 'Your total is A$249.80 for 2 vests and 2 mats.';

describe('typed canary: serving gate', () => {
  it('tenant override live serves the typed basket + cards, shadow log retained', async () => {
    const log = vi.fn();
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records, log,
      tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.canaryEligible).toBe(true);
    expect(r.effectiveMode).toBe('live');
    expect(r.liveCutoverDeferred).toBe(false);
    expect(r.served).toBe(true);
    expect(r.fallbackReason).toBeNull();
    expect(r.answer?.text).toContain('A$229.85');
    expect(r.answer?.text).not.toContain('A$249.80');
    expect(r.answer?.productCards.map((c) => c.title)).toEqual(
      expect.arrayContaining(['Dog Cooling Vest', 'Pet Cooling Mat']));
    expect(r.answer?.productCards.every((c) => c.url)).toBe(true);
    // Shadow measurement retained on the served turn.
    expect(r.classification).toBe('legacy-wrong');
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toMatchObject({
      event: 'typed-shadow', served: true, canaryEligible: true,
      classification: 'legacy-wrong',
    });
  });

  it('env live does NOT serve (fail-safe shadow), even when typed is right', async () => {
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records,
      tenantOverride: null,
      env: { BURFLOW_TYPED_PLAN_MODE: 'live' }, now: NOW,
    });
    expect(r.canaryEligible).toBe(false);
    expect(r.effectiveMode).toBe('shadow');
    expect(r.liveCutoverDeferred).toBe(true);
    expect(r.served).toBe(false);
    expect(r.answer).toBeNull();
    expect(r.fallbackReason).toBe('live-deferred-not-tenant-override');
    expect(r.classification).toBe('legacy-wrong');
  });

  it('tenant shadow measures only; tenant off is the kill switch over env live', async () => {
    const shadow = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records,
      tenantOverride: 'shadow',
      env: { BURFLOW_TYPED_PLAN_MODE: 'live' }, now: NOW,
    });
    expect(shadow.served).toBe(false);
    expect(shadow.effectiveMode).toBe('shadow');
    expect(shadow.answer).toBeNull();

    const loader = vi.fn(() => records);
    const off = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records: loader,
      tenantOverride: 'off',
      env: { BURFLOW_TYPED_PLAN_MODE: 'live' }, now: NOW,
    });
    expect(off.served).toBe(false);
    expect(off.effectiveMode).toBe('off');
    expect(off.ran).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it('tenant live wins over env shadow/off (override precedence)', async () => {
    const r = await runTypedCanaryTurn({
      message: 'buy 1 vest', legacyAnswer: 'Sorry, that is not listed.',
      tenantId: TENANT, capability: petStore, records,
      tenantOverride: 'live',
      env: { BURFLOW_TYPED_PLAN_MODE: 'off' }, now: NOW,
    });
    expect(r.served).toBe(true);
    expect(r.answer?.text).toContain('A$59.95');
    expect(r.answer?.text).toContain(
      'https://fixture.example/products/rec-vest');
  });

  it('clarify is a valid served answer: bare mat asks which mat, with options', async () => {
    const r = await runTypedCanaryTurn({
      message: 'mat price?', legacyAnswer: 'The mat is A$64.95.',
      tenantId: TENANT, capability: petStore,
      records: ambiguousRecords,
      tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.served).toBe(true);
    expect(r.answer?.segmentKinds).toContain('clarify-ambiguous');
    expect(r.answer?.text).toMatch(/which one/i);
    expect(r.answer?.suggestedOptions).toEqual(
      expect.arrayContaining(['Pet Cooling Mat', 'Cat Litter Mat']));
    // A clarify never quotes one mat's price as the answer.
    expect(r.answer?.text).not.toContain('A$64.95');
    expect(r.answer?.text).not.toContain('A$34.95');
  });
});

describe('typed canary: fallback to legacy unchanged', () => {
  it('uncovered handoff segment falls back whole (no mid-turn mixing)', async () => {
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 spaceship', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records,
      tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.served).toBe(false);
    expect(r.answer).toBeNull();
    expect(r.fallbackReason).toBe('uncovered-handoff');
    expect(r.logRecord?.served).toBe(false);
  });

  it('records loader throws: typed-error fallback, no throw', async () => {
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore,
      records: () => { throw new Error('db down'); },
      tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.served).toBe(false);
    expect(r.answer).toBeNull();
    expect(r.fallbackReason).toBe('typed-error');
  });

  it('records loader hangs: bounded typed-timeout fallback', async () => {
    const started = Date.now();
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore,
      records: () => new Promise<TypedRecord[]>(() => { /* hang */ }),
      tenantOverride: 'live', env: {}, now: NOW, timeoutMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.served).toBe(false);
    expect(r.fallbackReason).toBe('typed-timeout');
  });

  it('other-tenant records never serve (tenant isolation)', async () => {
    const foreign = records.map((r) => ({ ...r, tenantId: 'other' }));
    const r = await runTypedCanaryTurn({
      message: '2 vest and 2 mat', legacyAnswer: LEGACY_WRONG,
      tenantId: TENANT, capability: petStore, records: foreign,
      tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.served).toBe(false);
    expect(r.answer).toBeNull();
  });
});

// ─── Chat route wiring ───────────────────────────────────────────

describe('typed canary: chat route', () => {
  let server: http.Server | undefined;
  let port = 0;
  const savedEnv = process.env.BURFLOW_TYPED_PLAN_MODE;

  afterEach(async () => {
    vi.mocked(executePipeline).mockReset();
    if (savedEnv === undefined) delete process.env.BURFLOW_TYPED_PLAN_MODE;
    else process.env.BURFLOW_TYPED_PLAN_MODE = savedEnv;
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start(override: string | null, typed: TypedRecord[]) {
    const conversationRepo = {
      findBySession: () => null,
      create: (_t: string, s: string) => ({ id: `conv_${s}`, messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const messageRepo = { create: () => {}, listOperatorAfter: () => [] };
    const usageRepo = {
      getOrCreate: () => ({ costUsd: 0 }),
      incrementMessages: () => {},
      incrementTokens: () => {},
      incrementCost: () => {},
      incrementUsage: () => {},
    };
    const widgetConfigRepo = {
      get: () => ({
        businessProfile: { business_type: 'pet store', vertical: 'pet' },
        companyName: 'Fixture Pets',
        allowedDomains: ['fixture.example'],
      }),
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = TENANT; next();
    });
    app.use('/api/chat', createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any,
      undefined,
      {
        typedRecords: () => typed,
        typedPlanModeOverride: () => override,
      },
      undefined, undefined, widgetConfigRepo as any,
    ));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function request(message: string, sessionId: string) {
    return new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let json: any = null;
            try { json = JSON.parse(raw || '{}'); } catch { /* keep null */ }
            resolve({ status: res.statusCode || 0, json });
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ message, sessionId }));
    });
  }

  const legacyResult = () => ({
    response: LEGACY_WRONG, strategy: 'answer', mood: 'neutral',
    trustScore: 0, buyingIntentScore: 0, stage: 'discovery',
    composition: {}, policy: {}, latencyMs: 5,
    quickReplies: [{ id: 'legacy-chip', label: 'Legacy chip' }],
    uiState: { buttons: [{ id: 'legacy-btn', label: 'Legacy' }] },
    cta: { primaryCTA: 'pricing', label: 'Legacy CTA', link: 'https://legacy.example' },
    suggestedOptions: ['Legacy option'],
    productCards: [{ title: 'Legacy Card', price: 'A$249.80' }],
    citations: [{ title: 'Legacy citation' }],
  }) as any;

  it('tenant live: typed answer + cards replace legacy whole', async () => {
    delete process.env.BURFLOW_TYPED_PLAN_MODE;
    start('live', records);
    vi.mocked(executePipeline).mockResolvedValue(legacyResult());
    const res = await request('2 vest and 2 mat', 'canary-live');
    expect(res.status).toBe(200);
    expect(res.json.response).toContain('A$229.85');
    expect(res.json.response).not.toContain('A$249.80');
    expect(res.json.productCards.map((c: any) => c.title)).toEqual(
      expect.arrayContaining(['Dog Cooling Vest', 'Pet Cooling Mat']));
    expect(res.json.suggestedOptions).toEqual([]);
    expect(res.json.quickReplies).toEqual([]);
    expect(res.json.cta).toBeNull();
  });

  it('env live + no tenant override: legacy stands byte-identical', async () => {
    process.env.BURFLOW_TYPED_PLAN_MODE = 'live';
    start(null, records);
    vi.mocked(executePipeline).mockResolvedValue(legacyResult());
    const res = await request('2 vest and 2 mat', 'canary-env-live');
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(LEGACY_WRONG);
    expect(res.json.productCards).toEqual(
      [{ title: 'Legacy Card', price: 'A$249.80' }]);
    expect(res.json.suggestedOptions).toEqual(['Legacy option']);
  });

  it('tenant live + uncovered ask: legacy stands', async () => {
    delete process.env.BURFLOW_TYPED_PLAN_MODE;
    start('live', records);
    vi.mocked(executePipeline).mockResolvedValue(legacyResult());
    const res = await request('2 vest and 2 spaceship', 'canary-handoff');
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(LEGACY_WRONG);
  });

  it('tenant live + bare mat: clarify served with options', async () => {
    delete process.env.BURFLOW_TYPED_PLAN_MODE;
    start('live', ambiguousRecords);
    vi.mocked(executePipeline).mockResolvedValue(legacyResult());
    const res = await request('mat price?', 'canary-clarify');
    expect(res.status).toBe(200);
    expect(res.json.response).toMatch(/which one/i);
    expect(res.json.suggestedOptions).toEqual(
      expect.arrayContaining(['Pet Cooling Mat', 'Cat Litter Mat']));
  });
});
