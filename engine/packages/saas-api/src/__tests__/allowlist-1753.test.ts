import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import {
  requireAllowedOrigin, guardPublicWidgetRoutes, invalidateWidgetAuthCache,
  initialAllowedDomains,
} from '../middleware/auth';
import { createWidgetRoutes, sanitizeWidgetConfig, widgetOriginGate, publicWidgetConfig } from '../routes/widget';
import { createTenantRoutes } from '../routes/tenants';
import { chatIpTenantKey } from '../routes/chat';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planBackfill } = require('../../../../scripts/backfill-allowlist.js');

const TENANT = { id: 'tenant-123', slug: 'acme-store', subscriptionStatus: 'active' };
const JWT_SECRET = 'allowlist-test-secret';

function tenantRepoWith(tenants: any[]) {
  return {
    findById: (id: string) => tenants.find((t) => t.id === id) || null,
    findBySlug: (slug: string) => tenants.find((t) => t.slug === slug) || null,
    findByOwner: () => tenants,
    roleForUser: () => 'owner',
  } as any;
}

function runMiddleware(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqOverrides.headers || {})) headers[k.toLowerCase()] = v as string;
  const req: any = {
    method: 'GET', path: '/public-token', url: '/public-token', query: {}, body: {},
    tenantId: TENANT.id, ...reqOverrides, headers,
    get: (name: string) => headers[name.toLowerCase()],
  };
  let status = 200; let body: any = null; let nextCalled = false;
  const res: any = {
    status(code: number) { status = code; return res; },
    json(payload: any) { body = payload; return res; },
    setHeader() {},
  };
  middleware(req, res, () => { nextCalled = true; });
  return { req, status, body, nextCalled };
}

describe('allowlist fail-closed gate (legacy unchanged, new tenants closed)', () => {
  beforeEach(() => { invalidateWidgetAuthCache(); process.env.NODE_ENV = 'test'; });

  it('legacy tenant (empty list, no flag) stays allow-all — WagBreeze/homepage unchanged', () => {
    const mw = requireAllowedOrigin({ get: () => ({ allowedDomains: [] }) } as any, tenantRepoWith([TENANT]));
    expect(runMiddleware(mw, { headers: { Origin: 'https://wagbreeze.store' } }).nextCalled).toBe(true);
    expect(runMiddleware(mw, { headers: { Origin: 'https://anywhere.example' } }).nextCalled).toBe(true);
    const noRow = requireAllowedOrigin({ get: () => null } as any, tenantRepoWith([TENANT]));
    expect(runMiddleware(noRow, { headers: { Origin: 'https://anywhere.example' } }).nextCalled).toBe(true);
  });

  it('allowlistRequired + empty list is 403 mint/chat, even from a plausible origin', () => {
    const config = { get: () => ({ allowedDomains: [], allowlistRequired: true }) } as any;
    const chat = requireAllowedOrigin(config, tenantRepoWith([TENANT]));
    const chatResult = runMiddleware(chat, { headers: { Origin: 'https://shop.example.com' } });
    expect(chatResult.nextCalled).toBe(false);
    expect(chatResult.status).toBe(403);
    expect(chatResult.body.code).toBe('ALLOWLIST_NOT_CONFIGURED');

    const mint = guardPublicWidgetRoutes(tenantRepoWith([TENANT]), config);
    const mintResult = runMiddleware(mint, {
      query: { tenantId: TENANT.slug }, headers: { Origin: 'https://shop.example.com' },
    });
    expect(mintResult.nextCalled).toBe(false);
    expect(mintResult.status).toBe(403);
    expect(mintResult.body.code).toBe('ALLOWLIST_NOT_CONFIGURED');
  });

  it('allowlistRequired + seeded domains allows own origin, refuses foreign', () => {
    const config = { get: () => ({ allowedDomains: ['shop.example.com', 'bur-flow.vercel.app'], allowlistRequired: true }) } as any;
    const mw = requireAllowedOrigin(config, tenantRepoWith([TENANT]));
    expect(runMiddleware(mw, { headers: { Origin: 'https://shop.example.com' } }).nextCalled).toBe(true);
    expect(runMiddleware(mw, { headers: { Origin: 'https://bur-flow.vercel.app' } }).nextCalled).toBe(true);
    expect(runMiddleware(mw, { headers: { Origin: 'https://evil.example.net' } }).status).toBe(403);
    expect(runMiddleware(mw).status).toBe(403);
  });

  it('widgetPaused refuses mint/chat even on an allowed origin', () => {
    const config = { get: () => ({ allowedDomains: ['shop.example.com'], widgetPaused: true }) } as any;
    const chat = requireAllowedOrigin(config, tenantRepoWith([TENANT]));
    const result = runMiddleware(chat, { headers: { Origin: 'https://shop.example.com' } });
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('WIDGET_PAUSED');
    const mint = guardPublicWidgetRoutes(tenantRepoWith([TENANT]), config);
    expect(runMiddleware(mint, {
      query: { tenantId: TENANT.id }, headers: { Origin: 'https://shop.example.com' },
    }).body.code).toBe('WIDGET_PAUSED');
  });

  it('widgetOriginGate mirrors the same semantics for routes mounted without the guard', () => {
    expect(widgetOriginGate('https://x.example', { allowedDomains: [] }).ok).toBe(true);
    expect(widgetOriginGate('https://x.example', null).ok).toBe(true);
    expect(widgetOriginGate('https://x.example', { allowedDomains: [], allowlistRequired: true }))
      .toMatchObject({ ok: false, code: 'ALLOWLIST_NOT_CONFIGURED' });
    expect(widgetOriginGate('https://shop.example.com', { allowedDomains: ['shop.example.com'], widgetPaused: true }))
      .toMatchObject({ ok: false, code: 'WIDGET_PAUSED' });
    expect(widgetOriginGate('https://shop.example.com', { allowedDomains: ['shop.example.com'], allowlistRequired: true }).ok).toBe(true);
  });
});

