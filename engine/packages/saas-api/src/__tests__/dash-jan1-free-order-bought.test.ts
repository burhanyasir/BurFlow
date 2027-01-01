import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateOrderEvent, recordOrderEvent, summarizeOrderFeed,
} from '../services/order-feed';
import { mapShopifyOrderPayload } from '../services/shopify-order-bridge';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash-jan1 (Team 2/17 bought-tracking trace): a genuinely free
 * paid order (100% discount code, gift order, free-sample checkout)
 * carries amount 0 with a currency. validateOrderEvent rejected
 * every amount <= 0, so the store's order-feed POST answered 400,
 * the sender retried a payload that could never land, and the
 * bought order never reached the owner dashboard — a real bought
 * signal lost at ingest, on both the plain feed and the Shopify
 * bridge (paid, total_price "0.00"). Zero is a stated value, not a
 * missing one: paid/completed at exactly 0 must record and count
 * as bought with zero revenue. A partially_refunded net of 0 is
 * different — nothing of the sale remains, so it must still be
 * refused (the sender reports refunded, as the Shopify bridge
 * already maps net <= 0), never counted as bought at 0.
 */

describe('free paid order bought signal (dash-jan1)', () => {
  it('validates a paid order at exactly 0 with a currency, rejects the shapes that must stay out', () => {
    const free = validateOrderEvent(
      { orderId: 'FREE-1', amount: 0, currency: 'aud', itemCount: 1 }, 'tenant-a',
    );
    expect(free.ok).toBe(true);
    if (free.ok) {
      expect(free.event).toMatchObject({ status: 'paid', amount: 0, currency: 'AUD' });
    }
    // String zero from a forwarder is the same stated value.
    expect(validateOrderEvent(
      { orderId: 'FREE-2', amount: '0.00', currency: 'AUD' }, 'tenant-a',
    ).ok).toBe(true);
    // Completed free order likewise.
    expect(validateOrderEvent(
      { orderId: 'FREE-3', status: 'completed', amount: 0, currency: 'AUD' }, 'tenant-a',
    ).ok).toBe(true);
    // Still refused: negative, missing currency on a counted order,
    // and a partially_refunded net of 0 (nothing remains — that is
    // a refund, not a bought order at zero).
    expect(validateOrderEvent(
      { orderId: 'X', amount: -1, currency: 'AUD' }, 'tenant-a',
    ).ok).toBe(false);
    expect(validateOrderEvent(
      { orderId: 'X', amount: 0 }, 'tenant-a',
    ).ok).toBe(false);
    expect(validateOrderEvent(
      { orderId: 'X', status: 'partially_refunded', amount: 0, currency: 'AUD' }, 'tenant-a',
    ).ok).toBe(false);
  });

  it('Shopify bridge paid order at total 0.00 maps to a recordable event', () => {
    const mapped = mapShopifyOrderPayload({
      id: 7001, financial_status: 'paid', total_price: '0.00',
      current_total_price: '0.00', currency: 'AUD',
      processed_at: '2026-12-31T10:00:00Z',
      line_items: [{ quantity: 1 }],
    }, 'orders/paid');
    expect(mapped.ok).toBe(true);
    if (!mapped.ok || mapped.ignored) throw new Error('expected a mapped paid event');
    const validated = validateOrderEvent(
      mapped.body, 'tenant-a', Date.parse('2026-12-31T11:00:00Z'),
    );
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.event).toMatchObject({ status: 'paid', amount: 0, currency: 'AUD' });
    }
  });

  it('records, dedupes and counts a free order beside a paid one; revenue orders stay in parity', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({
        email: 'free@orderfeed.test', password: 'password123', name: 'Free',
      });
      const tenant = new TenantRepository(unitDb).create({ name: 'Free Co', ownerId: owner.id }).id;
      const send = (body: Record<string, unknown>) => {
        const v = validateOrderEvent(body, tenant, Date.parse('2026-12-31T11:00:00Z'));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenant, v.event);
      };
      expect(send({
        orderId: 'FREE-1', amount: 0, currency: 'AUD', occurredAt: '2026-12-31T10:00:00Z',
      })).toMatchObject({ recorded: true, duplicate: false });
      // Exact retry of the free order is a duplicate, not a second bought.
      expect(send({
        orderId: 'FREE-1', amount: 0, currency: 'AUD', occurredAt: '2026-12-31T10:00:00Z',
      })).toMatchObject({ recorded: false, duplicate: true });
      expect(send({
        orderId: 'PAID-1', amount: 59.95, currency: 'AUD', occurredAt: '2026-12-31T10:05:00Z',
      })).toMatchObject({ recorded: true, duplicate: false });
      const summary = summarizeOrderFeed(unitDb as any, tenant, '2026-12-01T00:00:00Z');
      expect(summary.orders).toBe(2);
      // Revenue names both AUD orders (the free one adds 0), so the
      // dashboard revenue label never reads "(1 order)" under Bought 2.
      expect(summary.revenueByCurrency).toEqual([
        { currency: 'AUD', amount: 59.95, orders: 2 },
      ]);
    } finally {
      unitDb.close();
    }
  });

  it('owner funnel: store bought includes the free order; clinic gets no purchase stage or order feed', () => {
    const unitDb = createDatabase(':memory:');
    try {
      const owner = new UserRepository(unitDb).create({
        email: 'funnel@orderfeed.test', password: 'password123', name: 'Funnel',
      });
      const store = new TenantRepository(unitDb).create({ name: 'Store Co', ownerId: owner.id }).id;
      const clinic = new TenantRepository(unitDb).create({ name: 'Clinic Co', ownerId: owner.id }).id;
      const setKind = (tenantId: string, businessType: string) => {
        unitDb.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'completed', ?, ?, ?)`,
        ).run(tenantId, businessType, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      };
      setKind(store, 'ecommerce');
      setKind(clinic, 'clinic');
      const now = new Date('2026-12-31T12:00:00Z');
      const send = (tenantId: string, body: Record<string, unknown>) => {
        const v = validateOrderEvent(body, tenantId, Date.parse('2026-12-31T11:00:00Z'));
        expect(v.ok).toBe(true);
        if (!v.ok) throw new Error(v.error);
        return recordOrderEvent(unitDb as any, tenantId, v.event);
      };
      send(store, {
        orderId: 'FREE-1', amount: 0, currency: 'AUD', occurredAt: '2026-12-31T10:00:00Z',
      });
      // A stray order row recorded for the clinic (e.g. before its
      // type was saved) must never surface as bought there.
      send(clinic, {
        orderId: 'STRAY-1', amount: 80, currency: 'AUD', occurredAt: '2026-12-31T10:00:00Z',
      });

      const storeSummary = getVisitorFunnelSummary(unitDb as any, store, 30, now);
      const purchase = storeSummary.engagementFunnel.stages.find((s) => s.type === 'purchase');
      expect(purchase?.count).toBe(1);
      expect(storeSummary.orderFeed?.orders).toBe(1);
      // A store never gets a booking stage.
      expect(storeSummary.engagementFunnel.stages.some((s) => s.type === 'booking')).toBe(false);

      const clinicSummary = getVisitorFunnelSummary(unitDb as any, clinic, 30, now);
      expect(clinicSummary.engagementFunnel.stages.some((s) => s.type === 'purchase')).toBe(false);
      expect(clinicSummary.orderFeed).toBeNull();
      expect(clinicSummary.sequentialFunnel).toEqual([]);
      expect(clinicSummary.engagementFunnel.stages.some((s) => s.type === 'booking')).toBe(true);
    } finally {
      unitDb.close();
    }
  });
});
