import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  RefreshTokenRepository, AnalyticsService,
} from '@conversation-engine/saas-core';
import { authMiddleware, publicChatAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAnalyticsRoutes } from '../routes/analytics';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';
import {
  sanitizePath, classifyPageType, validateVisitorBatch,
} from '../services/visitor-behavior';

describe('visitor behavior validation + sanitization', () => {
  it('strips query/hash and redacts identifying path segments', () => {
    expect(sanitizePath('/products/cooling-vest?utm_source=x#reviews')).toBe('/products/cooling-vest');
    expect(sanitizePath('https://shop.example/products/vest?email=a@b.example')).toBe('/products/vest');
    expect(sanitizePath('/account/jane@example.com/orders/03001234567')).toBe('/account/:redacted/orders/:redacted');
    expect(sanitizePath('')).toBe('/');
    expect(sanitizePath(42)).toBe('/');
  });

  it('classifies page types', () => {
    expect(classifyPageType('/')).toBe('home');
    expect(classifyPageType('/products/vest')).toBe('product');
    expect(classifyPageType('/cart')).toBe('cart');
    expect(classifyPageType('/checkout')).toBe('checkout');
    expect(classifyPageType('/pricing')).toBe('pricing');
    expect(classifyPageType('/about')).toBe('other');
  });

  it('rejects denied or missing consent and bad session keys', () => {
    const base = { sessionKey: 'sess_abc12345', events: [{ type: 'page_view', path: '/' }] };
    expect(validateVisitorBatch({ ...base, consent: 'denied' }, 't1').ok).toBe(false);
    expect(validateVisitorBatch(base, 't1').ok).toBe(false);
    expect(validateVisitorBatch({ ...base, consent: 'granted', sessionKey: 'x' }, 't1').ok).toBe(false);
    expect(validateVisitorBatch({ ...base, consent: 'not_denied' }, 't1').ok).toBe(true);
  });

  it('rejects unknown event types and oversized batches, drops unknown fields', () => {
    const bad = validateVisitorBatch({
      consent: 'granted', sessionKey: 'sess_abc12345',
      events: [{ type: 'keystroke', path: '/' }],
    }, 't1');
    expect(bad.ok).toBe(false);

    const many = validateVisitorBatch({
      consent: 'granted', sessionKey: 'sess_abc12345',
      events: Array.from({ length: 21 }, () => ({ type: 'page_view', path: '/' })),
    }, 't1');
    expect(many.ok).toBe(false);

    const ok = validateVisitorBatch({
      consent: 'granted', sessionKey: 'sess_abc12345', email: 'jane@example.com',
      events: [{
        type: 'hesitation', path: '/products/vest?ref=jane@example.com', pageType: 'product',
        dwellMs: 40_000, scrollDepthPct: 80, name: 'Jane', phone: '03001234567',
        userAgent: 'secret-agent', title: 'Jane cart',
      }],
    }, 't1');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.batch.events).toEqual([{
        type: 'hesitation', path: '/products/vest', pageType: 'product',
        dwellBucket: '30-60s', scrollBucket: '75-100%',
      }]);
      expect(JSON.stringify(ok.batch)).not.toContain('jane');
      expect(JSON.stringify(ok.batch)).not.toContain('sess_abc12345');
    }
  });

  it('hashes the session key per tenant', () => {
    const payload = {
      consent: 'granted', sessionKey: 'sess_abc12345',
      events: [{ type: 'page_view', path: '/' }],
    };
    const a = validateVisitorBatch(payload, 'tenant-a');
    const b = validateVisitorBatch(payload, 'tenant-b');
    expect(a.ok && b.ok && a.batch.sessionHash !== b.batch.sessionHash).toBe(true);
  });
});

// ─── API: tenant-scoped ingest + owner funnel ─────────────────

