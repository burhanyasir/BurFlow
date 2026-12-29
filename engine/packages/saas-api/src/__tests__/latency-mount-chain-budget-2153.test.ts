import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { publicChatAuth, requireAllowedOrigin, invalidateWidgetAuthCache } from '../middleware/auth';
import { requireTenant, invalidateTenantCache } from '../middleware/tenant';
import { createQuotaGuard } from '../middleware/quota-guard';
import { createChatMountBudget } from '../middleware/chat-load';
import { mintWidgetToken } from '../utils/widget-token';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Latency hunt 2153, 2026-12-28. Residual from lat2053: the shared
 * 7s pre-brain budget anchored at chat-handler start, but the mount
 * chain in front of the handler — publicChatAuth tenant resolve,
 * requireTenant row read, requireAllowedOrigin tenant+widget-config,
 * quota subscription (fresh every POST) + count — ran ~5 sequential
 * async-pool ops with NO shared bound. Each op carries pool queue
 * wait (connectionTimeoutMillis 4s) + query_timeout 5s, pool max 5
 * vs 20 in-flight turns, and no SSE chunk is sent until the handler
 * runs, so a wedged/slow mount stage held the turn past the
 * widget's 25s stream idle attempt; the JSON retry re-entered the
 * same saturated pool and the visitor ended in generic
 * "temporarily unavailable". A slow-but-working mount (3s x 5)
 * likewise pushed handler-start + 19s turn budget past the ladder.
 *
 * Fix contract: one anchor stamped at mount entry. Every mount
 * stage pool op races the remaining shared pre-brain budget (7s
 * default, same budget lat2053 gave the handler); an exhausted
 * budget dispatches nothing further into the pool and the stage
 * answers the coded CHAT_BUSY terminal the widget already renders
 * as honest busy copy + Try again — never a silent hang, never a
 * masked 401/500/generic 503. The chat handler inherits the mount
 * anchor, so pre-brain + pipeline budgets cover mount time too.
 * Mounts without the budget middleware (dashboard, behaviour,
 * handoff) keep exact prior semantics: the race helper no-ops
 * when no deadline is stamped on the request.
 */

const SECRET = 'synthetic-test-secret-lat2153';
const POOL = { dialect: 'postgres' } as any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hang = () => new Promise<never>(() => {});

