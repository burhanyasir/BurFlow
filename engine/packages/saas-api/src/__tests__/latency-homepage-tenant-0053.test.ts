import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';
import * as chatLoad from '../middleware/chat-load';
import { createWidgetRoutes } from '../routes/widget';

/**
 * Latency hunt 0053, 2026-12-29. Residual named by lat1853
 * ("homepage-tenant sync resolve") and lat2353 (unstamped): GET
 * /api/widget/homepage-tenant runs on every BurFlow homepage load,
 * the guard passes it straight through, and the handler resolved
 * the env-configured tenant with synchronous tenantRepo
 * findById/findBySlug — up to two Atomics.wait sync-bridge ops
 * freezing the event loop for concurrent visitor chats during a
 * Neon stall, with no shared mount budget bounding the wait.
 *
 * Fix contract: pool wired -> one findByIdOrSlugAsync pool query
 * (id-before-slug precedence, same as the sync pair), zero sync
 * lookups, no sync retry on pool error; the bootstrap stamper
 * covers GET /homepage-tenant (case/trailing-slash/HEAD variants)
 * so a wedged lookup answers coded CHAT_BUSY inside the shared
 * budget and an exhausted budget dispatches nothing. No pool ->
 * exact sync fallback. Verdicts unmasked: not-configured/invalid/
 * demo/not-found stay 404 with the same copy, pool error stays 500.
 */

const POOL = { dialect: 'postgres' } as any;
const BUDGET_MS = 700;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hang = () => new Promise<never>(() => {});

let servers: http.Server[] = [];
const savedEnv = process.env.HOMEPAGE_WIDGET_TENANT_ID;
beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.ALLOW_DEMO_SEED;
  invalidateWidgetAuthCache();
});
afterEach(async () => {
  if (savedEnv === undefined) delete process.env.HOMEPAGE_WIDGET_TENANT_ID;
  else process.env.HOMEPAGE_WIDGET_TENANT_ID = savedEnv;
  for (const srv of servers) {
    (srv as any).closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
  servers = [];
});

function request(port: number, method: string, reqPath: string, timeoutMs = 2500) {
  const started = Date.now();
  return new Promise<{ status: number; body: any; headers: http.IncomingHttpHeaders; elapsedMs: number }>(
    (resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed: any = raw;
          try { parsed = JSON.parse(raw); } catch { /* keep raw */ }
          resolve({ status: res.statusCode || 0, body: parsed, headers: res.headers, elapsedMs: Date.now() - started });
        });
      });
      req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error(`no response within ${timeoutMs}ms`)); });
      req.on('error', reject);
      req.end();
    },
  );
}

function listen(app: express.Express) {
  const srv = app.listen(0);
  servers.push(srv);
  return (srv.address() as any).port as number;
}

const HOME = { id: 'tenant-home-0053', slug: 'burflow-home-0053', name: 'Home', subscriptionStatus: 'active' };

function mount(opts: {
  asyncLookup?: (token: string) => Promise<any>;
  syncLookup?: (kind: 'id' | 'slug', token: string) => any;
  pool?: boolean;
  preHandlerDelayMs?: number;
} = {}) {
  const tenantRepo: any = {
    findByIdOrSlugAsync: vi.fn(async (_db: any, token: string) =>
      opts.asyncLookup ? opts.asyncLookup(token) : HOME),
    findById: vi.fn((token: string) =>
      opts.syncLookup ? opts.syncLookup('id', token) : HOME),
    findBySlug: vi.fn((token: string) =>
      opts.syncLookup ? opts.syncLookup('slug', token) : null),
  };
  const configRepo: any = { getAsync: vi.fn(async () => ({ allowedDomains: [] })), get: vi.fn(() => ({ allowedDomains: [] })) };
  const app = express();
  app.use(express.json());
  app.use('/api/widget',
    chatLoad.createWidgetBootstrapBudget({ budgetMs: BUDGET_MS }),
    guardPublicWidgetRoutes(tenantRepo, configRepo, opts.pool === false ? null : POOL),
    ...(opts.preHandlerDelayMs
      ? [async (_req: any, _res: any, next: any) => { await sleep(opts.preHandlerDelayMs!); next(); }]
      : []),
    createWidgetRoutes(configRepo, 'jwt-secret-lat0053', tenantRepo,
      opts.pool === false ? {} as any : { asyncDb: POOL } as any));
  return { port: listen(app), tenantRepo };
}

const expectBusy = (r: { status: number; body: any; headers: any; elapsedMs: number }) => {
  expect(r.status).toBe(503);
  expect(r.body.code).toBe('CHAT_BUSY');
  expect(r.headers['retry-after']).toBeTruthy();
  expect(r.elapsedMs).toBeLessThan(2000);
};

