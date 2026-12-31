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

  it('rejects denied, missing or not-yet-granted consent and bad session keys', () => {
    const base = { sessionKey: 'sess_abc12345', events: [{ type: 'page_view', path: '/' }] };
    expect(validateVisitorBatch({ ...base, consent: 'denied' }, 't1').ok).toBe(false);
    expect(validateVisitorBatch(base, 't1').ok).toBe(false);
    // Consent-granted-only: no signal yet is not consent.
    expect(validateVisitorBatch({ ...base, consent: 'not_denied' }, 't1').ok).toBe(false);
    expect(validateVisitorBatch({ ...base, consent: 'granted', sessionKey: 'x' }, 't1').ok).toBe(false);
    expect(validateVisitorBatch({ ...base, consent: 'granted' }, 't1').ok).toBe(true);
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
      consent: 'granted', sessionKey: 'sess_abc12345',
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
      consent: 'granted',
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
      consent: 'granted', sessionKey: 'sess_journey_a', events: shuffled,
    }, tokenB);
    expect(a.status).toBe(202);
    const b = await request('POST', '/api/widget/behavior', {
      consent: 'granted', sessionKey: 'sess_journey_b',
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

describe('visitor batch replay dedupe (dash2232)', () => {
  it('replaying the same session+seq batch does not double-count events', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'replay@test.example', password: 'password123', name: 'Replay' });
      const tenantId = tenants.create({ name: 'Replay Co', ownerId: owner.id }).id;
      const payload = {
        consent: 'granted', sessionKey: 'sess_replay_1',
        events: [
          { type: 'page_view', path: '/', source: 'google', seq: 1 },
          { type: 'add_to_cart', path: '/products/vest', seq: 2 },
          { type: 'page_exit', path: '/products/vest', dwellMs: 45_000, seq: 3 },
        ],
      };
      const first = validateVisitorBatch(payload, tenantId);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(recordVisitorEvents(db as any, tenantId, first.batch)).toBe(3);
      // Exact replay (double embed / retried POST): nothing new stored.
      const replay = validateVisitorBatch(payload, tenantId);
      expect(replay.ok).toBe(true);
      if (!replay.ok) return;
      expect(recordVisitorEvents(db as any, tenantId, replay.batch)).toBe(0);
      // A later genuine event from the same session still records, and
      // the same seq on a different type is a different event.
      const next = validateVisitorBatch({
        consent: 'granted', sessionKey: 'sess_replay_1',
        events: [
          { type: 'page_view', path: '/cart', seq: 4 },
          { type: 'cart_view', path: '/cart', seq: 4 },
          // Duplicate inside one batch: second copy dropped.
          { type: 'checkout_view', path: '/checkout', seq: 5 },
          { type: 'checkout_view', path: '/checkout', seq: 5 },
        ],
      }, tenantId);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      expect(recordVisitorEvents(db as any, tenantId, next.batch)).toBe(3);
      // Legacy events without seq cannot be told apart from a genuine
      // repeat, so they still record every time.
      const legacy = validateVisitorBatch({
        consent: 'granted', sessionKey: 'sess_replay_1',
        events: [{ type: 'proactive_shown', path: '/cart', trigger: 'hesitation' }],
      }, tenantId);
      expect(legacy.ok).toBe(true);
      if (!legacy.ok) return;
      expect(recordVisitorEvents(db as any, tenantId, legacy.batch)).toBe(1);
      expect(recordVisitorEvents(db as any, tenantId, legacy.batch)).toBe(1);

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      const stage = (type: string) => summary.stages.find((s) => s.type === type);
      expect(stage('page_view')?.events).toBe(2);
      expect(stage('add_to_cart')?.events).toBe(1);
      expect(stage('checkout_view')?.events).toBe(1);
      expect(summary.dwellBuckets.find((d) => d.bucket === '30-60s')?.exits).toBe(1);
      expect(summary.dailySessions.reduce((sum, d) => sum + d.pageViews, 0)).toBe(2);
    } finally {
      db.close();
    }
  });
});