describe('initialAllowedDomains seeding', () => {
  const savedAppUrl = process.env.APP_URL;
  afterEach(() => {
    if (savedAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = savedAppUrl;
  });

  it('seeds apex+www+app host from a website', () => {
    process.env.APP_URL = 'https://bur-flow.vercel.app';
    expect(initialAllowedDomains('https://example.com/shop').sort())
      .toEqual(['bur-flow.vercel.app', 'example.com', 'www.example.com']);
  });

  it('without a website seeds only the app host (Google signup: preview works, foreign embeds refused)', () => {
    process.env.APP_URL = 'https://bur-flow.vercel.app';
    expect(initialAllowedDomains(undefined)).toEqual(['bur-flow.vercel.app']);
    expect(initialAllowedDomains('')).toEqual(['bur-flow.vercel.app']);
  });

  it('with neither website nor APP_URL seeds empty (required flag then fail-closes)', () => {
    delete process.env.APP_URL;
    expect(initialAllowedDomains(undefined)).toEqual([]);
    expect(initialAllowedDomains('not a url :::')).toEqual([]);
  });
});

describe('owner config API surface', () => {
  it('sanitize accepts widgetPaused, rejects non-boolean, and refuses owner-set allowlistRequired', () => {
    expect(sanitizeWidgetConfig({ widgetPaused: true })).toMatchObject({ ok: true, data: { widgetPaused: true } });
    expect(sanitizeWidgetConfig({ widgetPaused: 'yes' }).ok).toBe(false);
    const flag = sanitizeWidgetConfig({ allowlistRequired: false });
    expect(flag.ok).toBe(false);
    if (!flag.ok) expect(flag.error).toContain('allowlistRequired');
  });

  it('public config never exposes allowlist/paused/required fields', () => {
    const config = publicWidgetConfig({
      companyName: 'Acme', allowedDomains: ['shop.example.com'],
      allowlistRequired: true, widgetPaused: true,
    }) as any;
    expect(config).not.toHaveProperty('allowedDomains');
    expect(config).not.toHaveProperty('allowlistRequired');
    expect(config).not.toHaveProperty('widgetPaused');
  });

  describe('routes', () => {
    let server: http.Server;
    let port: number;
    let stored: any;

    beforeEach(async () => {
      stored = { allowedDomains: [], allowlistRequired: true, widgetPaused: false, companyName: 'Acme' };
      const widgetConfigRepo: any = {
        get: () => stored,
        upsert: (_id: string, data: any) => { stored = { ...stored, ...data }; return stored; },
      };
      const app = express();
      app.use(express.json());
      app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepoWith([TENANT])));
      server = app.listen(0);
      port = (server.address() as any).port;
    });
    afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });

    function call(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
      return new Promise<{ status: number; body: any }>((resolve, reject) => {
        const data = body === undefined ? undefined : JSON.stringify(body);
        const req = http.request({
          hostname: '127.0.0.1', port, path, method,
          headers: { 'content-type': 'application/json', ...headers },
        }, (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
        });
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
      });
    }
    const ownerHeaders = () => ({
      authorization: `Bearer ${jwt.sign({ sub: 'u1', tenantId: TENANT.id, role: 'owner' }, JWT_SECRET)}`,
    });

    it('GET /owner-config returns security fields to the owner only', async () => {
      const res = await call('GET', '/api/widget/owner-config', undefined, ownerHeaders());
      expect(res.status).toBe(200);
      // Owner-config grew identity/editor fields (dash0153) and the
      // own-origin mismatch fields (allowedDomains class fix); the
      // security fields must still be exact.
      expect(res.body).toMatchObject({
        allowedDomains: [], allowlistRequired: true, widgetPaused: false,
        allowedDomainsInvalid: false, websiteDomain: null, websiteDomainAllowed: null,
      });
      const anon = await call('GET', '/api/widget/owner-config');
      expect(anon.status).toBe(401);
    });

    it('owner can save domains and pause/resume via PATCH /config', async () => {
      const saved = await call('PATCH', '/api/widget/config',
        { allowedDomains: ['https://Shop.Example.com/path'] }, ownerHeaders());
      expect(saved.status).toBe(200);
      expect(stored.allowedDomains).toEqual(['shop.example.com']);
      const paused = await call('PATCH', '/api/widget/config', { widgetPaused: true }, ownerHeaders());
      expect(paused.status).toBe(200);
      expect(stored.widgetPaused).toBe(true);
    });

    it('public-token mint is 403 while required-empty and while paused, 200 when configured', async () => {
      process.env.WIDGET_SECRET = 'allowlist-test-widget-secret';
      const mint = () => call('GET', `/api/widget/public-token?tenantId=${TENANT.slug}`,
        undefined, { origin: 'https://shop.example.com' });
      const empty = await mint();
      expect(empty.status).toBe(403);
      expect(empty.body.code).toBe('ALLOWLIST_NOT_CONFIGURED');

      // Via the owner API, which also clears the route config cache.
      await call('PATCH', '/api/widget/config', { allowedDomains: ['shop.example.com'] }, ownerHeaders());
      const ok = await mint();
      expect(ok.status).toBe(200);
      expect(ok.body.token).toBeTruthy();

      await call('PATCH', '/api/widget/config', { widgetPaused: true }, ownerHeaders());
      const paused = await mint();
      expect(paused.status).toBe(403);
      expect(paused.body.code).toBe('WIDGET_PAUSED');
    });
  });
});

