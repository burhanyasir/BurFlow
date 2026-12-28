import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import {
  publicChatAuth, requireAllowedOrigin, guardPublicWidgetRoutes,
  invalidateWidgetAuthCache,
} from '../middleware/auth';
import { requireTenant, invalidateTenantCache } from '../middleware/tenant';
import { createChatMountBudget } from '../middleware/chat-load';
import { createQuotaGuard } from '../middleware/quota-guard';
import { createRateLimit } from '../middleware/rate-limit';
import { mintWidgetToken } from '../utils/widget-token';
import { createWidgetRoutes } from '../routes/widget';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';
import { createWidgetHandoffHandler } from '../routes/widget-handoff';

/**
 * Latency hunt 2253, 2026-12-28. Residual from lat2153: the shared
 * 7s mount budget was stamped only on /api/chat. The other public
 * widget mounts a visitor depends on — token mint
 * (GET /api/widget/public-token, guard + handler tenant/config
 * reads), behaviour ingest (auth + tenant + origin + pool insert)
 * and handoff (auth + origin + sync lead/handoff writes) — ran the
 * same sequential pool ops unstamped, so a wedged stage held the
 * request until the widget's own 15-30s client timeout (token
 * exchange dead bubble + 60s retry, behaviour flush requeue,
 * handoff form error with the lead possibly never recorded), and
 * the guard's budget-expiry flag was dropped into a generic 503.
 *
 * Fix contract: stamp the same shared budget on all three mounts;
 * every stage/handler pool op races the remaining budget (thunk:
 * exhausted dispatches nothing — in particular the sync handoff
 * writes never start on an exhausted budget); expiry answers the
 * coded CHAT_BUSY terminal (503 + Retry-After) the widget already
 * treats as transient. Real verdicts are never masked: 401 auth,
 * 403 origin, 404 suspended-tenant mint, 429 rate-limit and 429
 * quota keep their exact status/code on stamped mounts.
 */

const SECRET = 'synthetic-test-secret-lat2253';
const POOL = { dialect: 'postgres' } as any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hang = () => new Promise<never>(() => {});
const BUDGET_MS = 700;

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
});

function request(
  port: number, method: string, reqPath: string,
  headers: Record<string, string> = {}, body?: any, timeoutMs = 2500,
) {
  const started = Date.now();
  return new Promise<{ status: number; body: any; elapsedMs: number }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: reqPath, method,
        headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers },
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
    if (data) req.write(data);
    req.end();
  });
}

function tokenFor(tenantId: string) {
  const now = Math.floor(Date.now() / 1000);
  return mintWidgetToken({ tenantId, type: 'widget', iat: now, exp: now + 1800 }, SECRET);
}

const expectBusy = (r: { status: number; body: any; elapsedMs: number }) => {
  expect(r.status).toBe(503);
  expect(r.body.code).toBe('CHAT_BUSY');
  expect(typeof r.body.message).toBe('string');
  expect(r.body.message.length).toBeGreaterThan(0);
  expect(r.elapsedMs).toBeLessThan(2000);
};

function listen(app: express.Express) {
  server = app.listen(0);
  return (server.address() as any).port as number;
}

/** Tenant/config repos with per-call behaviour injection. */
function repos(tenantId: string, stages: {
  tenantResolve?: (call: number) => Promise<any>;
  widgetConfig?: (call: number) => Promise<any>;
  subscriptionStatus?: string;
  allowedDomains?: string[];
} = {}) {
  const tenant = {
    id: tenantId, slug: `${tenantId}-slug`,
    subscriptionStatus: stages.subscriptionStatus ?? 'active',
  };
  let tenantCalls = 0;
  let configCalls = 0;
  const tenantRepo: any = {
    findByIdOrSlugAsync: vi.fn(async () => {
      tenantCalls++;
      return stages.tenantResolve ? stages.tenantResolve(tenantCalls) : tenant;
    }),
    findByIdAsync: vi.fn(async () => tenant),
    findById: vi.fn(() => tenant),
    findBySlug: vi.fn(() => tenant),
  };
  const config = { allowedDomains: stages.allowedDomains ?? [] };
  const configRepo: any = {
    getAsync: vi.fn(async () => {
      configCalls++;
      return stages.widgetConfig ? stages.widgetConfig(configCalls) : config;
    }),
    get: vi.fn(() => config),
  };
  return { tenant, tenantRepo, configRepo };
}

