import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createDatabase } from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';
import {
  validateOrderEvent, recordOrderEvent, summarizeOrderFeed,
  kindMayRecordOrders, resolveTenantBusinessKind,
} from '../services/order-feed';
import { mapShopifyOrderPayload } from '../services/shopify-order-bridge';
import { advanceBooking, bookingKindForBusinessType } from '../services/booking';

/**
 * Claude-plan section E (2026-12-30) signal x action -> dashboard-row
 * grid, LOCAL synthetic only (throwaway in-memory tenants, no real
 * purchase/checkout/login). One identical visitor journey + one order
 * + one stood booking lead is seeded per business type; the owner
 * funnel summary (the exact payload VisitorInsights renders) must show
 * each type only its own signals:
 *  - store: commerce stages + add_to_cart + bought, NO booking stage
 *  - clinic/restaurant/education/real-estate: booking stage, NO
 *    commerce stages, NO purchase stage, orderFeed null
 *  - saas: booking (demo) stage, no commerce/purchase
 *  - unknown: both rescues (recorded-data tenant that skipped onboarding)
 * Plus 22: order session-link (forwarder-supplied sessionKey hashed
 * like the visitor session, never stored raw; linkedSessions counted),
 * idempotent repost / session-link correction, Shopify note_attributes
 * passthrough. Plus 26: booking/demo completion per kind, store blocked.
 */

let db: any;
const NOW = new Date('2026-12-30T10:00:00.000Z');
const SINCE = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();

const TYPES: Record<string, string> = {
  store: 'ecommerce',
  clinic: 'clinic',
  restaurant: 'restaurant',
  saas: 'saas',
  education: 'education',
  realestate: 'real-estate',
  unknown: 'generic',
};

function seedTenant(id: string, businessType: string) {
  const now = NOW.toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(id, businessType, now, now);
  // Identical journey for every type, incl. commerce events a stray
  // /shop page could record on a clinic tenant.
  const batch = validateVisitorBatch({
    consent: 'not_denied',
    sessionKey: `sess_grid_${id}_1`,
    events: [
      { type: 'page_view', path: '/', source: 'google', seq: 1 },
      { type: 'page_exit', path: '/', dwellMs: 45_000, seq: 2 },
      { type: 'page_view', path: '/products/vest', seq: 3 },
      { type: 'product_view', path: '/products/vest', seq: 4 },
      { type: 'add_to_cart', path: '/products/vest', seq: 5 },
      { type: 'checkout_view', path: '/checkout', seq: 6 },
      { type: 'widget_open', path: '/', seq: 7 },
      { type: 'message_sent', path: '/', seq: 8 },
    ],
  }, id, NOW.getTime());
  expect(batch.ok).toBe(true);
  if (batch.ok) recordVisitorEvents(db, id, batch.batch);
  // One stood booking lead for every type.
  db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `lead-${id}`, id, `sess-${id}`, 'visitor@example.com',
    JSON.stringify({ bookingRequests: [{ status: 'requested', requestedAt: now }] }),
    now, now,
  );
}

function funnel(id: string) {
  return getVisitorFunnelSummary(db, id, 30, NOW);
}
function stageTypes(id: string) {
  return funnel(id).engagementFunnel.stages.map((s: any) => s.type);
}

beforeAll(() => {
  db = createDatabase(':memory:');
  db.pragma('foreign_keys = OFF'); // throwaway tenants, no user rows needed
  for (const [id, type] of Object.entries(TYPES)) seedTenant(`grid-${id}`, type);
});
afterAll(() => db.close());

