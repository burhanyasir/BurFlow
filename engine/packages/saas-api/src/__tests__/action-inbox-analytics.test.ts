import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  AnalyticsService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAnalyticsRoutes } from '../routes/analytics';
import { createActionInboxRoutes } from '../routes/action-inbox';
import { getActionInbox } from '../services/action-inbox';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
import { buildRevenueAttribution } from '../services/revenue-attribution';

const JWT_SECRET = 'action-inbox-analytics-test-secret';
let db: any;
let app: express.Express;
let tokenA: string;
let tokenB: string;
let tenantA: string;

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

function insertLead(id: string, tenantId: string, overrides: Record<string, any> = {}) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
       lead_score, buying_intent, source, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'chat', ?, ?, ?)`,
  ).run(
    id, tenantId, `sess-${id}`, overrides.email || `${id}@example.com`,
    overrides.name || null, overrides.qualification_status || 'unqualified',
    overrides.lead_score ?? 0, overrides.buying_intent || 'low',
    JSON.stringify(overrides.metadata || {}), overrides.created_at || now, now,
  );
}

function insertVisitorEvent(tenantId: string, type: string, session: string, seq: number, at: Date) {
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    `evt-${tenantId}-${session}-${seq}-${type}`, tenantId, `visitor_${type}`,
    JSON.stringify({ path: '/', pageType: 'home', seq, sessionHash: session }),
    at.toISOString(),
  );
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/admin/action-inbox', auth, tenantGuard, createActionInboxRoutes(db));
  app.use('/api/analytics', auth, tenantGuard, createAnalyticsRoutes(new AnalyticsService(db), db));

  const a = await request('POST', '/api/auth/signup', {
    email: 'inbox-a@test.example', password: 'password123', name: 'Owner A', companyName: 'Store A',
  });
  tokenA = a.body.token;
  tenantA = a.body.user?.tenantId || a.body.tenant?.id
    || db.prepare("SELECT id FROM tenants WHERE name = 'Store A'").get()?.id;
  const b = await request('POST', '/api/auth/signup', {
    email: 'inbox-b@test.example', password: 'password123', name: 'Owner B', companyName: 'Store B',
  });
  tokenB = b.body.token;
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('unified action inbox', () => {
  it('aggregates handoffs, bookings, unanswered and hot leads for the tenant only', async () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO handoff_requests (id, tenant_id, session_id, visitor_email, conversation_summary, status, created_at)
       VALUES ('h1', ?, 's1', 'visitor@example.com', 'Wants a person', 'pending', ?)`,
    ).run(tenantA, now);
    db.prepare(
      `INSERT INTO handoff_requests (id, tenant_id, session_id, status, created_at)
       VALUES ('h2', ?, 's2', 'resolved', ?)`,
    ).run(tenantA, now);
    db.prepare(
      `INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, escalation_status, created_at)
       VALUES ('u1', ?, 'c1', 'Do you ship to Perth?', 0.2, 'none', ?)`,
    ).run(tenantA, now);
    db.prepare(
      `INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, escalation_status, resolved_at, created_at)
       VALUES ('u2', ?, 'c1', 'Already answered', 0.2, 'resolved', ?, ?)`,
    ).run(tenantA, now, now);

    insertLead('lead-booking', tenantA, {
      name: 'Ayesha',
      metadata: { bookingRequests: [{ id: 'bk1', status: 'requested', service: 'Demo', date: '2026-12-20', time: '10:00' }] },
    });
    insertLead('lead-hot', tenantA, { name: 'Bilal', buying_intent: 'high', lead_score: 80 });
    insertLead('lead-cold', tenantA, { name: 'Cold', lead_score: 5 });
    insertLead('lead-done', tenantA, {
      name: 'Done', buying_intent: 'high',
      metadata: { followUp: { status: 'completed' } },
    });
    insertLead('lead-snoozed', tenantA, {
      name: 'Snoozed', buying_intent: 'high',
      metadata: { followUp: { status: 'snoozed', snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() } },
    });
    insertLead('lead-disqualified', tenantA, {
      name: 'Nope', buying_intent: 'high', qualification_status: 'disqualified',
    });

    const res = await request('GET', '/api/admin/action-inbox', undefined, tokenA);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ handoff: 1, booking: 1, unanswered: 1, followup: 1, order: 0 });
    expect(res.body.total).toBe(4);
    const kinds = res.body.items.map((i: any) => i.kind);
    expect(kinds.slice(0, 2).sort()).toEqual(['booking', 'handoff']); // high priority first
    expect(res.body.items.find((i: any) => i.kind === 'booking'))
      .toMatchObject({ href: '/dashboard/followups', detail: 'Demo · 2026-12-20 · 10:00' });
    expect(res.body.items.find((i: any) => i.kind === 'handoff').href).toBe('/agent');
    expect(res.body.items.find((i: any) => i.kind === 'unanswered').href).toBe('/dashboard/unanswered');
    expect(JSON.stringify(res.body)).not.toContain('Cold');
    expect(JSON.stringify(res.body)).not.toContain('Snoozed');

    // Other tenant sees an empty inbox; unauthenticated is rejected.
    const other = await request('GET', '/api/admin/action-inbox', undefined, tokenB);
    expect(other.status).toBe(200);
    expect(other.body.total).toBe(0);
    expect(other.body.items).toEqual([]);
    const noAuth = await request('GET', '/api/admin/action-inbox');
    expect(noAuth.status).toBe(401);
  });

  it('clamps the item limit while keeping true counts', () => {
    const inbox = getActionInbox(db, tenantA, { limit: 2 });
    expect(inbox.items).toHaveLength(2);
    expect(inbox.total).toBe(4);
    expect(getActionInbox(db, tenantA, { limit: 9999 }).items.length).toBeLessThanOrEqual(50);
  });
});

