import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import { guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';
import { createWidgetRoutes, publicWidgetConfig, originAllowedForDomains } from '../routes/widget';
import { createChatRoutes, MAX_EVENT_STREAMS_PER_IP } from '../routes/chat';
import { widgetHandoffIpLimiter, widgetHandoffTenantLimiter } from '../routes/widget-handoff';
import { normalizeMessageContent } from '../../../conversation-orchestrator/src/message-content';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

const REAL_TENANT = { id: 'tenant-123', slug: 'acme-store', subscriptionStatus: 'active' };

function tenantRepoWith(tenants: any[]) {
  return {
    findById: (id: string) => tenants.find((t) => t.id === id) || null,
    findBySlug: (slug: string) => tenants.find((t) => t.slug === slug) || null,
  } as any;
}
function configRepoWith(allowedDomains: string[] | null) {
  return { get: () => (allowedDomains === null ? null : { allowedDomains }) } as any;
}

function runMiddleware(middleware: any, reqOverrides: Record<string, any> = {}) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqOverrides.headers || {})) headers[k.toLowerCase()] = v as string;
  const req: any = {
    method: 'GET', path: '/context', url: '/context', query: {}, body: {},
    ip: '198.51.100.1', tenantId: REAL_TENANT.id, ...reqOverrides, headers,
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

function widgetTokenFor(tenantId: string): string {
  const payload = {
    tenantId, type: 'widget',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 1800,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', process.env.WIDGET_SECRET as string).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

describe('guardPublicWidgetRoutes covers /context and /snippet', () => {
  const savedEnv = { ...process.env };
  beforeEach(() => {
    invalidateWidgetAuthCache();
    process.env.NODE_ENV = 'test';
    process.env.WIDGET_SECRET = 'test-widget-secret-public-surface';
    delete process.env.ALLOW_DEMO_SEED;
  });
  afterEach(() => {
    process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (savedEnv.WIDGET_SECRET === undefined) delete process.env.WIDGET_SECRET;
    else process.env.WIDGET_SECRET = savedEnv.WIDGET_SECRET;
    if (savedEnv.ALLOW_DEMO_SEED === undefined) delete process.env.ALLOW_DEMO_SEED;
    else process.env.ALLOW_DEMO_SEED = savedEnv.ALLOW_DEMO_SEED;
  });

  it('blocks /context for a suspended tenant even with a valid widget token', () => {
    // Enumeration uniformity (security9): on the public guard a suspended
    // tenant is indistinguishable from a nonexistent one — 404 'Tenant not
    // found', never 403 'not active' (which confirmed the slug exists and
    // revealed billing state to unauthenticated probing; the widget also
    // treats 403 as a transient token-refresh signal). Authenticated chat
    // token paths keep their explicit 403 elsewhere.
    const suspended = { ...REAL_TENANT, subscriptionStatus: 'cancelled' };
    const mw = guardPublicWidgetRoutes(tenantRepoWith([suspended]), configRepoWith([]));
    const result = runMiddleware(mw, { query: { token: widgetTokenFor(REAL_TENANT.id) } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'Tenant not found' });
    const missing = runMiddleware(
      guardPublicWidgetRoutes(tenantRepoWith([]), configRepoWith([])),
      { query: { token: widgetTokenFor(REAL_TENANT.id) } },
    );
    expect(missing.nextCalled).toBe(false);
    expect(result.status).toBe(missing.status);
    expect(result.body).toEqual(missing.body);
  });

  it('blocks /snippet when the origin is outside the allowlist', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([REAL_TENANT]), configRepoWith(['shop.example.com']));
    const result = runMiddleware(mw, {
      path: '/snippet', url: '/snippet',
      query: { token: widgetTokenFor(REAL_TENANT.id) },
      headers: { Origin: 'https://evil.example.net' },
    });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(403);
  });

  it('allows /context for an active tenant on an allowed origin', () => {
    const mw = guardPublicWidgetRoutes(tenantRepoWith([REAL_TENANT]), configRepoWith(['shop.example.com']));
    const result = runMiddleware(mw, {
      query: { token: widgetTokenFor(REAL_TENANT.id) },
      headers: { Origin: 'https://shop.example.com' },
    });
    expect(result.nextCalled).toBe(true);
  });

  it('blocks demo-tenant /context in production', () => {
    process.env.NODE_ENV = 'production';
    const demo = { id: 'demo-tenant', slug: 'demo-tenant', subscriptionStatus: 'trialing' };
    const mw = guardPublicWidgetRoutes(tenantRepoWith([demo]), configRepoWith([]));
    const result = runMiddleware(mw, { query: { token: widgetTokenFor('demo-tenant') } });
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(404);
  });

  it('blocks a Bearer-claimed suspended tenant on /config (blocking-only decode)', () => {
    const suspended = { ...REAL_TENANT, subscriptionStatus: 'cancelled' };
    const mw = guardPublicWidgetRoutes(tenantRepoWith([suspended]), configRepoWith([]));
    const bearer = jwt.sign({ sub: 'u1', tenantId: REAL_TENANT.id }, 'any-secret');
    const result = runMiddleware(mw, {
      path: '/config', url: '/config',
      headers: { Authorization: `Bearer ${bearer}` },
    });
    // Blocking-only decode of an UNVERIFIED Bearer claim: anyone can forge
    // the claim, so the block must stay enumeration-uniform (security9) —
    // 404 identical to a nonexistent tenant, never a confirming 403.
    expect(result.nextCalled).toBe(false);
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: 'Tenant not found' });
  });
});

