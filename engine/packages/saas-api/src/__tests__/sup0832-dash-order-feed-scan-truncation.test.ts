import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { summarizeOrderFeed } from '../services/order-feed';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * sup0832 Team 2 — order-feed 20,000-event scan truncation honesty.
 *
 * summarizeOrderFeed runs two bounded scans (in-window and
 * pre-window, newest 20,000 order_purchase events each) but only
 * shipped a boolean derived from `rows.length >= 20_000`. Exactly
 * 20,000 events — nothing cut — therefore flagged truncated on
 * either scan, and past the cap the owner note could not say how
 * much was scanned out of how much (dash0753 fixed the same class
 * for the 5,000-lead recorded scan; this is its order-feed twin,
 * bought-tracking adjacent).
 *
 * Fix class: each scan carries scanned/total (total over the exact
 * scan predicate), truncated is total > scanned (pre-window only
 * when an in-window order has no pre-window row found, as before),
 * the visitor summary ships the numbers on orderFeed, and the
 * shared frontend note names them.
 */
const SINCE = '2026-12-01T00:00:00.000Z';
const IN = '2026-12-10T00:00:00.000Z';
const PRE = '2026-11-10T00:00:00.000Z';

function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Sup 0832' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedOrders(db: any, tenantId: string, count: number, at: string, prefix: string) {
  const insert = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      insert.run(
        `${prefix}-${i}`, tenantId, 'order_purchase',
        JSON.stringify({ orderHash: `${prefix}-hash-${i}`, status: 'paid', amount: 10, currency: 'AUD', source: 'api' }),
        at,
      );
    }
  });
  tx();
}

describe('order-feed scan truncation honesty (sup0832)', () => {
  it('exactly 20,000 in-window events: nothing was cut, so no truncation flag', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'sup0832-exact-in@test.example');
      seedOrders(db, tenantId, 20_000, IN, 'exact-in');
      const summary: any = summarizeOrderFeed(db as any, tenantId, SINCE);
      expect(summary.truncated).toBe(false);
      expect(summary.scannedEvents).toBe(20_000);
      expect(summary.totalEvents).toBe(20_000);
      expect(summary.preWindowScannedEvents).toBe(0);
      expect(summary.preWindowTotalEvents).toBe(0);
      expect(summary.orders).toBe(20_000);
    } finally {
      db.close();
    }
  });

  it('past the in-window cap: truncated with scanned/total', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'sup0832-over-in@test.example');
      seedOrders(db, tenantId, 20_001, IN, 'over-in');
      const summary: any = summarizeOrderFeed(db as any, tenantId, SINCE);
      expect(summary.truncated).toBe(true);
      expect(summary.scannedEvents).toBe(20_000);
      expect(summary.totalEvents).toBe(20_001);
      expect(summary.orders).toBe(20_000);
    } finally {
      db.close();
    }
  });

  it('exactly 20,000 pre-window events: a new in-window order is not flagged truncated', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'sup0832-exact-pre@test.example');
      seedOrders(db, tenantId, 20_000, PRE, 'exact-pre');
      seedOrders(db, tenantId, 1, IN, 'exact-pre-new');
      const summary: any = summarizeOrderFeed(db as any, tenantId, SINCE);
      expect(summary.truncated).toBe(false);
      expect(summary.scannedEvents).toBe(1);
      expect(summary.totalEvents).toBe(1);
      expect(summary.preWindowScannedEvents).toBe(20_000);
      expect(summary.preWindowTotalEvents).toBe(20_000);
      expect(summary.orders).toBe(1);
    } finally {
      db.close();
    }
  });

  it('past the pre-window cap: truncated with pre-window scanned/total, in-window stays exact', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'sup0832-over-pre@test.example');
      seedOrders(db, tenantId, 20_001, PRE, 'over-pre');
      seedOrders(db, tenantId, 1, IN, 'over-pre-new');
      const summary: any = summarizeOrderFeed(db as any, tenantId, SINCE);
      expect(summary.truncated).toBe(true);
      expect(summary.scannedEvents).toBe(1);
      expect(summary.totalEvents).toBe(1);
      expect(summary.preWindowScannedEvents).toBe(20_000);
      expect(summary.preWindowTotalEvents).toBe(20_001);
      expect(summary.orders).toBe(1);
    } finally {
      db.close();
    }
  });

  it('scan totals follow the exact predicate and the visitor summary ships them on orderFeed', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup0832-predicate@test.example');
      const otherId = mkTenant(db, 'sup0832-other@test.example');
      const inAt = new Date(now.getTime() - 86_400_000).toISOString();
      const preAt = new Date(now.getTime() - 60 * 86_400_000).toISOString();
      seedOrders(db, tenantId, 3, inAt, 'pred-in');
      seedOrders(db, tenantId, 2, preAt, 'pred-pre');
      // Another tenant's orders and a non-order event are in neither scan.
      seedOrders(db, otherId, 5, inAt, 'pred-other');
      db.prepare(
        'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
      ).run('pred-page', tenantId, 'page_view', '{}', inAt);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.orderFeed).toMatchObject({
        businessKind: 'store',
        orders: 3,
        truncated: false,
        scannedEvents: 3,
        totalEvents: 3,
        preWindowScannedEvents: 2,
        preWindowTotalEvents: 2,
      });
    } finally {
      db.close();
    }
  });

  it('shared owner note: order-feed scanned/total named, pre-window named separately, legacy invents nothing, silent when complete', () => {
    const note = (visitorCore as any).visitorTruncationNote;
    expect(typeof note).toBe('function');

    const inWindow = note({
      orderFeed: { truncated: true, scannedEvents: 20_000, totalEvents: 25_001, preWindowScannedEvents: 0, preWindowTotalEvents: 0 },
    });
    expect(inWindow).toContain('20,000');
    expect(inWindow).toContain('25,001');
    expect(inWindow.toLowerCase()).toContain('order');

    const preWindow = note({
      orderFeed: { truncated: true, scannedEvents: 1, totalEvents: 1, preWindowScannedEvents: 20_000, preWindowTotalEvents: 31_000 },
    });
    expect(preWindow).toContain('20,000');
    expect(preWindow).toContain('31,000');
    expect(preWindow.toLowerCase()).toContain('before this period');

    // Legacy payload without numbers: still honest, invents nothing.
    const legacy = note({ orderFeed: { truncated: true } });
    expect(legacy).toBeTruthy();
    expect(legacy).not.toMatch(/\d/);

    expect(note({
      orderFeed: { truncated: false, scannedEvents: 20_000, totalEvents: 20_000, preWindowScannedEvents: 20_000, preWindowTotalEvents: 20_000 },
    })).toBeNull();
  });
});