/** Token-mint mount as wired in index.ts: budget -> guard -> widget router. */
function mintMount(tenantId: string, stages: Parameters<typeof repos>[1] = {}) {
  const { tenantRepo, configRepo } = repos(tenantId, stages);
  const app = express();
  app.use(express.json());
  app.use('/api/widget/public-token', createChatMountBudget({ budgetMs: BUDGET_MS }));
  app.use('/api/widget',
    guardPublicWidgetRoutes(tenantRepo, configRepo, POOL),
    createWidgetRoutes(configRepo, 'jwt-secret-lat2253', tenantRepo, { asyncDb: POOL } as any));
  return { port: listen(app), tenantRepo, configRepo };
}

/** Behaviour mount as wired in index.ts (limiters injected per test). */
function behaviorMount(tenantId: string, stages: Parameters<typeof repos>[1] & {
  ingestRun?: () => Promise<any>;
  preHandlerDelayMs?: number;
  extra?: express.RequestHandler[];
} = {}) {
  const { tenantRepo, configRepo } = repos(tenantId, stages);
  const run = vi.fn(async () => (stages.ingestRun ? stages.ingestRun() : { rowCount: 1 }));
  const asyncDb: any = { dialect: 'postgres', query: vi.fn(async () => []), run };
  const db: any = { dialect: 'postgres', prepare: vi.fn(() => ({ get: () => null, all: () => [], run: () => ({}) })) };
  const app = express();
  app.use(express.json());
  app.use('/api/widget/behavior',
    createChatMountBudget({ budgetMs: BUDGET_MS }),
    publicChatAuth('jwt-secret-lat2253', undefined, tenantRepo, undefined, POOL),
    requireTenant(tenantRepo, { asyncDb: POOL }),
    requireAllowedOrigin(configRepo, tenantRepo, POOL),
    ...(stages.extra ?? []),
    ...(stages.preHandlerDelayMs
      ? [async (_req: any, _res: any, next: any) => { await sleep(stages.preHandlerDelayMs!); next(); }]
      : []),
    createVisitorBehaviorIngestRoutes(db, asyncDb));
  return { port: listen(app), run, tenantRepo, configRepo };
}

const behaviorBody = {
  consent: 'granted', sessionKey: 'sess_lat2253',
  events: [{ type: 'page_view', path: '/' }],
};

/** Handoff mount as wired in index.ts. */
function handoffMount(tenantId: string, stages: Parameters<typeof repos>[1] & {
  preHandlerDelayMs?: number;
} = {}) {
  const { tenantRepo, configRepo } = repos(tenantId, stages);
  const conversationRepo: any = {
    findBySession: vi.fn(() => ({
      id: 'conv-lat2253', status: 'active', sessionState: 'human_takeover',
    })),
    create: vi.fn(), updateStatus: vi.fn(), setSessionState: vi.fn(),
  };
  const handoffRepo: any = {
    createOrReusePending: vi.fn(() => ({ handoff: { id: 'handoff-lat2253' }, created: true })),
  };
  const leadRepo: any = {
    upsertBySession: vi.fn(() => ({ lead: { id: 'lead-lat2253' }, isNew: true })),
  };
  const app = express();
  app.use(express.json());
  app.post('/api/widget/handoff',
    createChatMountBudget({ budgetMs: BUDGET_MS }),
    publicChatAuth('jwt-secret-lat2253', undefined, tenantRepo, undefined, POOL),
    requireAllowedOrigin(configRepo, tenantRepo, POOL),
    ...(stages.preHandlerDelayMs
      ? [async (_req: any, _res: any, next: any) => { await sleep(stages.preHandlerDelayMs!); next(); }]
      : []),
    createWidgetHandoffHandler({ conversationRepo, handoffRepo, leadRepo }));
  return { port: listen(app), conversationRepo, handoffRepo, leadRepo };
}

const handoffBody = { sessionId: 'sess_lat2253', visitorEmail: 'visitor@example.test' };

