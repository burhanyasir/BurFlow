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
  recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';
import { redactLogProperties } from '../routes/admin';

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

  it('keeps allowlisted source/seq/clientTs and drops raw referrer, utm and wild clocks', () => {
    const now = 1_700_000_000_000;
    const ok = validateVisitorBatch({
      consent: 'not_denied', sessionKey: 'sess_abc12345',
      events: [
        { type: 'page_view', path: '/', source: 'google', seq: 1, ts: now - 1000 },
        { type: 'page_exit', path: '/', dwellMs: 200_000, seq: 2, ts: now },
        // Tampered client: raw referrer/utm as source, absurd seq, future ts.
        { type: 'page_view', path: '/cart', source: 'https://google.com/?q=jane@example.com', seq: 999_999_999, ts: now + 86_400_000 },
        { type: 'page_view', path: '/cart', source: 'partner-42-secret', seq: 1.5, ts: now - 30 * 86_400_000 },
      ],
    }, 't1', now);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.batch.events[0]).toMatchObject({ source: 'google', seq: 1, clientTs: now - 1000 });
      expect(ok.batch.events[1]).toMatchObject({ type: 'page_exit', dwellBucket: '180s+', seq: 2, clientTs: now });
      expect(ok.batch.events[2].source).toBeUndefined();
      expect(ok.batch.events[2].seq).toBeUndefined();
      expect(ok.batch.events[2].clientTs).toBeUndefined();
      expect(ok.batch.events[3].source).toBeUndefined();
      expect(ok.batch.events[3].seq).toBeUndefined();
      expect(ok.batch.events[3].clientTs).toBeUndefined();
      expect(JSON.stringify(ok.batch)).not.toContain('jane');
      expect(JSON.stringify(ok.batch)).not.toContain('partner-42');
    }
  });

  it('redacts sessionHash from admin log properties', () => {
    expect(redactLogProperties({ path: '/', sessionHash: 'abc123', source: 'google' }))
      .toEqual({ path: '/', source: 'google' });
    expect(redactLogProperties({ sessionKey: 'raw-key', seq: 3 })).toEqual({ seq: 3 });
    expect(redactLogProperties(null)).toBeNull();
    expect(redactLogProperties('plain')).toBe('plain');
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
      { path: '/products/cooling-vest', pageType: 'product', views: 1, sessions: 1 },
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

  it('aggregates source, entry/exit, dwell buckets and journeys by session', async () => {
    const now = Date.now();
    const journey = [
      { type: 'page_view', path: '/', pageType: 'home', source: 'google', seq: 1, ts: now - 6000 },
      { type: 'page_exit', path: '/', pageType: 'home', dwellMs: 45_000, seq: 2, ts: now - 5000 },
      { type: 'page_view', path: '/products/vest', pageType: 'product', source: 'google', seq: 3, ts: now - 4000 },
      { type: 'page_exit', path: '/products/vest', pageType: 'product', dwellMs: 5_000, seq: 4, ts: now - 3000 },
      { type: 'page_view', path: '/cart', pageType: 'cart', source: 'google', seq: 5, ts: now - 2000 },
      { type: 'page_exit', path: '/cart', pageType: 'cart', dwellMs: 90_000, seq: 6, ts: now - 1000 },
    ];
    // Delivered out of order: seq, not arrival order, defines the journey.
    const shuffled = [journey[4], journey[0], journey[5], journey[2], journey[1], journey[3]];
    const a = await request('POST', '/api/widget/behavior', {
      consent: 'not_denied', sessionKey: 'sess_journey_a', events: shuffled,
    }, tokenB);
    expect(a.status).toBe(202);
    const b = await request('POST', '/api/widget/behavior', {
      consent: 'not_denied', sessionKey: 'sess_journey_b',
      events: [
        { type: 'page_view', path: '/', pageType: 'home', source: 'instagram', seq: 1, ts: now - 2000 },
        { type: 'page_exit', path: '/', pageType: 'home', dwellMs: 5_000, seq: 2, ts: now - 1000 },
      ],
    }, tokenB);
    expect(b.status).toBe(202);

    const funnel = await request('GET', '/api/analytics/visitor-funnel?days=30', undefined, tokenB);
    expect(funnel.status).toBe(200);
    expect(funnel.body.totalSessions).toBe(2);
    expect(funnel.body.stages.find((s: any) => s.type === 'page_exit'))
      .toMatchObject({ events: 4, sessions: 2 });
    expect(funnel.body.sources).toEqual([
      { source: 'google', sessions: 1, pageViews: 3, sharePct: 50 },
      { source: 'instagram', sessions: 1, pageViews: 1, sharePct: 50 },
    ]);
    expect(funnel.body.entryPages).toEqual([{ path: '/', pageType: 'home', sessions: 2 }]);
    expect(funnel.body.exitPages).toEqual([
      { path: '/', pageType: 'home', sessions: 1 },
      { path: '/cart', pageType: 'cart', sessions: 1 },
    ]);
    expect(funnel.body.dwellBuckets).toEqual([
      { bucket: '<10s', exits: 2, sessions: 2, sharePct: 50 },
      { bucket: '10-30s', exits: 0, sessions: 0, sharePct: 0 },
      { bucket: '30-60s', exits: 1, sessions: 1, sharePct: 25 },
      { bucket: '60-180s', exits: 1, sessions: 1, sharePct: 25 },
      { bucket: '180s+', exits: 0, sessions: 0, sharePct: 0 },
    ]);
    expect(funnel.body.topJourneys).toContainEqual({
      journey: '/ → /products/vest → /cart', sessions: 1,
    });
    expect(funnel.body.topPaths).toContainEqual(
      { path: '/', pageType: 'home', views: 2, sessions: 2 },
    );
    expect(JSON.stringify(funnel.body)).not.toContain('sessionHash');
    expect(JSON.stringify(funnel.body)).not.toContain('sess_journey');
  });

  it('rejects denied consent at the API boundary', async () => {
    const res = await request('POST', '/api/widget/behavior', {
      consent: 'denied', sessionKey: 'sess_visitor_3',
      events: [{ type: 'page_view', path: '/' }],
    }, tokenA);
    expect(res.status).toBe(400);
  });
});


