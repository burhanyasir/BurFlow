import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  EnhancedApiKeyRepository, AnalyticsService, LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware, publicChatAuth, serverToServerAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAnalyticsRoutes } from '../routes/analytics';
import { createOrderFeedRoutes } from '../routes/order-feed';
import { createVisitorBehaviorIngestRoutes } from '../routes/visitor-behavior';
import { validateVisitorBatch, recordVisitorEvents } from '../services/visitor-behavior';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import { classifyBusinessType, ownerVisitorFunnelRows } from '../../../../../frontend/src/lib/business-kind-core';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import {
  visitorExitJourneyRows, orderFeedRevenueLabel, recordedOutcomeRows, visitorTrendSummary,
} from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * Team 2 dashboard bought/visitor gate (2026-12-25 12:32 PKT):
 * signed-in dashboard/bought proof, LOCAL SYNTHETIC end-to-end.
 * No real account/login/signup: synthetic owners in an in-memory DB,
 * widget-shaped visitor batches through the real ingest route, a
 * store order through the real order-feed route, then the signed-in
 * owner visitor-funnel API (the exact payload VisitorInsights
 * renders) shaped by the real frontend cores. Same commerce journey
 * on store / clinic / SaaS tenants: the store owner must see
 * how-many, page from/to, time stayed, add-to-cart and bought with
 * exact numbers; clinic/SaaS owners must see none of the store
 * signals (server gate + frontend rows), only their booking/demo.
 */

const JWT_SECRET = 'dash1232-synthetic-owner-proof-secret';

let db: any;
let server: http.Server;
let port: number;
const tenants: Record<string, { id: string; token: string; writeKey: string }> = {};

function request(
  method: string, path: string, body?: any, headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method, agent: false,
        headers: {
          'Content-Type': 'application/json', Connection: 'close',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw || '{}') }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const bearer = (kind: string) => ({ Authorization: `Bearer ${tenants[kind].token}` });