describe('workspace creation seeds before snippet (tenants POST /)', () => {
  it('seeds allowedDomains from website + allowlistRequired', async () => {
    const upserts: any[] = [];
    const tenantRepo: any = {
      create: (data: any) => ({ id: 'tenant-new', slug: 'new-shop', name: data.name, settings: {} }),
    };
    const userRepo: any = { findById: () => ({ id: 'u1', email: 'o@example.com', tokenVersion: 0 }) };
    const widgetConfigRepo: any = {
      get: () => null,
      upsert: (tenantId: string, data: any) => { upserts.push({ tenantId, data }); return data; },
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.user = { sub: 'u1', email: 'o@example.com' }; next(); });
    app.use('/api/tenants', createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { widgetConfigRepo }));
    const server = app.listen(0);
    const port = (server.address() as any).port;
    try {
      const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        const data = JSON.stringify({ name: 'New Shop', website: 'https://new-shop.example.com' });
        const req = http.request({
          hostname: '127.0.0.1', port, path: '/api/tenants', method: 'POST',
          headers: { 'content-type': 'application/json' },
        }, (r) => {
          let raw = '';
          r.on('data', (c) => { raw += c; });
          r.on('end', () => resolve({ status: r.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
        });
        req.on('error', reject);
        req.write(data);
        req.end();
      });
      expect(res.status).toBe(201);
      expect(upserts).toHaveLength(1);
      expect(upserts[0].data.allowlistRequired).toBe(true);
      expect(upserts[0].data.allowedDomains).toContain('new-shop.example.com');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('per-IP+tenant chat cap key', () => {
  it('same IP, different tenants get different buckets; same pair shares one', () => {
    const a = chatIpTenantKey({ ip: '203.0.113.9', tenantId: 't-a' });
    const b = chatIpTenantKey({ ip: '203.0.113.9', tenantId: 't-b' });
    expect(a).not.toBe(b);
    expect(chatIpTenantKey({ ip: '203.0.113.9', tenantId: 't-a' })).toBe(a);
  });
});

describe('backfill planner (dry-run logic)', () => {
  const appHost = 'bur-flow.vercel.app';
  it('seeds from website, skips configured, flags no-website without flipping required', () => {
    const plan = planBackfill([
      { id: '1', slug: 'shop', name: 'Shop', settings: { business: { website: 'https://example.com' } }, allowedDomains: '[]', hasConfigRow: true },
      { id: '2', slug: 'done', name: 'Done', settings: {}, allowedDomains: ['x.example.com'], hasConfigRow: true },
      { id: '3', slug: 'bare', name: 'Bare', settings: {}, allowedDomains: [], hasConfigRow: true },
      { id: '4', slug: 'fresh', name: 'Fresh', settings: {}, allowedDomains: [], allowlistRequired: 1, hasConfigRow: true },
    ], { appHost });
    expect(plan[0]).toMatchObject({ action: 'seed', setAllowlistRequired: true });
    expect(plan[0].seed).toEqual(expect.arrayContaining(['example.com', 'www.example.com', appHost]));
    expect(plan[1].action).toBe('skip-configured');
    expect(plan[2].action).toBe('flag-owner-prompt');
    expect(plan[3].action).toBe('already-required-empty');
  });

  it('operator override seeds exact domains (WagBreeze shape)', () => {
    const plan = planBackfill([
      { id: '1', slug: 'wag', name: 'Wag', settings: {}, allowedDomains: '[]', hasConfigRow: true },
    ], { appHost, overrides: { wag: ['wagbreeze-au.myshopify.com', 'wagbreeze.store', 'www.wagbreeze.store'] } });
    expect(plan[0].action).toBe('seed');
    expect(plan[0].seed).toEqual([
      'wagbreeze-au.myshopify.com', 'wagbreeze.store', 'www.wagbreeze.store', 'bur-flow.vercel.app',
    ]);
  });
});