describe('23/25 signal x type -> dashboard row grid', () => {
  it('store sees commerce + bought, no booking stage', () => {
    const f = funnel('grid-store');
    const raw = f.stages.map((s: any) => s.type);
    expect(raw).toContain('add_to_cart');
    expect(f.sequentialFunnel.map((s: any) => s.type)).toContain('add_to_cart');
    expect(stageTypes('grid-store')).toContain('purchase');
    expect(stageTypes('grid-store')).not.toContain('booking');
    expect(f.orderFeed).not.toBeNull();
    expect(f.totalSessions).toBe(1);
    expect(f.entryPages.length).toBeGreaterThan(0);
    expect(f.dwellBuckets.some((d: any) => d.sessions > 0)).toBe(true);
    expect(f.sources.some((s: any) => s.source === 'google')).toBe(true);
  });

  it.each(['clinic', 'restaurant', 'saas', 'education', 'realestate'])(
    '%s sees booking stage, no commerce/purchase leak',
    (id) => {
      const f = funnel(`grid-${id}`);
      const raw = f.stages.map((s: any) => s.type);
      expect(raw).not.toContain('add_to_cart');
      expect(raw).not.toContain('product_view');
      expect(raw).not.toContain('checkout_view');
      expect(f.sequentialFunnel).toEqual([]);
      expect(stageTypes(`grid-${id}`)).toContain('booking');
      expect(stageTypes(`grid-${id}`)).not.toContain('purchase');
      expect(f.orderFeed).toBeNull();
      const booking = f.engagementFunnel.stages.find((s: any) => s.type === 'booking');
      expect(booking?.count).toBe(1);
      // Own signals still visible: how many / from where / time stayed.
      expect(f.totalSessions).toBe(1);
      expect(f.sources.some((s: any) => s.source === 'google')).toBe(true);
      expect(f.dwellBuckets.some((d: any) => d.sessions > 0)).toBe(true);
      expect(kindMayRecordOrders(resolveTenantBusinessKind(db, `grid-${id}`))).toBe(false);
    },
  );

  it('unknown keeps both recorded-data rescues', () => {
    expect(stageTypes('grid-unknown')).toContain('booking');
    expect(stageTypes('grid-unknown')).toContain('purchase');
    expect(funnel('grid-unknown').orderFeed).not.toBeNull();
  });
});

describe('22 bought proof: session link + idempotency (synthetic)', () => {
  it('sessionKey is hashed like the visitor session, never stored raw, and counted', () => {
    const v = validateOrderEvent({
      orderId: 'SYNTH-1', amount: 59.95, currency: 'AUD',
      sessionKey: 'sess_grid_grid-store_1',
    }, 'grid-store', NOW.getTime());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect((v.event as any).sessionHash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(v.event)).not.toContain('sess_grid');
    expect(recordOrderEvent(db, 'grid-store', v.event)).toEqual({ recorded: true, duplicate: false });
    // Exact repost (webhook retry): duplicate, no double count.
    expect(recordOrderEvent(db, 'grid-store', v.event)).toEqual({ recorded: false, duplicate: true });
    const summary = summarizeOrderFeed(db, 'grid-store', SINCE);
    expect(summary.orders).toBe(1);
    expect((summary as any).linkedSessions).toBe(1);
    expect((summary as any).linkedOrders).toBe(1);
    const rows = db.prepare("SELECT properties FROM analytics_events WHERE event='order_purchase'").all();
    expect(JSON.stringify(rows)).not.toContain('sess_grid');
    expect(JSON.stringify(rows)).not.toContain('SYNTH-1');
    // Dashboard payload carries the link count for the bought row.
    expect((funnel('grid-store').orderFeed as any).linkedSessions).toBe(1);
  });

  it('a repost that only adds the session link appends (correction, not duplicate)', () => {
    const bare = validateOrderEvent(
      { orderId: 'SYNTH-2', amount: 10, currency: 'AUD' }, 'grid-store', NOW.getTime());
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(recordOrderEvent(db, 'grid-store', bare.event).recorded).toBe(true);
    const linked = validateOrderEvent({
      orderId: 'SYNTH-2', amount: 10, currency: 'AUD', sessionKey: 'sess_grid_grid-store_1',
    }, 'grid-store', NOW.getTime());
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;
    expect(recordOrderEvent(db, 'grid-store', linked.event)).toEqual({ recorded: true, duplicate: false });
    // Same session again: duplicate. Bare retry never erases the link.
    expect(recordOrderEvent(db, 'grid-store', linked.event).duplicate).toBe(true);
    expect(recordOrderEvent(db, 'grid-store', bare.event).duplicate).toBe(true);
    const summary = summarizeOrderFeed(db, 'grid-store', SINCE);
    expect(summary.orders).toBe(2);
    expect((summary as any).linkedOrders).toBe(2);
    expect((summary as any).linkedSessions).toBe(1);
  });

  it('invalid sessionKey is refused, absent is a plain unlinked order', () => {
    const bad = validateOrderEvent(
      { orderId: 'SYNTH-3', amount: 10, currency: 'AUD', sessionKey: 'x' },
      'grid-store', NOW.getTime());
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.field).toBe('sessionKey');
    const pii = validateOrderEvent(
      { orderId: 'SYNTH-3', amount: 10, currency: 'AUD', sessionKey: 'jane@example.com' },
      'grid-store', NOW.getTime());
    expect(pii.ok).toBe(false);
  });

  it('Shopify note_attributes burflow_session passes through the bridge', () => {
    const mapped = mapShopifyOrderPayload({
      id: 4242, financial_status: 'paid', total_price: '59.95', currency: 'AUD',
      processed_at: NOW.toISOString(),
      note_attributes: [{ name: 'burflow_session', value: 'sess_grid_grid-store_1' }],
      customer: { email: 'buyer@example.com' },
    }, 'orders/paid');
    expect(mapped.ok).toBe(true);
    if (mapped.ok && !mapped.ignored) {
      expect(mapped.body.sessionKey).toBe('sess_grid_grid-store_1');
      expect(JSON.stringify(mapped.body)).not.toContain('buyer@example.com');
    }
  });
});