describe('originAllowedForDomains semantics', () => {
  it('plain entry matches exact host only, never subdomains', () => {
    expect(originAllowedForDomains('https://example.com', ['example.com'])).toBe(true);
    expect(originAllowedForDomains('https://evil.example.com', ['example.com'])).toBe(false);
    expect(originAllowedForDomains('https://example.com.evil.net', ['example.com'])).toBe(false);
  });
  it('wildcard matches subdomains, not the apex', () => {
    expect(originAllowedForDomains('https://shop.example.com', ['*.example.com'])).toBe(true);
    expect(originAllowedForDomains('https://example.com', ['*.example.com'])).toBe(false);
  });
  it('legacy scheme/path entries still match; missing origin fails closed', () => {
    expect(originAllowedForDomains('https://shop.example.com', ['https://shop.example.com/path'])).toBe(true);
    expect(originAllowedForDomains('', ['example.com'])).toBe(false);
    expect(originAllowedForDomains('not a url', ['example.com'])).toBe(false);
    expect(originAllowedForDomains('https://anything.example', [])).toBe(true);
  });
});

describe('publicWidgetConfig read-time caps', () => {
  it('caps arrays/strings and never exposes secrets or internal fields', () => {
    const config = publicWidgetConfig({
      companyName: 'Acme',
      notificationEmail: 'owner@acme.example',
      slackWebhookUrl: 'https://hooks.example/secret',
      customWebhookUrl: 'https://example.com/hook',
      alertEmails: 'a@acme.example',
      allowedDomains: ['example.com'],
      starterOptions: Array.from({ length: 50 }, (_, i) => `option-${i}-${'x'.repeat(300)}`),
      suggestedActions: Array.from({ length: 50 }, (_, i) => ({
        id: `id-${i}`, label: `Label ${i}`, action: 'send_text',
        payload: 'p'.repeat(5000), internalNote: 'do-not-leak',
      })),
      customCss: 'c'.repeat(50_000),
      businessProfile: {
        businessType: 'ecommerce', phone: '+1-555-0100', email: 'owner@acme.example',
        systemPromptHint: 'internal prompt', description: 'd'.repeat(5000),
      },
    }) as any;
    expect(config).not.toHaveProperty('notificationEmail');
    expect(config).not.toHaveProperty('slackWebhookUrl');
    expect(config).not.toHaveProperty('customWebhookUrl');
    expect(config).not.toHaveProperty('alertEmails');
    expect(config).not.toHaveProperty('allowedDomains');
    expect(config.starterOptions).toHaveLength(10);
    expect(config.starterOptions[0].length).toBeLessThanOrEqual(200);
    expect(config.suggestedActions).toHaveLength(10);
    expect(config.suggestedActions[0].payload.length).toBeLessThanOrEqual(500);
    expect(config.suggestedActions[0]).not.toHaveProperty('internalNote');
    expect(config.customCss.length).toBeLessThanOrEqual(5000);
    expect(config.businessProfile).not.toHaveProperty('phone');
    expect(config.businessProfile).not.toHaveProperty('email');
    expect(config.businessProfile).not.toHaveProperty('systemPromptHint');
    expect(config.businessProfile.description.length).toBeLessThanOrEqual(500);
  });
});