describe('per-type funnel signals server gate (dash0032)', () => {
  it('store gets no booking stage; clinic/SaaS get no commerce sequential funnel; unknown keeps both rescues', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const mk = (email: string, name: string, businessType?: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        if (businessType) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        // Same recorded commerce journey on every tenant: a stray
        // /shop page on a clinic must not turn it into a store.
        const batch = validateVisitorBatch({
          consent: 'granted', sessionKey: 'sess_gate_1234',
          events: [
            { type: 'page_view', path: '/', seq: 1 },
            { type: 'product_view', path: '/products/vest', seq: 2 },
            { type: 'add_to_cart', path: '/products/vest', seq: 3 },
            { type: 'checkout_view', path: '/checkout', seq: 4 },
          ],
        }, tenantId);
        expect(batch.ok).toBe(true);
        if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        return tenantId;
      };
      const store = getVisitorFunnelSummary(db as any, mk('gate-store@test.example', 'Gate Store', 'ecommerce'), 30);
      const clinic = getVisitorFunnelSummary(db as any, mk('gate-clinic@test.example', 'Gate Clinic', 'clinic'), 30);
      const saas = getVisitorFunnelSummary(db as any, mk('gate-saas@test.example', 'Gate SaaS', 'saas'), 30);
      const unknown = getVisitorFunnelSummary(db as any, mk('gate-unknown@test.example', 'Gate Unknown'), 30);
      const stageTypes = (s: typeof store) => s.engagementFunnel.stages.map((x) => x.type);

      // Known store: bought row yes, booking/demo row never (server-side,
      // not just frontend hiding), commerce funnel intact.
      expect(stageTypes(store)).toContain('purchase');
      expect(stageTypes(store)).not.toContain('booking');
      expect(store.engagementFunnel.note).not.toMatch(/booking/i);
      expect(store.sequentialFunnel.map((s) => s.type)).toEqual(
        ['page_view', 'product_view', 'add_to_cart', 'checkout_view']);

      // Known clinic/SaaS: booking/demo row yes, no purchase (existing
      // gate) and no product/cart/checkout sequential funnel at all.
      for (const summary of [clinic, saas]) {
        expect(stageTypes(summary)).toContain('booking');
        expect(stageTypes(summary)).not.toContain('purchase');
        expect(summary.sequentialFunnel).toEqual([]);
        expect(summary.orderFeed).toBeNull();
      }

      // Unknown kind: both recorded-data rescues stay available so a
      // tenant that skipped onboarding loses neither signal.
      expect(stageTypes(unknown)).toContain('booking');
      expect(stageTypes(unknown)).toContain('purchase');
      expect(unknown.sequentialFunnel).toHaveLength(4);
    } finally {
      db.close();
    }
  });
});

describe('per-type raw stages/comparison/topPaths server gate (dash0232)', () => {
  it('clinic/SaaS get no commerce raw stages, comparison stages or commerce paths; store/unknown keep them', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const mk = (email: string, name: string, businessType?: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        if (businessType) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        // Same recorded commerce journey on every tenant, including
        // commerce page views (topPaths/entry/exit/journeys) and a
        // pricing view (generic — must survive every gate).
        const batch = validateVisitorBatch({
          consent: 'granted', sessionKey: 'sess_rawgate_1',
          events: [
            { type: 'page_view', path: '/', seq: 1 },
            { type: 'page_view', path: '/products/vest', seq: 2 },
            { type: 'product_view', path: '/products/vest', seq: 3 },
            { type: 'add_to_cart', path: '/products/vest', seq: 4 },
            { type: 'page_view', path: '/cart', seq: 5 },
            { type: 'cart_view', path: '/cart', seq: 6 },
            { type: 'page_view', path: '/checkout', seq: 7 },
            { type: 'checkout_view', path: '/checkout', seq: 8 },
            { type: 'page_view', path: '/pricing', seq: 9 },
            { type: 'widget_open', path: '/pricing', seq: 10 },
            { type: 'page_exit', path: '/checkout', dwellMs: 20_000, seq: 11 },
          ],
        }, tenantId);
        expect(batch.ok).toBe(true);
        if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        return tenantId;
      };
      const summaries = {
        store: getVisitorFunnelSummary(db as any, mk('raw-store@test.example', 'Raw Store', 'ecommerce'), 30, new Date(), { compare: true }),
        clinic: getVisitorFunnelSummary(db as any, mk('raw-clinic@test.example', 'Raw Clinic', 'clinic'), 30, new Date(), { compare: true }),
        saas: getVisitorFunnelSummary(db as any, mk('raw-saas@test.example', 'Raw SaaS', 'saas'), 30, new Date(), { compare: true }),
        unknown: getVisitorFunnelSummary(db as any, mk('raw-unknown@test.example', 'Raw Unknown'), 30, new Date(), { compare: true }),
      };
      const commerce = ['product_view', 'cart_view', 'add_to_cart', 'checkout_view'];
      const commercePaths = ['/products/vest', '/cart', '/checkout'];

      for (const summary of [summaries.clinic, summaries.saas]) {
        // Raw stage counts: no commerce types at all server-side.
        expect(summary.stages.map((s) => s.type)).not.toEqual(
          expect.arrayContaining(commerce));
        // Generic stages survive.
        expect(summary.stages.map((s) => s.type)).toEqual(
          expect.arrayContaining(['page_view', 'widget_open', 'message_sent']));
        // Comparison: neither window nor deltas carry commerce types.
        expect(summary.comparison?.current.stages.map((s) => s.type)).not.toEqual(
          expect.arrayContaining(commerce));
        expect(summary.comparison?.previous.stages.map((s) => s.type)).not.toEqual(
          expect.arrayContaining(commerce));
        expect(summary.comparison?.stageDeltas.map((s) => s.type)).not.toEqual(
          expect.arrayContaining(commerce));
        // Paths: no commerce page types/paths anywhere they surface.
        for (const list of [summary.topPaths, summary.entryPages, summary.exitPages]) {
          expect(list.map((p) => p.path)).not.toEqual(expect.arrayContaining(commercePaths));
          expect(list.map((p) => p.pageType)).not.toEqual(
            expect.arrayContaining(['product', 'cart', 'checkout']));
        }
        expect(summary.topPaths.map((p) => p.path)).toContain('/pricing');
        for (const j of summary.topJourneys) {
          for (const p of commercePaths) expect(j.journey).not.toContain(p);
        }
      }

      // Store + unknown (recorded-data rescue) keep every commerce signal.
      for (const summary of [summaries.store, summaries.unknown]) {
        expect(summary.stages.map((s) => s.type)).toEqual(expect.arrayContaining(commerce));
        expect(summary.stages.find((s) => s.type === 'add_to_cart')?.events).toBe(1);
        expect(summary.comparison?.current.stages.map((s) => s.type)).toEqual(
          expect.arrayContaining(commerce));
        expect(summary.comparison?.stageDeltas.map((s) => s.type)).toEqual(
          expect.arrayContaining(commerce));
        expect(summary.topPaths.map((p) => p.path)).toEqual(
          expect.arrayContaining(commercePaths));
        expect(summary.topJourneys.some((j) => j.journey.includes('/checkout'))).toBe(true);
      }
    } finally {
      db.close();
    }
  });
});