describe('26 booking/demo/order completion per type', () => {
  const run = (messages: string[], businessType: string) => {
    let draft: any = null;
    let last: any = null;
    for (const m of messages) {
      last = advanceBooking(draft, m, { now: NOW, businessType });
      expect(last, m).toBeTruthy();
      draft = last.cancelled || last.escaped ? null : last.draft;
    }
    return last;
  };

  it('kind map per type; store takes orders, not bookings', () => {
    expect(bookingKindForBusinessType('clinic')).toBe('appointment');
    expect(bookingKindForBusinessType('restaurant')).toBe('table');
    expect(bookingKindForBusinessType('saas')).toBe('demo');
    expect(bookingKindForBusinessType('education')).toBe('counselling');
    expect(bookingKindForBusinessType('real estate')).toBe('viewing');
    expect(bookingKindForBusinessType('ecommerce')).toBe('none');
  });

  it('clinic appointment completes behind chat', () => {
    const done = run(
      ['Book an appointment tomorrow at 11am', 'Ali Raza', 'ali@example.com', 'Dental checkup'],
      'clinic');
    expect(done.complete).toBe(true);
    expect(done.draft.kind).toBe('appointment');
  });

  it('restaurant table completes', () => {
    const done = run(
      ['Make a reservation', 'Bilal Ahmed', 'bilal@example.com', 'tomorrow', '8pm', '4'],
      'restaurant');
    expect(done.complete).toBe(true);
    expect(done.draft).toMatchObject({ kind: 'table', partySize: 4 });
  });

  it('saas demo completes as demo, never appointment', () => {
    const done = run(
      ['Book a demo tomorrow at 11am', 'Sara Khan', 'sara@example.com', 'Sales agent demo'],
      'saas');
    expect(done.complete).toBe(true);
    expect(done.draft.kind).toBe('demo');
  });

  it('education counselling and real-estate viewing complete', () => {
    const edu = run(
      ['Book a demo class for maths tomorrow at 4pm', 'Fatima Noor', 'fatima@example.com', 'Intermediate done, starting January'],
      'education');
    expect(edu.complete).toBe(true);
    expect(edu.draft.kind).toBe('counselling');
    const re = run(
      ['Schedule a viewing for the 3-bed house tomorrow at 11am', 'Ali Raza', 'ali@example.com', 'Buying, budget 450000, 3 bed 2 bath'],
      'real estate');
    expect(re.complete).toBe(true);
    expect(re.draft.kind).toBe('viewing');
  });

  it('store booking ask is blocked, order path is its completion', () => {
    const turn = advanceBooking(null, 'Book an appointment tomorrow', { now: NOW, businessType: 'ecommerce' });
    // Either no booking flow opens, or it opens only as a blocked steer.
    expect(turn === null || turn.complete === false).toBe(true);
    if (turn) expect(turn.draft.kind).toBeUndefined();
  });
});

describe('24 dead buttons (static audit guard)', () => {
  it('blog share buttons have working handlers', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../../../../frontend/src/pages/blog/BlogArticlePage.tsx'), 'utf8');
    const share = src.slice(src.indexOf('Share this article'));
    const buttons = share.match(/<button[^>]*>/g) || [];
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    for (const b of buttons.slice(0, 3)) expect(b).toContain('onClick');
  });
});