describe('homepage-tenant pool path (lat0053)', () => {
  it('pool wired: one async id-or-slug query, zero sync lookups', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home-0053';
    const { port, tenantRepo } = mount({
      syncLookup: () => { throw new Error('sync bridge must not run'); },
    });
    const r = await request(port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tenantId: 'burflow-home-0053' });
    expect(tenantRepo.findByIdOrSlugAsync).toHaveBeenCalledTimes(1);
    expect(tenantRepo.findByIdOrSlugAsync).toHaveBeenCalledWith(POOL, 'tenant-home-0053');
    expect(tenantRepo.findById).not.toHaveBeenCalled();
    expect(tenantRepo.findBySlug).not.toHaveBeenCalled();
  });

  it('configured slug resolves through the same pool query', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'burflow-home-0053';
    const { port, tenantRepo } = mount({
      syncLookup: () => { throw new Error('sync bridge must not run'); },
    });
    const r = await request(port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(200);
    expect(r.body.tenantId).toBe('burflow-home-0053');
    expect(tenantRepo.findByIdOrSlugAsync).toHaveBeenCalledWith(POOL, 'burflow-home-0053');
  });

  it('wedged pool lookup: coded busy inside the shared budget, not a hang', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home-0053';
    const { port } = mount({ asyncLookup: hang });
    expectBusy(await request(port, 'GET', '/api/widget/homepage-tenant'));
  });

  it('exhausted budget dispatches no pool lookup at all', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home-0053';
    const { port, tenantRepo } = mount({ preHandlerDelayMs: BUDGET_MS + 150 });
    expectBusy(await request(port, 'GET', '/api/widget/homepage-tenant'));
    expect(tenantRepo.findByIdOrSlugAsync).not.toHaveBeenCalled();
    expect(tenantRepo.findById).not.toHaveBeenCalled();
  });

  it('pool error: exact 500, never a sync-bridge retry', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home-0053';
    const { port, tenantRepo } = mount({
      asyncLookup: async () => { throw new Error('pool down'); },
    });
    const r = await request(port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'Failed to resolve homepage tenant' });
    expect(tenantRepo.findById).not.toHaveBeenCalled();
    expect(tenantRepo.findBySlug).not.toHaveBeenCalled();
  });

  it('verdicts unmasked: not-configured / demo-config / not-found / demo row stay 404', async () => {
    delete process.env.HOMEPAGE_WIDGET_TENANT_ID;
    let m = mount({ syncLookup: () => { throw new Error('sync bridge must not run'); } });
    let r = await request(m.port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Homepage tenant not configured' });
    expect(m.tenantRepo.findByIdOrSlugAsync).not.toHaveBeenCalled();

    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'demo-tenant';
    m = mount({ syncLookup: () => { throw new Error('sync bridge must not run'); } });
    r = await request(m.port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Configured homepage tenant not found' });
    expect(m.tenantRepo.findByIdOrSlugAsync).not.toHaveBeenCalled();

    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-missing-0053';
    m = mount({ asyncLookup: async () => null, syncLookup: () => { throw new Error('sync bridge must not run'); } });
    r = await request(m.port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Configured homepage tenant not found' });

    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'tenant-home-0053';
    m = mount({
      asyncLookup: async () => ({ id: 'tenant-home-0053', slug: 'demo-ecommerce' }),
      syncLookup: () => { throw new Error('sync bridge must not run'); },
    });
    r = await request(m.port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Configured homepage tenant not found' });
  });

  it('no pool: exact sync fallback (id, then slug)', async () => {
    process.env.HOMEPAGE_WIDGET_TENANT_ID = 'burflow-home-0053';
    const { port, tenantRepo } = mount({
      pool: false,
      syncLookup: (kind, token) => (kind === 'slug' && token === 'burflow-home-0053' ? HOME : null),
    });
    const r = await request(port, 'GET', '/api/widget/homepage-tenant');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tenantId: 'burflow-home-0053' });
    expect(tenantRepo.findByIdOrSlugAsync).not.toHaveBeenCalled();
  });

  it('stamper covers GET homepage-tenant spellings, not other methods', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/widget', chatLoad.createWidgetBootstrapBudget({ budgetMs: BUDGET_MS }),
      (req: any, res: any) => res.json({ stamped: chatLoad.hasChatMountBudget(req) }));
    const port = listen(app);
    for (const p of ['/api/widget/homepage-tenant', '/api/widget/HOMEPAGE-TENANT/', '/api/widget/homepage-tenant/']) {
      const r = await request(port, 'GET', p);
      expect(r.body.stamped, p).toBe(true);
    }
    const post = await request(port, 'POST', '/api/widget/homepage-tenant');
    expect(post.body.stamped).toBe(false);
  });
});