describe('analytics ranges: sequential funnel + previous-period compare', () => {
  it('counts commerce milestones after a visit, even when a step was skipped (dash0032)', () => {
    const now = new Date();
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);
    // Session 1: full in-order journey.
    insertVisitorEvent(tenantA, 'page_view', 'seq-full', 1, at(50));
    insertVisitorEvent(tenantA, 'product_view', 'seq-full', 2, at(49));
    insertVisitorEvent(tenantA, 'add_to_cart', 'seq-full', 3, at(48));
    insertVisitorEvent(tenantA, 'checkout_view', 'seq-full', 4, at(47));
    // Session 2: quick-add skips product_view — its add/checkout
    // milestones after the visit still count (dash0032).
    insertVisitorEvent(tenantA, 'page_view', 'seq-skip', 1, at(46));
    insertVisitorEvent(tenantA, 'add_to_cart', 'seq-skip', 2, at(45));
    insertVisitorEvent(tenantA, 'checkout_view', 'seq-skip', 3, at(44));
    // Session 3: product before page view — only page_view counts.
    insertVisitorEvent(tenantA, 'product_view', 'seq-early', 1, at(43));
    insertVisitorEvent(tenantA, 'page_view', 'seq-early', 2, at(42));

    const summary = getVisitorFunnelSummary(db, tenantA, 7, now);
    expect(summary.sequentialFunnel).toEqual([
      { type: 'page_view', sessions: 3, conversionFromPreviousPct: null, conversionFromFirstPct: 100 },
      { type: 'product_view', sessions: 1, conversionFromPreviousPct: 33.3, conversionFromFirstPct: 33.3 },
      // Add has more sessions than product view (quick-add skip):
      // no >100% conversion-from-previous is presented.
      { type: 'add_to_cart', sessions: 2, conversionFromPreviousPct: null, conversionFromFirstPct: 66.7 },
      { type: 'checkout_view', sessions: 2, conversionFromPreviousPct: 100, conversionFromFirstPct: 66.7 },
    ]);
    // Raw stage counts stay independent of order.
    expect(summary.stages.find((s) => s.type === 'add_to_cart')?.sessions).toBe(2);
    expect(summary.comparison).toBeUndefined();
  });

  it('compares against the previous equal-length window', async () => {
    const now = new Date();
    // Previous 7-day window: one page-view session, 10 days ago.
    insertVisitorEvent(tenantA, 'page_view', 'prev-only', 1, new Date(now.getTime() - 10 * 86_400_000));

    const res = await request('GET', '/api/analytics/visitor-funnel?days=7&compare=1', undefined, tokenA);
    expect(res.status).toBe(200);
    expect(res.body.comparison.days).toBe(7);
    expect(res.body.comparison.previous.totalSessions).toBe(1);
    expect(res.body.comparison.current.totalSessions).toBe(3);
    expect(res.body.comparison.totalSessionsDelta).toBe(2);
    expect(res.body.comparison.totalSessionsDeltaPct).toBe(200);
    const pageView = res.body.comparison.stageDeltas.find((d: any) => d.type === 'page_view');
    expect(pageView).toMatchObject({ sessionsDelta: 2, sessionsDeltaPct: 200 });
    // Previous window had no checkout sessions: pct is null, never invented.
    const checkout = res.body.comparison.stageDeltas.find((d: any) => d.type === 'checkout_view');
    expect(checkout.sessionsDeltaPct).toBeNull();
    expect(res.body.sequentialFunnel).toHaveLength(4);
  });
});