describe('proactive playbook A/B', () => {
  it('keeps allowlisted variants on proactive events only, drops the rest', () => {
    const ok = validateVisitorBatch({
      consent: 'granted', sessionKey: 'sess_variant_1',
      events: [
        { type: 'proactive_shown', path: '/cart', trigger: 'hesitation', variant: 'b' },
        { type: 'proactive_clicked', path: '/cart', trigger: 'hesitation', variant: 'b' },
        { type: 'page_view', path: '/cart', variant: 'b' },
        { type: 'proactive_dismissed', path: '/cart', variant: 'evil-variant' },
      ],
    }, 't1');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.batch.events[0].variant).toBe('b');
      expect(ok.batch.events[1].variant).toBe('b');
      expect(ok.batch.events[2].variant).toBeUndefined();
      expect(ok.batch.events[3].variant).toBeUndefined();
    }
  });

  it('splits funnel results by variant and names a leader only past the sample floor', () => {
    const db = createDatabase(':memory:');
    const users = new UserRepository(db);
    const tenants = new TenantRepository(db);
    const owner = users.create({ email: 'ab@test.example', password: 'password123', name: 'AB' });
    // analytics_events.tenant_id is a foreign key, so the tenants must exist.
    const tenantAb = tenants.create({ name: 'AB Co', ownerId: owner.id }).id;
    const tenantOther = tenants.create({ name: 'Other Co', ownerId: owner.id }).id;
    const batch = (events: any[]) => ({ sessionHash: 'hash-ab', events });
    const shown = (variant: string, n: number) => Array.from({ length: n }, () => ({
      type: 'proactive_shown', path: '/cart', pageType: 'cart', trigger: 'hesitation', variant,
    }));
    const clicked = (variant: string, n: number) => Array.from({ length: n }, () => ({
      type: 'proactive_clicked', path: '/cart', pageType: 'cart', trigger: 'hesitation', variant,
    }));

    // Small sample: A looks better, but no leader may be named yet.
    recordVisitorEvents(db as any, tenantAb, batch([
      ...shown('a', 4), ...clicked('a', 2), ...shown('b', 4), ...clicked('b', 1),
    ]) as any);
    let summary = getVisitorFunnelSummary(db as any, tenantAb, 30);
    expect(summary.proactive.leadingVariant).toBeNull();
    expect(summary.proactive.variants).toEqual([
      { variant: 'a', shown: 4, clicked: 2, dismissed: 0, clickRatePct: 50, dismissRatePct: 0 },
      { variant: 'b', shown: 4, clicked: 1, dismissed: 0, clickRatePct: 25, dismissRatePct: 0 },
    ]);

    // Past the floor on both sides (plus legacy unassigned events):
    // A 15/30 = 50%, B 6/30 = 20%, leader is A, totals reconcile.
    recordVisitorEvents(db as any, tenantAb, batch([
      ...shown('a', 26), ...clicked('a', 13),
      ...shown('b', 26), ...clicked('b', 5),
      { type: 'proactive_shown', path: '/cart', pageType: 'cart', trigger: 'hesitation' },
      { type: 'proactive_shown', path: '/cart', pageType: 'cart', trigger: 'hesitation' },
    ]) as any);
    summary = getVisitorFunnelSummary(db as any, tenantAb, 30);
    expect(summary.proactive.shown).toBe(62);
    expect(summary.proactive.leadingVariant).toBe('a');
    expect(summary.proactive.minShownForLeader).toBe(30);
    expect(summary.proactive.variants).toEqual([
      { variant: 'a', shown: 30, clicked: 15, dismissed: 0, clickRatePct: 50, dismissRatePct: 0 },
      { variant: 'b', shown: 30, clicked: 6, dismissed: 0, clickRatePct: 20, dismissRatePct: 0 },
      { variant: 'unassigned', shown: 2, clicked: 0, dismissed: 0, clickRatePct: 0, dismissRatePct: 0 },
    ]);
    // Tenant isolation holds for the split too.
    const other = getVisitorFunnelSummary(db as any, tenantOther, 30);
    expect(other.proactive.variants.every((v) => v.shown === 0)).toBe(true);
    expect(other.proactive.leadingVariant).toBeNull();
    db.close();
  });
});