const JWT_SECRET = 'visitor-behavior-test-secret';
let db: any;
let app: express.Express;
let tokenA: string;
let tokenB: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/widget/behavior', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo), tenantGuard,
    createVisitorBehaviorIngestRoutes(db));
  app.use('/api/analytics', auth, tenantGuard, createAnalyticsRoutes(new AnalyticsService(db), db));

  const a = await request('POST', '/api/auth/signup', {
    email: 'behavior-a@test.example', password: 'password123', name: 'Owner A', companyName: 'Store A',
  });
  tokenA = a.body.token;
  const b = await request('POST', '/api/auth/signup', {
    email: 'behavior-b@test.example', password: 'password123', name: 'Owner B', companyName: 'Store B',
  });
  tokenB = b.body.token;
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('visitor behavior API', () => {
  it('ingests a batch and serves an aggregate funnel to the owner only', async () => {
    const ingest = await request('POST', '/api/widget/behavior', {
      consent: 'not_denied',
      sessionKey: 'sess_visitor_1',
      tenantId: 'someone-elses-tenant',
      events: [
        { type: 'page_view', path: '/products/cooling-vest?email=jane@example.com', pageType: 'product' },
        { type: 'product_view', path: '/products/cooling-vest', pageType: 'product' },
        { type: 'hesitation', path: '/products/cooling-vest', pageType: 'product', dwellMs: 30_000 },
        { type: 'proactive_shown', path: '/products/cooling-vest', pageType: 'product', trigger: 'hesitation' },
        { type: 'proactive_clicked', path: '/products/cooling-vest', pageType: 'product', trigger: 'hesitation' },
        { type: 'cart_view', path: '/cart', pageType: 'cart' },
      ],
    }, tokenA);
    expect(ingest.status).toBe(202);
    expect(ingest.body.recorded).toBe(6);

    const funnel = await request('GET', '/api/analytics/visitor-funnel?days=30', undefined, tokenA);
    expect(funnel.status).toBe(200);
    const stage = (type: string) => funnel.body.stages.find((s: any) => s.type === type);
    expect(stage('page_view')).toMatchObject({ events: 1, sessions: 1, conversionFromPageViewPct: 100 });
    expect(stage('product_view').sessions).toBe(1);
    expect(stage('cart_view').sessions).toBe(1);
    expect(stage('checkout_view')).toMatchObject({ events: 0, sessions: 0 });
    expect(funnel.body.proactive).toMatchObject({ shown: 1, clicked: 1, clickRatePct: 100 });
    expect(funnel.body.topPaths).toEqual([
      { path: '/products/cooling-vest', pageType: 'product', views: 1 },
    ]);
    expect(funnel.body.privacyNote).toContain('Aggregate only');
    expect(JSON.stringify(funnel.body)).not.toContain('jane');
    expect(JSON.stringify(funnel.body)).not.toContain('sess_visitor_1');

    // Stored rows carry no personal data either.
    const rows = db.prepare("SELECT properties FROM analytics_events WHERE event LIKE 'visitor_%'").all();
    expect(rows).toHaveLength(6);
    expect(JSON.stringify(rows)).not.toContain('jane');
    expect(JSON.stringify(rows)).not.toContain('sess_visitor_1');
  });

  it('keeps tenants isolated and requires auth', async () => {
    const funnelB = await request('GET', '/api/analytics/visitor-funnel', undefined, tokenB);
    expect(funnelB.status).toBe(200);
    expect(funnelB.body.stages.every((s: any) => s.events === 0)).toBe(true);
    expect(funnelB.body.topPaths).toEqual([]);

    const noAuth = await request('GET', '/api/analytics/visitor-funnel');
    expect(noAuth.status).toBe(401);
    const ingestNoAuth = await request('POST', '/api/widget/behavior', {
      consent: 'granted', sessionKey: 'sess_visitor_2',
      events: [{ type: 'page_view', path: '/' }],
    });
    expect(ingestNoAuth.status).toBe(401);
  });

  it('rejects denied consent at the API boundary', async () => {
    const res = await request('POST', '/api/widget/behavior', {
      consent: 'denied', sessionKey: 'sess_visitor_3',
      events: [{ type: 'page_view', path: '/' }],
    }, tokenA);
    expect(res.status).toBe(400);
  });
});
