import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import {
  guardPublicWidgetRoutes, invalidateWidgetAuthCache,
} from '../middleware/auth';
import * as chatLoad from '../middleware/chat-load';
import { mintWidgetToken } from '../utils/widget-token';
import { createWidgetRoutes } from '../routes/widget';

/**
 * Latency hunt 2353, 2026-12-28. Residual named by lat2253: the
 * shared 7s mount budget stamps token mint / behaviour / handoff,
 * but the other public widget bootstrap surface — GET /config,
 * GET /config/:tenantId, GET /context, GET /snippet, POST /verify —
 * still ran guard validation (tenant resolve + origin config) plus
 * 2-6 sequential handler pool reads (config, branding, tenant,
 * company name, hide-branding, knowledge chunks) unstamped. A wedged
 * or merely slow pool stage held widget bootstrap until the widget's
 * own client timeouts, and every retry re-entered the same saturated
 * pool — the visitor-facing face of intermittent "temporarily
 * unavailable" (live root cause unproven; this bounds the class).
 *
 * Fix contract: stamp the same shared budget on exactly those five
 * public bootstrap method/path pairs (dashboard PUT/PATCH /config,
 * owner-config, verify-install, token stay unstamped; lat0053 later
 * stamped GET /homepage-tenant too); guard already honours the
 * expiry flag; every handler
 * pool stage races the remaining budget (thunk: exhausted dispatches
 * nothing further); expiry answers coded CHAT_BUSY (503 +
 * Retry-After). Real verdicts never masked: 400/401/403/404 keep
 * exact status/code.
 */

const SECRET = 'synthetic-test-secret-lat2353';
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