describe('index wiring stamps the shared budget on token-mint/behaviour/handoff', () => {
  it('all three mounts carry createChatMountBudget ahead of their auth/guard stages', () => {
    const src = fs.readFileSync(path.join(__dirname, '../index.ts'), 'utf8');
    const mint = src.match(/app\.use\('\/api\/widget\/public-token'[^;]*;/s)?.[0] ?? '';
    // The mint stamp may sit on its own mount line ahead of the guard.
    const mintStamped = /createChatMountBudget/.test(mint)
      || /app\.use\('\/api\/widget\/public-token',\s*createChatMountBudget/.test(src);
    expect(mintStamped).toBe(true);
    const behavior = src.match(/app\.use\('\/api\/widget\/behavior'[^;]*;/s)?.[0] ?? '';
    expect(behavior).toContain('createChatMountBudget');
    expect(behavior.indexOf('createChatMountBudget'))
      .toBeLessThan(behavior.indexOf('publicChatAuth'));
    const handoff = src.match(/app\.post\('\/api\/widget\/handoff'[^;]*;/s)?.[0] ?? '';
    expect(handoff).toContain('createChatMountBudget');
    expect(handoff.indexOf('createChatMountBudget'))
      .toBeLessThan(handoff.indexOf('widgetHandoffAuth'));
  });
});

describe('token mint bounded by the shared budget', () => {
  it('guard tenant resolve hangs: coded busy, not generic lookup 503', async () => {
    const { port } = mintMount('tenant-lat2253-mint-guard', { tenantResolve: hang });
    expectBusy(await request(port, 'GET', '/api/widget/public-token?tenantId=tenant-lat2253-mint-guard'));
  });

  it('handler tenant lookup hangs after a fast guard: coded busy inside budget', async () => {
    const tenant = { id: 'tenant-lat2253-mint-handler', slug: 'mint-handler-slug', subscriptionStatus: 'active' };
    const { port } = mintMount('tenant-lat2253-mint-handler', {
      // Call 1 = guard resolve (cached), call 2 = handler lookup.
      tenantResolve: async (call) => (call === 1 ? tenant : hang()),
    });
    expectBusy(await request(port, 'GET', '/api/widget/public-token?tenantId=tenant-lat2253-mint-handler'));
  });

  it('handler config read hangs: coded busy inside budget', async () => {
    const { port } = mintMount('tenant-lat2253-mint-config', {
      // Call 1 = guard origin config, call 2 = handler config.
      widgetConfig: async (call) => (call === 1 ? { allowedDomains: [] } : hang()),
    });
    expectBusy(await request(port, 'GET', '/api/widget/public-token?tenantId=tenant-lat2253-mint-config'));
  });

  it('fast path unchanged: token minted', async () => {
    const { port } = mintMount('tenant-lat2253-mint-fast');
    const r = await request(port, 'GET', '/api/widget/public-token?tenantId=tenant-lat2253-mint-fast');
    expect(r.status).toBe(200);
    expect(typeof r.body.token).toBe('string');
    expect(r.body.token.length).toBeGreaterThan(0);
  });

  it('suspended tenant stays enumeration-uniform 404, never masked as busy', async () => {
    const { port } = mintMount('tenant-lat2253-mint-susp', { subscriptionStatus: 'canceled' });
    const r = await request(port, 'GET', '/api/widget/public-token?tenantId=tenant-lat2253-mint-susp');
    expect(r.status).toBe(404);
    expect(r.body.code).not.toBe('CHAT_BUSY');
  });
});

describe('behaviour ingest bounded by the shared budget', () => {
  it('auth tenant resolve hangs: coded busy inside budget', async () => {
    const { port } = behaviorMount('tenant-lat2253-beh-auth', { tenantResolve: hang });
    expectBusy(await request(port, 'POST', '/api/widget/behavior',
      { 'x-widget-token': tokenFor('tenant-lat2253-beh-auth') }, behaviorBody));
  });

  it('ingest pool insert hangs: coded busy (widget requeues transient 5xx)', async () => {
    const { port } = behaviorMount('tenant-lat2253-beh-ingest', { ingestRun: hang });
    expectBusy(await request(port, 'POST', '/api/widget/behavior',
      { 'x-widget-token': tokenFor('tenant-lat2253-beh-ingest') }, behaviorBody));
  });

  it('budget exhausted before ingest: nothing dispatched into the pool', async () => {
    const { port, run } = behaviorMount('tenant-lat2253-beh-exhausted', {
      preHandlerDelayMs: BUDGET_MS + 150,
    });
    expectBusy(await request(port, 'POST', '/api/widget/behavior',
      { 'x-widget-token': tokenFor('tenant-lat2253-beh-exhausted') }, behaviorBody));
    expect(run).not.toHaveBeenCalled();
  });

  it('fast path unchanged: 202 recorded', async () => {
    const { port, run } = behaviorMount('tenant-lat2253-beh-fast');
    const r = await request(port, 'POST', '/api/widget/behavior',
      { 'x-widget-token': tokenFor('tenant-lat2253-beh-fast') }, behaviorBody);
    expect(r.status).toBe(202);
    expect(r.body.recorded).toBe(1);
    expect(run).toHaveBeenCalled();
  });

  it('missing token stays 401, never masked as busy', async () => {
    const { port } = behaviorMount('tenant-lat2253-beh-401');
    const r = await request(port, 'POST', '/api/widget/behavior', {}, behaviorBody);
    expect(r.status).toBe(401);
    expect(r.body.code).not.toBe('CHAT_BUSY');
  });

  it('origin allowlist mismatch stays coded 403, never masked as busy', async () => {
    const { port } = behaviorMount('tenant-lat2253-beh-403', {
      allowedDomains: ['shop.example.test'],
    });
    const r = await request(port, 'POST', '/api/widget/behavior',
      { 'x-widget-token': tokenFor('tenant-lat2253-beh-403'), origin: 'https://evil.example.test' },
      behaviorBody);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('DOMAIN_NOT_ALLOWED');
  });

  it('rate-limit 429 on the stamped mount is preserved', async () => {
    const limiter = createRateLimit({
      windowMs: 60_000, max: 1, keyFn: () => 'lat2253-beh-limit',
      message: 'Too many visitor events. Please wait a moment.',
    });
    const { port } = behaviorMount('tenant-lat2253-beh-429', { extra: [limiter] });
    const headers = { 'x-widget-token': tokenFor('tenant-lat2253-beh-429') };
    const first = await request(port, 'POST', '/api/widget/behavior', headers, behaviorBody);
    expect(first.status).toBe(202);
    const second = await request(port, 'POST', '/api/widget/behavior', headers, behaviorBody);
    expect(second.status).toBe(429);
    expect(second.body.code).not.toBe('CHAT_BUSY');
  });
});

describe('handoff bounded by the shared budget', () => {
  it('origin config read hangs: coded busy inside budget', async () => {
    const { port } = handoffMount('tenant-lat2253-hand-origin', { widgetConfig: hang });
    expectBusy(await request(port, 'POST', '/api/widget/handoff',
      { 'x-widget-token': tokenFor('tenant-lat2253-hand-origin') }, handoffBody));
  });

  it('budget exhausted before handler: sync lead/handoff writes never dispatched', async () => {
    const { port, conversationRepo, handoffRepo, leadRepo } = handoffMount(
      'tenant-lat2253-hand-exhausted', { preHandlerDelayMs: BUDGET_MS + 150 });
    expectBusy(await request(port, 'POST', '/api/widget/handoff',
      { 'x-widget-token': tokenFor('tenant-lat2253-hand-exhausted') }, handoffBody));
    expect(conversationRepo.findBySession).not.toHaveBeenCalled();
    expect(handoffRepo.createOrReusePending).not.toHaveBeenCalled();
    expect(leadRepo.upsertBySession).not.toHaveBeenCalled();
  });

  it('fast path unchanged: handoff + lead recorded', async () => {
    const { port, leadRepo } = handoffMount('tenant-lat2253-hand-fast');
    const r = await request(port, 'POST', '/api/widget/handoff',
      { 'x-widget-token': tokenFor('tenant-lat2253-hand-fast') }, handoffBody);
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(leadRepo.upsertBySession).toHaveBeenCalled();
  });

  it('missing token stays 401, never masked as busy', async () => {
    const { port } = handoffMount('tenant-lat2253-hand-401');
    const r = await request(port, 'POST', '/api/widget/handoff', {}, handoffBody);
    expect(r.status).toBe(401);
    expect(r.body.code).not.toBe('CHAT_BUSY');
  });
});

describe('quota verdict on a stamped mount is not masked', () => {
  it('over-quota stays 429 CONVERSATION_QUOTA_EXCEEDED', async () => {
    const quota = createQuotaGuard({
      getSubscription: async () => ({ plan: 'free', status: 'active' }) as any,
      getCurrentMonthConversations: async () => 100_000,
      countCacheTtlMs: 0,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/chat',
      createChatMountBudget({ budgetMs: BUDGET_MS }),
      (req: any, _res: any, next: any) => { req.tenantId = 'tenant-lat2253-quota'; next(); },
      quota,
      (_req: any, res: any) => res.json({ ok: true }));
    const port = listen(app);
    const r = await request(port, 'POST', '/api/chat/', {}, { message: 'hi' });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('CONVERSATION_QUOTA_EXCEEDED');
  });
});