describe('per-type booking signal server gate: action inbox + revenue attribution (dash0432)', () => {
  it('known store gets no booking inbox item/count and its hot follow-up is not suppressed; clinic/SaaS/unknown keep booking', () => {
    const gateDb = createDatabase(':memory:');
    try {
      const users = new UserRepository(gateDb);
      const tenants = new TenantRepository(gateDb);
      const mk = (email: string, name: string, businessType?: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        const now = new Date().toISOString();
        if (businessType) {
          gateDb.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        // Same stray pending booking on every tenant, on a hot lead:
        // a store must not see the appointment signal (same server
        // gate as the engagement funnel booking stage), and the
        // booking must not swallow the lead's hot follow-up either.
        gateDb.prepare(
          `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
             lead_score, buying_intent, source, metadata, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Hot Booker', 'sales_qualified', 80, 'high', 'chat', ?, ?, ?)`,
        ).run(
          `lead-${tenantId}`, tenantId, `sess-${tenantId}`, `hot-${tenantId}@example.com`,
          JSON.stringify({
            bookingRequests: [{ id: 'bk-stray', status: 'requested', service: 'Demo', date: '2026-12-24', time: '10:00' }],
          }),
          now, now,
        );
        return getActionInbox(gateDb, tenantId);
      };

      const store = mk('inbox-gate-store@test.example', 'Inbox Gate Store', 'ecommerce');
      expect(store.counts.booking).toBe(0);
      expect(store.items.some((i) => i.kind === 'booking')).toBe(false);
      expect(store.counts.followup).toBe(1);
      expect(store.total).toBe(1);

      for (const [email, name, type] of [
        ['inbox-gate-clinic@test.example', 'Inbox Gate Clinic', 'clinic'],
        ['inbox-gate-saas@test.example', 'Inbox Gate SaaS', 'saas'],
        ['inbox-gate-unknown@test.example', 'Inbox Gate Unknown', undefined],
      ] as const) {
        const inbox = mk(email, name, type);
        expect(inbox.counts.booking).toBe(1);
        expect(inbox.items.some((i) => i.kind === 'booking')).toBe(true);
      }
    } finally {
      try { gateDb.close(); } catch { /* already closed */ }
    }
  });

  it('revenue attribution booking counts are gated out for a known store, kept otherwise', () => {
    const bookings = [
      { status: 'requested' }, { status: 'confirmed' }, { status: 'declined' },
    ] as any[];
    const gated = buildRevenueAttribution([], bookings, { includeBookings: false });
    expect(gated.funnel.bookings).toEqual({ requested: 0, confirmed: 0, declined: 0 });
    expect(gated.funnel.bookingConfirmPct).toBeNull();
    const kept = buildRevenueAttribution([], bookings);
    expect(kept.funnel.bookings).toEqual({ requested: 1, confirmed: 1, declined: 1 });
  });
});