/** One full store journey + two lighter sessions, widget event shapes. */
async function ingestJourney(kind: string) {
  const sessions = [
    {
      sessionKey: 'sess_synth_buyer_1',
      events: [
        { type: 'page_view', path: '/', source: 'google', seq: 1 },
        { type: 'page_exit', path: '/', dwellMs: 45_000, seq: 2 },
        { type: 'page_view', path: '/products/vest', source: 'google', seq: 3 },
        { type: 'product_view', path: '/products/vest', seq: 4 },
        { type: 'add_to_cart', path: '/products/vest', seq: 5 },
        { type: 'page_exit', path: '/products/vest', dwellMs: 90_000, seq: 6 },
        { type: 'page_view', path: '/cart', source: 'google', seq: 7 },
        { type: 'cart_view', path: '/cart', seq: 8 },
        { type: 'page_exit', path: '/cart', dwellMs: 20_000, seq: 9 },
        { type: 'page_view', path: '/checkout', source: 'google', seq: 10 },
        { type: 'checkout_view', path: '/checkout', seq: 11 },
        { type: 'widget_open', path: '/checkout', seq: 12 },
        { type: 'message_sent', path: '/checkout', seq: 13 },
        { type: 'page_exit', path: '/checkout', dwellMs: 20_000, seq: 14 },
      ],
    },
    {
      sessionKey: 'sess_synth_browser_2',
      events: [
        { type: 'page_view', path: '/', source: 'direct', seq: 1 },
        { type: 'page_view', path: '/products/hammock', source: 'direct', seq: 2 },
        { type: 'product_view', path: '/products/hammock', seq: 3 },
        { type: 'page_exit', path: '/products/hammock', dwellMs: 5_000, seq: 4 },
      ],
    },
    {
      sessionKey: 'sess_synth_pricing_3',
      events: [
        { type: 'page_view', path: '/', source: 'google', seq: 1 },
        { type: 'page_view', path: '/pricing', source: 'google', seq: 2 },
        { type: 'page_exit', path: '/pricing', dwellMs: 200_000, seq: 3 },
      ],
    },
  ];
  for (const s of sessions) {
    const res = await request('POST', '/api/widget/behavior',
      { consent: 'not_denied', ...s }, bearer(kind));
    expect(res.status).toBe(202);
    expect(res.body.recorded).toBe(s.events.length);
  }
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const enhancedRepo = new EnhancedApiKeyRepository(db);

  const mk = (kind: string, businessType: string) => {
    const email = `${kind}@synth1232.test`;
    const owner = userRepo.create({ email, password: 'password123', name: `${kind} owner` });
    const tenant = tenantRepo.create({ name: `${kind} co`, ownerId: owner.id });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
       VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
    ).run(tenant.id, businessType, now, now);
    tenants[kind] = {
      id: tenant.id,
      token: generateToken(
        { sub: owner.id, email, name: `${kind} owner`, tenantId: tenant.id, role: 'owner' },
        JWT_SECRET,
      ),
      writeKey: enhancedRepo.create(tenant.id, 'orders', 'operator', owner.id, undefined, ['write'] as any).key,
    };
  };
  mk('store', 'ecommerce');
  mk('clinic', 'clinic');
  mk('saas', 'saas');

  const app = express();
  app.use(express.json());
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/widget/behavior', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo), tenantGuard,
    createVisitorBehaviorIngestRoutes(db));
  app.use('/api/analytics/order-events',
    serverToServerAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo),
    tenantGuard, createOrderFeedRoutes(db));
  app.use('/api/analytics', authMiddleware(JWT_SECRET, userRepo), tenantGuard,
    createAnalyticsRoutes(new AnalyticsService(db), db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });

  for (const kind of ['store', 'clinic', 'saas']) await ingestJourney(kind);

  // Recorded outcomes: every tenant gets a lead with a booking request;
  // only the store also gets a reported paid order (plus a duplicate
  // retry and a refunded second order that must not inflate bought).
  const leadRepo = new LeadRepository(db);
  for (const kind of ['store', 'clinic', 'saas']) {
    leadRepo.create({
      tenantId: tenants[kind].id, sessionId: `chat-${kind}`, email: `lead@${kind}.test`,
      qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
      source: 'chat',
      metadata: {
        bookingRequests: [{ requestedAt: new Date().toISOString(), status: 'requested' }],
      },
    });
  }
  const order = (body: any, kind = 'store') =>
    request('POST', '/api/analytics/order-events', body, { 'x-api-key': tenants[kind].writeKey });
  expect((await order({ orderId: 'SYNTH-1', amount: 59.95, currency: 'AUD' })).status).toBe(202);
  expect((await order({ orderId: 'SYNTH-1', amount: 59.95, currency: 'AUD' })).body.duplicate).toBe(true);
  expect((await order({ orderId: 'SYNTH-2', amount: 99.95, currency: 'AUD' })).status).toBe(202);
  expect((await order({ orderId: 'SYNTH-2', status: 'refunded' })).status).toBe(202);
  // Clinic/SaaS order ingest is refused outright (422), nothing recorded.
  expect((await order({ orderId: 'SYNTH-C', amount: 10, currency: 'AUD' }, 'clinic')).status).toBe(422);
  expect((await order({ orderId: 'SYNTH-S', amount: 10, currency: 'AUD' }, 'saas')).status).toBe(422);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('synthetic signed-in owner dashboard proof (dash1232)', () => {
  it('store owner sees exact how-many / from-to / time / cart / bought', async () => {
    const res = await request('GET', '/api/analytics/visitor-funnel?days=30&compare=1',
      undefined, bearer('store'));
    expect(res.status).toBe(200);
    const v = res.body;
    expect(v.totalSessions).toBe(3);
    const stage = (t: string) => v.stages.find((s: any) => s.type === t);
    expect(stage('page_view')).toMatchObject({ events: 8, sessions: 3 });
    expect(stage('product_view').sessions).toBe(2);
    expect(stage('add_to_cart').sessions).toBe(1);
    expect(stage('cart_view').sessions).toBe(1);
    expect(stage('checkout_view').sessions).toBe(1);
    expect(v.sequentialFunnel.map((s: any) => [s.type, s.sessions])).toEqual([
      ['page_view', 3], ['product_view', 2], ['add_to_cart', 1], ['checkout_view', 1],
    ]);
    // Page from/to: landed home, left from checkout/hammock/pricing.
    expect(v.entryPages).toEqual([{ path: '/', pageType: 'home', sessions: 3 }]);
    expect(Object.fromEntries(v.exitPages.map((p: any) => [p.path, p.sessions]))).toEqual({
      '/checkout': 1, '/pricing': 1, '/products/hammock': 1,
    });
    expect(Object.fromEntries(v.topJourneys.map((j: any) => [j.journey, j.sessions]))).toEqual({
      '/ → /products/vest → /cart → /checkout': 1,
      '/ → /products/hammock': 1,
      '/ → /pricing': 1,
    });
    // Time stayed: 45s + 90s + 20s + 20s + 5s + 200s across 6 exits.
    const dwell = Object.fromEntries(v.dwellBuckets.map((d: any) => [d.bucket, d.exits]));
    expect(dwell).toEqual({ '<10s': 1, '10-30s': 2, '30-60s': 1, '60-180s': 1, '180s+': 1 });
    expect(Object.fromEntries(v.sources.map((s: any) => [s.source, s.sessions])))
      .toEqual({ google: 2, direct: 1 });
    // Bought: 1 paid order (duplicate + refund excluded), no booking stage.
    const recorded = (t: string) => v.engagementFunnel.stages.find((s: any) => s.type === t);
    expect(recorded('purchase').count).toBe(1);
    expect(recorded('booking')).toBeUndefined();
    expect(recorded('lead').count).toBe(1);
    expect(v.orderFeed).toMatchObject({
      businessKind: 'store', orders: 1,
      revenueByCurrency: [{ currency: 'AUD', amount: 59.95, orders: 1 }],
    });
    // Frontend owner surface shaping over the same payload.
    expect(classifyBusinessType('ecommerce')).toBe('store');
    const rows = ownerVisitorFunnelRows(v);
    expect(rows).toContainEqual({ label: 'Added to cart', value: 1 });
    expect(rows).toContainEqual({ label: 'Bought (orders reported)', value: 1 });
    expect(rows.some((r: any) => /booking/i.test(r.label))).toBe(false);
    expect(orderFeedRevenueLabel(v.orderFeed, 'store', recorded('purchase').count))
      .toBe('Reported order revenue in the last 30 days: AUD 59.95 (1 order).');
    const { exit, journeys } = visitorExitJourneyRows(v, true);
    expect(exit).toHaveLength(3);
    expect(journeys.map((j: any) => j.label)).toContain(
      'Home page → /products/vest → /cart → /checkout');
    expect(recordedOutcomeRows(v, 'store')).toContainEqual(
      { label: 'Bought (orders reported)', value: 1 });
  });

  it('clinic/SaaS owners see booking/demo only — zero store-signal leak', async () => {
    for (const [kind, label] of [['clinic', 'Asked to book'], ['saas', 'Asked for a demo']] as const) {
      const res = await request('GET', '/api/analytics/visitor-funnel?days=30&compare=1',
        undefined, bearer(kind));
      expect(res.status).toBe(200);
      const v = res.body;
      expect(v.totalSessions).toBe(3);
      const commerce = ['product_view', 'cart_view', 'add_to_cart', 'checkout_view'];
      expect(v.stages.map((s: any) => s.type)).not.toEqual(expect.arrayContaining(commerce));
      expect(v.sequentialFunnel).toEqual([]);
      expect(v.orderFeed).toBeNull();
      const recorded = (t: string) => v.engagementFunnel.stages.find((s: any) => s.type === t);
      expect(recorded('purchase')).toBeUndefined();
      expect(recorded('booking').count).toBe(1);
      // No commerce path named anywhere on the owner surface.
      const surface = JSON.stringify({
        topPaths: v.topPaths, entryPages: v.entryPages, exitPages: v.exitPages,
        topJourneys: v.topJourneys, comparison: v.comparison,
      });
      for (const p of ['/products/vest', '/products/hammock', '/cart', '/checkout']) {
        expect(surface).not.toContain(p);
      }
      // Time stayed excludes commerce-page exits: only / (45s) and
      // /pricing (200s) remain of the 6 exits.
      const dwell = Object.fromEntries(v.dwellBuckets.map((d: any) => [d.bucket, d.exits]));
      expect(dwell).toEqual({ '<10s': 0, '10-30s': 0, '30-60s': 1, '60-180s': 0, '180s+': 1 });
      // Frontend rows: booking/demo yes, bought/cart never.
      const rows = ownerVisitorFunnelRows(v);
      expect(rows.some((r: any) => /bought|cart|product|checkout/i.test(r.label))).toBe(false);
      expect(recordedOutcomeRows(v, kind === 'clinic' ? 'booking' : 'saas'))
        .toContainEqual({ label, value: 1 });
      expect(orderFeedRevenueLabel(v.orderFeed, kind === 'clinic' ? 'booking' : 'saas', 0)).toBeNull();
      const trend = visitorTrendSummary(v.comparison, kind === 'clinic' ? 'booking' : 'saas', 0, false);
      expect(trend.rows.some((r: any) => /cart|product|checkout/i.test(r.label))).toBe(false);
    }
  });

  it('owner surface is auth- and tenant-bound; fresh ingest is not cache-hidden', async () => {
    const anon = await request('GET', '/api/analytics/visitor-funnel?days=30');
    expect(anon.status).toBe(401);
    // Store token reads store data only (tenant from credential, and
    // the clinic payload above carried no store order either).
    const before = await request('GET', '/api/analytics/visitor-funnel?days=30',
      undefined, bearer('store'));
    expect(before.body.totalSessions).toBe(3);
    const ingest = await request('POST', '/api/widget/behavior', {
      consent: 'not_denied', sessionKey: 'sess_synth_late_4',
      events: [{ type: 'page_view', path: '/', source: 'google', seq: 1 }],
    }, bearer('store'));
    expect(ingest.status).toBe(202);
    const after = await request('GET', '/api/analytics/visitor-funnel?days=30',
      undefined, bearer('store'));
    expect(after.body.totalSessions).toBe(4);
    // Clinic total unchanged by the store ingest.
    const clinic = await request('GET', '/api/analytics/visitor-funnel?days=30',
      undefined, bearer('clinic'));
    expect(clinic.body.totalSessions).toBe(3);
    // Previous-window comparison: seed one 40-day-old store session
    // directly (recordVisitorEvents with an old clock), then compare.
    const old = validateVisitorBatch({
      consent: 'not_denied', sessionKey: 'sess_synth_old_5',
      events: [{ type: 'page_view', path: '/', seq: 1 }],
    }, tenants.store.id);
    expect(old.ok).toBe(true);
    if (old.ok) {
      recordVisitorEvents(db, tenants.store.id, old.batch,
        new Date(Date.now() - 40 * 86_400_000));
    }
    const cmp = await request('GET', '/api/analytics/visitor-funnel?days=30&compare=1',
      undefined, bearer('store'));
    expect(cmp.body.comparison.previous.totalSessions).toBe(1);
    expect(cmp.body.comparison.current.totalSessions).toBe(4);
    expect(cmp.body.comparison.totalSessionsDelta).toBe(3);
  });
});