let server: http.Server | undefined;
beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.WIDGET_SECRET = SECRET;
  delete process.env.ALLOW_DEMO_SEED;
  invalidateWidgetAuthCache();
  invalidateTenantCache();
});
afterEach(async () => {
  if (server) {
    (server as any).closeAllConnections?.();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
  vi.mocked(executePipeline).mockReset();
});

function request(port: number, headers: Record<string, string> = {}, body: any = { message: 'hi' }, timeoutMs = 2500) {
  const started = Date.now();
  return new Promise<{ status: number; body: any; elapsedMs: number }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/chat/', method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed: any = raw;
          try { parsed = JSON.parse(raw); } catch { /* keep raw */ }
          resolve({ status: res.statusCode || 0, body: parsed, elapsedMs: Date.now() - started });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error(`no response within ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function tokenFor(tenantId: string) {
  const now = Math.floor(Date.now() / 1000);
  return mintWidgetToken({ tenantId, type: 'widget', iat: now, exp: now + 1800 }, SECRET);
}

/**
 * The /api/chat mount chain as wired in index.ts (load guards are
 * sync and omitted): budget -> publicChatAuth -> requireTenant ->
 * requireAllowedOrigin -> quota -> handler. Stage behaviour is
 * injected per test; defaults are fast.
 */
function mountChain(tenantId: string, stages: {
  tenantResolve?: () => Promise<any>;   // publicChatAuth + origin resolve (cached between)
  tenantRow?: () => Promise<any>;       // requireTenant row read
  widgetConfig?: () => Promise<any>;    // requireAllowedOrigin config read
  subscription?: () => Promise<any>;    // quota subscription read
  conversations?: () => Promise<number>; // quota count read
  budgetMs?: number;
} = {}) {
  const tenant = { id: tenantId, slug: `${tenantId}-slug`, subscriptionStatus: 'active' };
  let resolveCalls = 0;
  const tenantRepo: any = {
    findByIdOrSlugAsync: vi.fn(async () => {
      resolveCalls++;
      // Call 1 = publicChatAuth resolve, call 2 = requireTenant row,
      // origin resolve is served from the auth cache.
      if (resolveCalls === 1 && stages.tenantResolve) return stages.tenantResolve();
      if (resolveCalls === 2 && stages.tenantRow) return stages.tenantRow();
      return tenant;
    }),
    findByIdAsync: vi.fn(async () => tenant),
    findById: vi.fn(() => tenant),
    findBySlug: vi.fn(() => tenant),
  };
  const configRepo: any = {
    getAsync: vi.fn(async () => (stages.widgetConfig ? stages.widgetConfig() : { allowedDomains: [] })),
    get: vi.fn(() => ({ allowedDomains: [] })),
  };
  const getSubscription = vi.fn(async () =>
    (stages.subscription ? stages.subscription() : { plan: 'pro', status: 'active' }));
  const getCurrentMonthConversations = vi.fn(async () =>
    (stages.conversations ? stages.conversations() : 0));
  const quota = createQuotaGuard({ getSubscription, getCurrentMonthConversations });

  const app = express();
  app.use(express.json());
  app.use('/api/chat',
    createChatMountBudget({ budgetMs: stages.budgetMs ?? 700 }),
    publicChatAuth('jwt-secret-lat2153', undefined, tenantRepo, undefined, POOL),
    requireTenant(tenantRepo, { asyncDb: POOL }),
    requireAllowedOrigin(configRepo, tenantRepo, POOL),
    quota,
    (_req: any, res: any) => res.json({ ok: true }));
  server = app.listen(0);
  return {
    port: (server.address() as any).port as number,
    tenantRepo, configRepo, getSubscription, getCurrentMonthConversations,
  };
}

const expectBusy = (r: { status: number; body: any; elapsedMs: number }) => {
  expect(r.status).toBe(503);
  expect(r.body.code).toBe('CHAT_BUSY');
  expect(typeof r.body.message).toBe('string');
  expect(r.body.message.length).toBeGreaterThan(0);
  expect(r.elapsedMs).toBeLessThan(2000);
};

describe('mount-chain shared budget — wedged stage cannot hold the turn past the ladder', () => {
  it('auth tenant resolve hangs: coded busy terminal inside the budget', async () => {
    const { port } = mountChain('tenant-lat2153-auth', { tenantResolve: hang });
    expectBusy(await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-auth') }));
  });

  it('requireTenant row read hangs: coded busy terminal, not next(err) 500', async () => {
    const { port } = mountChain('tenant-lat2153-tenant', { tenantRow: hang });
    expectBusy(await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-tenant') }));
  });

  it('origin widget-config read hangs: coded busy terminal inside the budget', async () => {
    const { port } = mountChain('tenant-lat2153-origin', { widgetConfig: hang });
    expectBusy(await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-origin') }));
  });

  it('quota subscription read hangs: coded busy terminal, not generic quota 503', async () => {
    const { port } = mountChain('tenant-lat2153-quota', { subscription: hang });
    expectBusy(await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-quota') }));
  });

  it('cumulative slow stages share one budget; later stages are never dispatched', async () => {
    const slow = async () => { await sleep(300); return undefined; };
    const tenant = { id: 'tenant-lat2153-cum', slug: 'cum-slug', subscriptionStatus: 'active' };
    const { port, getSubscription } = mountChain('tenant-lat2153-cum', {
      budgetMs: 700,
      tenantResolve: async () => { await slow(); return tenant; },
      tenantRow: async () => { await slow(); return tenant; },
      // Third stage crosses the 700ms budget (600ms already spent):
      // it must time out into the busy terminal instead of adding
      // its full 300ms, and quota must never be dispatched.
      widgetConfig: async () => { await slow(); return { allowedDomains: [] }; },
    });
    expectBusy(await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-cum') }));
    expect(getSubscription).not.toHaveBeenCalled();
  });

  it('fast path unchanged: every stage dispatched, handler reached', async () => {
    const { port, getSubscription } = mountChain('tenant-lat2153-fast');
    const r = await request(port, { 'x-widget-token': tokenFor('tenant-lat2153-fast') });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(getSubscription).toHaveBeenCalled();
  });

  it('chat handler inherits the mount anchor: pre-brain budget includes mount time', async () => {
    vi.mocked(executePipeline).mockResolvedValue({
      response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
      buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
      isFallback: false, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
      cta: null, suggestedOptions: [], productCards: [], citations: [],
    } as any);
    const CONV = { id: 'conv1', messageCount: 0, sessionState: 'ai_managed' };
    const createAsync = vi.fn(async (d: any) => ({ id: 'msg', ...d }));
    const app = express();
    app.use(express.json());
    // Mount chain already spent 6.5s of the 7s pre-brain budget
    // before the handler started (slow auth/tenant/origin/quota).
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = 'tenant-lat2153-anchor';
      req.chatTurnStartedAt = Date.now() - 6500;
      req.chatMountBudgetMs = 7000;
      next();
    });
    app.use('/api/chat', createChatRoutes(
      {
        findBySessionAsync: vi.fn(async () => { await sleep(1200); return CONV; }),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      } as any,
      {
        createAsync,
        create: vi.fn((d: any) => ({ id: 'msg', ...d })),
        findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
        findTurnByIdempotencyKey: vi.fn(() => null),
      } as any,
      {
        getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
        getOrCreate: vi.fn(() => ({ costUsd: 0 })),
        incrementMessagesAsync: vi.fn(async () => undefined),
        incrementUsageAsync: vi.fn(async () => undefined),
      } as any,
      undefined, undefined, undefined, undefined,
      { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) } as any,
      undefined, POOL,
      { preBrainBudgetMs: 7000 },
    ) as any);
    server = app.listen(0);
    const port = (server.address() as any).port as number;
    const r = await request(port, {}, { message: 'hello there', sessionId: 'session_lat2153' }, 4000);
    expect(r.status).toBe(200);
    expect(r.body.response).toBe('ok');
    // Only ~500ms of pre-brain budget remained at handler start, so
    // the 1.2s conversation lookup times out into the degraded path
    // instead of holding the turn; persistence is not dispatched.
    expect(r.elapsedMs).toBeLessThan(1000);
    expect(createAsync).not.toHaveBeenCalled();
  });
});