describe('widget config write sanitize (allowedDomains / suggestedActions)', () => {
  const JWT_SECRET = 'test-secret-public-surface';
  let server: http.Server;
  let port: number;
  let stored: any = null;

  beforeEach(async () => {
    stored = null;
    const widgetConfigRepo: any = {
      get: () => stored,
      upsert: (_tenantId: string, data: any) => { stored = { ...stored, ...data }; return stored; },
    };
    const tenantRepo: any = {
      findById: () => REAL_TENANT,
      findBySlug: () => REAL_TENANT,
      findByOwner: () => [REAL_TENANT],
      roleForUser: () => 'owner',
    };
    const app = express();
    app.use(express.json());
    app.use('/api/widget', createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo));
    server = app.listen(0);
    port = (server.address() as any).port;
  });
  afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });

  function putConfig(body: any) {
    const token = jwt.sign({ sub: 'u1', tenantId: REAL_TENANT.id, role: 'owner' }, JWT_SECRET);
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1', port, path: '/api/widget/config', method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  it('normalizes allowedDomains to bare hostnames', async () => {
    const res = await putConfig({ allowedDomains: ['https://Shop.Example.com/path', '*.example.org', 'localhost:3000'] });
    expect(res.status).toBe(200);
    expect(res.body.config.allowedDomains).toEqual(['shop.example.com', '*.example.org', 'localhost']);
  });

  it('rejects invalid allowedDomains entries', async () => {
    const res = await putConfig({ allowedDomains: ['not a domain'] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('allowedDomains');
  });

  it('rejects oversized suggestedActions fields and unknown actions', async () => {
    const bigPayload = await putConfig({ suggestedActions: [{ label: 'Hi', payload: 'p'.repeat(501) }] });
    expect(bigPayload.status).toBe(400);
    const badAction = await putConfig({ suggestedActions: [{ label: 'Hi', action: 'run_script' }] });
    expect(badAction.status).toBe(400);
    const ok = await putConfig({ suggestedActions: [{ label: 'Hi', action: 'navigate', payload: 'https://example.com' }] });
    expect(ok.status).toBe(200);
  });
});