describe('per-type dwell/journey server gate (dash0832)', () => {
  it('clinic/SaaS dwell excludes commerce page exits; journeys mark gated steps instead of fabricating a direct transition', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const mk = (email: string, name: string, businessType?: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        if (businessType) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        const batches = [
          {
            sessionKey: 'sess_dwell_1',
            events: [
              { type: 'page_view', path: '/', seq: 1 },
              { type: 'page_view', path: '/products/vest', seq: 2 },
              { type: 'page_view', path: '/pricing', seq: 3 },
              // Time stayed on a stray checkout page is a store signal.
              { type: 'page_exit', path: '/checkout', dwellMs: 45_000, seq: 4 },
              { type: 'page_exit', path: '/pricing', dwellMs: 5_000, seq: 5 },
            ],
          },
          {
            sessionKey: 'sess_dwell_2',
            events: [
              { type: 'page_view', path: '/cart', seq: 1 },
              { type: 'page_view', path: '/services', seq: 2 },
            ],
          },
          {
            sessionKey: 'sess_dwell_3',
            events: [
              { type: 'page_view', path: '/about', seq: 1 },
              { type: 'page_view', path: '/checkout', seq: 2 },
            ],
          },
        ];
        for (const b of batches) {
          const batch = validateVisitorBatch({ consent: 'granted', ...b }, tenantId);
          expect(batch.ok).toBe(true);
          if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        }
        return tenantId;
      };
      const summaries = {
        store: getVisitorFunnelSummary(db as any, mk('dwell-store@test.example', 'Dwell Store', 'ecommerce'), 30),
        clinic: getVisitorFunnelSummary(db as any, mk('dwell-clinic@test.example', 'Dwell Clinic', 'clinic'), 30),
        saas: getVisitorFunnelSummary(db as any, mk('dwell-saas@test.example', 'Dwell SaaS', 'saas'), 30),
        unknown: getVisitorFunnelSummary(db as any, mk('dwell-unknown@test.example', 'Dwell Unknown'), 30),
      };
      const dwell = (s: typeof summaries.store, bucket: string) =>
        s.dwellBuckets.find((d) => d.bucket === bucket)?.exits;
      const journeys = (s: typeof summaries.store) => s.topJourneys.map((j) => j.journey);

      for (const summary of [summaries.clinic, summaries.saas]) {
        // Checkout dwell never enters a booking/SaaS time-stayed mix;
        // the tenant's own pricing dwell still does.
        expect(dwell(summary, '30-60s')).toBe(0);
        expect(dwell(summary, '<10s')).toBe(1);
        // Gated steps are marked, never silently joined over: no
        // fabricated "/ -> /pricing" direct transition, no landing
        // page promoted from /services, no commerce path named.
        expect(journeys(summary)).toContain('/ → … → /pricing');
        expect(journeys(summary)).toContain('… → /services');
        expect(journeys(summary)).toContain('/about → …');
        expect(journeys(summary)).not.toContain('/ → /pricing');
        for (const j of journeys(summary)) {
          expect(j).not.toMatch(/products|cart|checkout/);
        }
      }

      // Store + unknown (recorded-data rescue) keep full dwell/journeys.
      for (const summary of [summaries.store, summaries.unknown]) {
        expect(dwell(summary, '30-60s')).toBe(1);
        expect(dwell(summary, '<10s')).toBe(1);
        expect(journeys(summary)).toContain('/ → /products/vest → /pricing');
        expect(journeys(summary)).toContain('/cart → /services');
        expect(journeys(summary)).toContain('/about → /checkout');
      }
    } finally {
      db.close();
    }
  });
});