function repos(tenantId: string, stages: {
  tenantResolve?: (call: number) => Promise<any>;
  widgetConfig?: (call: number) => Promise<any>;
  subscriptionStatus?: string;
  allowedDomains?: string[];
} = {}) {
  const tenant = {
    id: tenantId, slug: `${tenantId}-slug`, name: 'Lat2353 Co',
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
  const config = { allowedDomains: stages.allowedDomains ?? [], companyName: 'Lat2353 Co' };
  const configRepo: any = {
    getAsync: vi.fn(async () => {
      configCalls++;
      return stages.widgetConfig ? stages.widgetConfig(configCalls) : config;
    }),
    get: vi.fn(() => config),
  };
  return {
    tenant, tenantRepo, configRepo,
    counts: () => ({ tenantCalls, configCalls }),
  };
}

/** Bootstrap mount as wired in index.ts after the fix:
 *  scoped budget stamp -> guard -> widget router. On the base the
 *  scoped stamper does not exist, so the mount is unstamped exactly
 *  as production was — the reproduce-first shape. */
function bootstrapMount(tenantId: string, stages: Parameters<typeof repos>[1] & {
  preHandlerDelayMs?: number;
} = {}) {
  const r = repos(tenantId, stages);
  const stamper = (chatLoad as any).createWidgetBootstrapBudget
    ? (chatLoad as any).createWidgetBootstrapBudget({ budgetMs: BUDGET_MS })
    : ((_req: any, _res: any, next: any) => next());
  const app = express();
  app.use(express.json());
  app.use('/api/widget', stamper,
    guardPublicWidgetRoutes(r.tenantRepo, r.configRepo, POOL),
    ...(stages.preHandlerDelayMs
      ? [async (_req: any, _res: any, next: any) => { await sleep(stages.preHandlerDelayMs!); next(); }]
      : []),
    createWidgetRoutes(r.configRepo, 'jwt-secret-lat2353', r.tenantRepo, { asyncDb: POOL } as any));
  return { port: listen(app), ...r };
}

describe('index wiring stamps the bootstrap budget ahead of the guard', () => {
  it('widget router mount carries createWidgetBootstrapBudget before guardPublicWidgetRoutes', () => {
    const src = fs.readFileSync(path.join(__dirname, '../index.ts'), 'utf8');
    const mount = src.match(/app\.use\('\/api\/widget',\s*[^;]*guardPublicWidgetRoutes[^;]*;/s)?.[0] ?? '';
    expect(mount).toContain('createWidgetBootstrapBudget');
    expect(mount.indexOf('createWidgetBootstrapBudget'))
      .toBeLessThan(mount.indexOf('guardPublicWidgetRoutes'));
  });
});

describe('scoped stamper matches only the public bootstrap surface', () => {
  it('stamps config/context/snippet/verify, never dashboard or mint paths', async () => {
    const create = (chatLoad as any).createWidgetBootstrapBudget;
    expect(typeof create).toBe('function');
    const app = express();
    app.use(express.json());
    app.use('/api/widget', create({ budgetMs: BUDGET_MS }),
      (req: any, res: any) => res.json({ stamped: chatLoad.hasChatMountBudget(req) }));
    const port = listen(app);
    const stamped: Array<[string, string]> = [
      ['GET', '/api/widget/config'],
      ['GET', '/api/widget/config/some-tenant'],
      ['GET', '/api/widget/CONFIG/some-tenant/'],
      ['GET', '/api/widget/context'],
      ['GET', '/api/widget/snippet'],
      ['POST', '/api/widget/verify'],
      ['HEAD', '/api/widget/config'],
      ['GET', '/api/widget/homepage-tenant'],
    ];
    for (const [method, p] of stamped) {
      const r = await request(port, method, p, {}, method === 'POST' ? {} : undefined);
      if (method !== 'HEAD') expect(r.body.stamped, `${method} ${p}`).toBe(true);
      else expect(r.status).toBe(200);
    }
    const unstamped: Array<[string, string]> = [
      ['PUT', '/api/widget/config'],
      ['PATCH', '/api/widget/config'],
      ['GET', '/api/widget/owner-config'],
      ['POST', '/api/widget/verify-install'],
      ['GET', '/api/widget/public-token'],
      ['POST', '/api/widget/token'],
      ['GET', '/api/widget/config/a/b'],
    ];
    for (const [method, p] of unstamped) {
      const r = await request(port, method, p, {}, method === 'GET' ? undefined : {});
      expect(r.body.stamped, `${method} ${p}`).toBe(false);
    }
  });
});

describe('bootstrap guard + handler stages bounded by the shared budget', () => {
  it('guard tenant resolve hangs on GET /config/:tenantId: coded busy', async () => {
    const { port } = bootstrapMount('tenant-lat2353-guard', { tenantResolve: hang });
    expectBusy(await request(port, 'GET', '/api/widget/config/tenant-lat2353-guard'));
  });

  it('handler config read hangs on GET /config/:tenantId after fast guard: coded busy', async () => {
    const { port } = bootstrapMount('tenant-lat2353-cfg-handler', {
      // Call 1 = guard origin config, call 2 = handler config.
      widgetConfig: async (call) => (call === 1 ? { allowedDomains: [] } : hang()),
    });
    expectBusy(await request(port, 'GET', '/api/widget/config/tenant-lat2353-cfg-handler'));
  });

  it('handler config read hangs on POST /verify: coded busy', async () => {
    const { port } = bootstrapMount('tenant-lat2353-verify', {
      widgetConfig: async (call) => (call === 1 ? { allowedDomains: [] } : hang()),
    });
    expectBusy(await request(port, 'POST', '/api/widget/verify', {},
      { token: tokenFor('tenant-lat2353-verify') }));
  });

  it('handler config read hangs on GET /context: coded busy', async () => {
    const { port } = bootstrapMount('tenant-lat2353-context', {
      widgetConfig: async (call) => (call === 1 ? { allowedDomains: [] } : hang()),
    });
    expectBusy(await request(port, 'GET', '/api/widget/context',
      { 'x-widget-token': tokenFor('tenant-lat2353-context') }));
  });

  it('handler tenant lookup hangs on GET /snippet: coded busy', async () => {
    const tenant = {
      id: 'tenant-lat2353-snippet', slug: 'snippet-slug', name: 'Lat2353 Co',
      subscriptionStatus: 'active',
    };
    const { port } = bootstrapMount('tenant-lat2353-snippet', {
      // Call 1 = guard resolve, later calls = handler lookup.
      tenantResolve: async (call) => (call === 1 ? tenant : hang()),
    });
    expectBusy(await request(port, 'GET', '/api/widget/snippet',
      { 'x-widget-token': tokenFor('tenant-lat2353-snippet') }));
  });

  it('cumulative slow stages share one budget: busy, not a late 200', async () => {
    const tenant = {
      id: 'tenant-lat2353-cumulative', slug: 'cum-slug', name: 'Lat2353 Co',
      subscriptionStatus: 'active',
    };
    const { port } = bootstrapMount('tenant-lat2353-cumulative', {
      tenantResolve: async () => { await sleep(300); return tenant; },
      widgetConfig: async () => { await sleep(300); return { allowedDomains: [], companyName: 'Lat2353 Co' }; },
    });
    // Guard tenant 300 + guard config 300 + handler config 300 > 700.
    expectBusy(await request(port, 'GET', '/api/widget/config/tenant-lat2353-cumulative'));
  });

  it('budget exhausted before handler: handler config never dispatched', async () => {
    const { port, counts } = bootstrapMount('tenant-lat2353-exhausted', {
      preHandlerDelayMs: BUDGET_MS + 150,
    });
    expectBusy(await request(port, 'GET', '/api/widget/config/tenant-lat2353-exhausted'));
    // Only the guard's origin-config read may have run.
    expect(counts().configCalls).toBe(1);
  });
});

describe('fast paths and verdicts unchanged on the stamped surface', () => {
  it('GET /config/:tenantId fast path 200', async () => {
    const { port } = bootstrapMount('tenant-lat2353-fast-cfg');
    const r = await request(port, 'GET', '/api/widget/config/tenant-lat2353-fast-cfg');
    expect(r.status).toBe(200);
    expect(r.body.companyName).toBe('Lat2353 Co');
  });

  it('POST /verify fast path 200 valid', async () => {
    const { port } = bootstrapMount('tenant-lat2353-fast-verify');
    const r = await request(port, 'POST', '/api/widget/verify', {},
      { token: tokenFor('tenant-lat2353-fast-verify') });
    expect(r.status).toBe(200);
    expect(r.body.valid).toBe(true);
  });

  it('GET /context and /snippet fast paths 200', async () => {
    const { port } = bootstrapMount('tenant-lat2353-fast-ctx');
    const headers = { 'x-widget-token': tokenFor('tenant-lat2353-fast-ctx') };
    const ctx = await request(port, 'GET', '/api/widget/context', headers);
    expect(ctx.status).toBe(200);
    const snip = await request(port, 'GET', '/api/widget/snippet', headers);
    expect(snip.status).toBe(200);
    expect(String(snip.body)).toContain('data-tenant-id');
  });

  it('suspended tenant stays 404 on config, never masked as busy', async () => {
    const { port } = bootstrapMount('tenant-lat2353-susp', { subscriptionStatus: 'canceled' });
    const r = await request(port, 'GET', '/api/widget/config/tenant-lat2353-susp');
    expect(r.status).toBe(404);
    expect(r.body.code).not.toBe('CHAT_BUSY');
  });

  it('invalid verify token stays 401, missing snippet token stays 400', async () => {
    const { port } = bootstrapMount('tenant-lat2353-verdicts');
    const bad = await request(port, 'POST', '/api/widget/verify', {}, { token: 'not-a-token' });
    expect(bad.status).toBe(401);
    expect(bad.body.code).not.toBe('CHAT_BUSY');
    const missing = await request(port, 'GET', '/api/widget/snippet');
    expect(missing.status).toBe(400);
    expect(missing.body.code).not.toBe('CHAT_BUSY');
  });

  it('domain allowlist mismatch stays coded 403 on config', async () => {
    const { port } = bootstrapMount('tenant-lat2353-403', {
      allowedDomains: ['shop.example.test'],
    });
    const r = await request(port, 'GET', '/api/widget/config/tenant-lat2353-403',
      { origin: 'https://evil.example.test' });
    expect(r.status).toBe(403);
    expect(r.body.code).not.toBe('CHAT_BUSY');
  });
});