describe('chat session/idempotency validation, history and events bounds', () => {
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    vi.mocked(executePipeline).mockResolvedValue({
      response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50, buyingIntentScore: 0,
      stage: 'discovery', composition: {}, policy: {}, latencyMs: 1,
      quickReplies: [], uiState: { state: 'idle' }, cta: null, suggestedOptions: [], productCards: [],
    } as any);
    const conversationRepo: any = {
      findBySession: () => null,
      create: (tenantId: string, sessionId: string) => ({ id: 'conv-1', tenantId, sessionId, messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const messageRepo: any = {
      create: () => ({}),
      listOperatorAfter: () => [],
    };
    const usageRepo: any = {
      getOrCreate: () => ({ costUsd: 0 }),
      incrementMessages: () => {}, incrementTokens: () => {}, incrementCost: () => {},
    };
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = req.headers['x-test-tenant'] || 'tenant-chat-test';
      next();
    });
    app.use('/api/chat', createChatRoutes(conversationRepo, messageRepo, usageRepo));
    server = app.listen(0);
    port = (server.address() as any).port;
  });
  afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });

  function request(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = body ? JSON.stringify(body) : '';
      const req = http.request({
        hostname: '127.0.0.1', port, path, method,
        headers: { 'content-type': 'application/json', ...headers },
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed: any = null;
          try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  it('rejects non-string, oversized and malformed sessionIds', async () => {
    const h = { 'x-forwarded-for': '198.51.100.10', 'x-test-tenant': 'tenant-session-validation' };
    expect((await request('POST', '/api/chat/', { message: 'hi', sessionId: { evil: true } }, h)).status).toBe(400);
    expect((await request('POST', '/api/chat/', { message: 'hi', sessionId: 'x'.repeat(201) }, h)).status).toBe(400);
    expect((await request('POST', '/api/chat/', { message: 'hi', sessionId: 'bad session!' }, h)).status).toBe(400);
    expect((await request('POST', '/api/chat/', { message: 'hi', sessionId: 'session_abc-123' }, h)).status).toBe(200);
  });

  it('rejects oversized idempotency keys', async () => {
    const h = { 'x-forwarded-for': '198.51.100.11', 'x-test-tenant': 'tenant-idempotency' };
    const res = await request('POST', '/api/chat/', { message: 'hi', idempotencyKey: 'k'.repeat(129) }, h);
    expect(res.status).toBe(400);
  });

  it('mints an unguessable session id when none is supplied', async () => {
    const h = { 'x-forwarded-for': '198.51.100.12', 'x-test-tenant': 'tenant-mint' };
    const res = await request('POST', '/api/chat/', { message: 'hi' }, h);
    expect(res.status).toBe(200);
    expect(res.body.sessionId).toMatch(/^session_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('validates sessionId on history and events', async () => {
    const h = { 'x-forwarded-for': '198.51.100.13', 'x-test-tenant': 'tenant-history-validation' };
    expect((await request('GET', '/api/chat/history?sessionId=bad%20session!', undefined, h)).status).toBe(400);
    expect((await request('GET', '/api/chat/history?sessionId=session_ok', undefined, h)).status).toBe(200);
    expect((await request('GET', '/api/chat/events?sessionId=' + 'x'.repeat(201), undefined, h)).status).toBe(400);
  });

  it('rate-limits history polling per IP+tenant', async () => {
    const h = { 'x-forwarded-for': '198.51.100.14', 'x-test-tenant': 'tenant-history-limit' };
    let lastStatus = 0;
    for (let i = 0; i < 61; i++) {
      lastStatus = (await request('GET', '/api/chat/history?sessionId=session_ok', undefined, h)).status;
    }
    expect(lastStatus).toBe(429);
  });

  it('caps concurrent event streams per IP and releases slots on close', async () => {
    const headers = { 'x-forwarded-for': '198.51.100.15', 'x-test-tenant': 'tenant-events-cap' };
    const openStream = () => new Promise<{ status: number; req: http.ClientRequest }>((resolve, reject) => {
      const req = http.get({
        hostname: '127.0.0.1', port,
        path: '/api/chat/events?sessionId=session_events',
        headers,
      }, (res) => {
        res.resume();
        resolve({ status: res.statusCode || 0, req });
      });
      req.on('error', reject);
    });
    const streams: http.ClientRequest[] = [];
    for (let i = 0; i < MAX_EVENT_STREAMS_PER_IP; i++) {
      const s = await openStream();
      expect(s.status).toBe(200);
      streams.push(s.req);
    }
    const overflow = await openStream();
    expect(overflow.status).toBe(429);
    overflow.req.destroy();
    for (const req of streams) req.destroy();
    // Slot release is async (socket close) — poll briefly.
    let reopened = 0;
    for (let i = 0; i < 20 && reopened !== 200; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const s = await openStream();
      reopened = s.status;
      s.req.destroy();
    }
    expect(reopened).toBe(200);
  });
});

describe('handoff rate limiters', () => {
  it('caps handoffs per IP+tenant at 10/min', () => {
    let last: any = null;
    for (let i = 0; i < 11; i++) {
      last = runMiddleware(widgetHandoffIpLimiter, { ip: '198.51.100.20', tenantId: 'tenant-handoff-ip' });
    }
    expect(last.nextCalled).toBe(false);
    expect(last.status).toBe(429);
  });

  it('caps handoffs per tenant at 30/min across IPs', () => {
    let last: any = null;
    for (let i = 0; i < 31; i++) {
      last = runMiddleware(widgetHandoffTenantLimiter, { ip: `198.51.100.${30 + i}`, tenantId: 'tenant-handoff-cap' });
    }
    expect(last.nextCalled).toBe(false);
    expect(last.status).toBe(429);
  });
});

describe('multimodal payload caps', () => {
  const img = (n = 100) => ({
    type: 'image_url',
    image_url: { url: `data:image/png;base64,${'A'.repeat(n)}` },
  });

  it('rejects too many content blocks', () => {
    const blocks = Array.from({ length: 17 }, () => ({ type: 'text', text: 'hi' }));
    expect(() => normalizeMessageContent(blocks)).toThrow(/too many blocks/);
  });

  it('rejects too many images', () => {
    expect(() => normalizeMessageContent([img(), img(), img(), img(), img()])).toThrow(/too many images/);
  });

  it('rejects an oversized image data URI before regex validation', () => {
    expect(() => normalizeMessageContent([img(4_000_001)])).toThrow(/too large/);
  });

  it('still accepts a normal text+image message', () => {
    expect(normalizeMessageContent([{ type: 'text', text: 'what is this' }, img()])).toBe('what is this');
  });
});

describe('widget config for tenant without a config row', () => {
  let server: http.Server; let port: number;
  beforeEach(async () => {
    const tenant = { id: 'tenant-uuid-1', slug: 'gg-371d34', name: 'gg', subscriptionStatus: 'active' };
    const app = express(); app.use(express.json());
    app.use('/api/widget', createWidgetRoutes({ get: () => null } as any, 's', tenantRepoWith([tenant])));
    server = app.listen(0); port = (server.address() as any).port;
  });
  afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });
  function get(path: string) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path }, (res) => {
        let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
      }).on('error', reject);
    });
  }
  it('returns a default config by slug instead of Widget not configured', async () => {
    const res = await get('/api/widget/config/gg-371d34');
    expect(res.status).toBe(200);
    expect(res.body.companyName).toBe('gg');
    expect(res.body.greeting).toContain('gg');
  });
  it('still 404s for an unknown tenant', async () => {
    const res = await get('/api/widget/config/nope-unknown');
    expect(res.status).toBe(404);
  });
});

describe('widget default config isolation for a cancelled tenant', () => {
  it('does not serve the default config by slug through the public guard', async () => {
    // Production wiring (src/index.ts): guardPublicWidgetRoutes runs in
    // front of the widget router, so validatePublicWidgetTenant must stop
    // a cancelled tenant before configForTenant can synthesise a default.
    invalidateWidgetAuthCache();
    const tenant = { id: 'tenant-uuid-cancelled', slug: 'cancelled-store', name: 'Cancelled Store', subscriptionStatus: 'cancelled' };
    const tenants = tenantRepoWith([tenant]);
    const configRepo = { get: () => null } as any;
    const app = express(); app.use(express.json());
    app.use('/api/widget', guardPublicWidgetRoutes(tenants, configRepo), createWidgetRoutes(configRepo, 's', tenants));
    const server = app.listen(0);
    const port = (server.address() as any).port;
    try {
      const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/widget/config/cancelled-store' }, (r) => {
          let raw = ''; r.on('data', (c) => { raw += c; });
          r.on('end', () => resolve({ status: r.statusCode || 0, body: raw ? JSON.parse(raw) : null }));
        }).on('error', reject);
      });
      // Enumeration uniformity (security9): unauthenticated slug probing
      // gets the same 404 as an unknown tenant, not a confirming 403.
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Tenant not found' });
      expect(res.body.companyName).toBeUndefined();
      expect(res.body.greeting).toBeUndefined();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      invalidateWidgetAuthCache();
    }
  });
});
