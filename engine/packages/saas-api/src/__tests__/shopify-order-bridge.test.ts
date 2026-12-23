import { describe, it, expect } from 'vitest';
import { mapShopifyOrderPayload } from '../services/shopify-order-bridge';
import { validateOrderEvent } from '../services/order-feed';

/** Shopify bridge (dash1432): raw Shopify order JSON -> order feed.
 *  No checkout/payment, no native webhook receiver; owner automation
 *  forwards with the write key. PII must never survive mapping. */

const paidOrder = {
  id: 5123456789012,
  financial_status: 'paid',
  total_price: '119.90',
  currency: 'AUD',
  created_at: '2026-12-21T09:00:00+11:00',
  processed_at: '2026-12-21T09:00:05+11:00',
  line_items: [{ quantity: 2, title: 'Cooling Vest' }, { quantity: 1, title: 'Bandana' }],
  email: 'jane@example.com',
  customer: { first_name: 'Jane', email: 'jane@example.com' },
  shipping_address: { address1: '1 Secret St', phone: '0400000000' },
};

describe('shopify order bridge mapping', () => {
  it('maps a paid order and the result passes validateOrderEvent without PII', () => {
    const m = mapShopifyOrderPayload(paidOrder, 'orders/paid');
    expect(m.ok && !m.ignored).toBe(true);
    if (m.ok && !m.ignored) {
      expect(m.body).toMatchObject({
        orderId: 'shopify:5123456789012', status: 'paid',
        amount: 119.9, currency: 'AUD', itemCount: 3, source: 'shopify',
      });
      expect(JSON.stringify(m.body)).not.toContain('jane');
      expect(JSON.stringify(m.body)).not.toContain('Secret');
      const v = validateOrderEvent(m.body, 'tenant-a', Date.parse('2026-12-21T12:00:00Z'));
      expect(v.ok).toBe(true);
    }
  });

  it('pending/partially-paid are ignored, never guessed', () => {
    for (const fs of ['pending', 'authorized', 'partially_paid']) {
      const m = mapShopifyOrderPayload({ ...paidOrder, financial_status: fs }, 'orders/updated');
      expect(m.ok && m.ignored).toBe(true);
    }
    const refundNotice = mapShopifyOrderPayload(
      { id: 1, order_id: 5123456789012, transactions: [{ amount: '10.00', currency: 'AUD' }] },
      'refunds/create',
    );
    expect(refundNotice.ok && refundNotice.ignored).toBe(true);
  });

  it('fully refunded / cancelled map to superseding statuses with same order id', () => {
    const refunded = mapShopifyOrderPayload({ ...paidOrder, financial_status: 'refunded' }, 'orders/updated');
    expect(refunded.ok && !refunded.ignored && refunded.body)
      .toMatchObject({ orderId: 'shopify:5123456789012', status: 'refunded' });
    const cancelled = mapShopifyOrderPayload(
      { ...paidOrder, cancelled_at: '2026-12-21T10:00:00+11:00' }, 'orders/cancelled');
    expect(cancelled.ok && !cancelled.ignored && cancelled.body)
      .toMatchObject({ orderId: 'shopify:5123456789012', status: 'cancelled' });
  });

  it('malformed payloads fail with a field, not a guess', () => {
    expect(mapShopifyOrderPayload(null).ok).toBe(false);
    expect(mapShopifyOrderPayload({ financial_status: 'paid' }).ok).toBe(false);
    const noTotal = mapShopifyOrderPayload({ id: 7, financial_status: 'paid', currency: 'AUD' });
    expect(noTotal.ok).toBe(false);
    if (!noTotal.ok) expect(noTotal.field).toBe('total_price');
  });
});

describe('shopify bridge superseding timestamps (dash1832)', () => {
  it('refunded uses updated_at and cancelled uses cancelled_at, not the paid processed_at', () => {
    const refunded = mapShopifyOrderPayload({
      ...paidOrder, financial_status: 'refunded',
      updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/updated');
    expect(refunded.ok && !refunded.ignored && refunded.body)
      .toMatchObject({ status: 'refunded', occurredAt: '2026-12-21T15:00:00+11:00' });
    const cancelled = mapShopifyOrderPayload({
      ...paidOrder, cancelled_at: '2026-12-21T10:00:00+11:00',
      updated_at: '2026-12-21T10:05:00+11:00',
    }, 'orders/cancelled');
    expect(cancelled.ok && !cancelled.ignored && cancelled.body)
      .toMatchObject({ status: 'cancelled', occurredAt: '2026-12-21T10:00:00+11:00' });
    // Paid keeps the payment time even when the order was edited later.
    const paid = mapShopifyOrderPayload({
      ...paidOrder, updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/paid');
    expect(paid.ok && !paid.ignored && paid.body)
      .toMatchObject({ status: 'paid', occurredAt: '2026-12-21T09:00:05+11:00' });
  });
});

describe('shopify bridge partial refunds (dash2032)', () => {
  it('partially_refunded maps to the NET remaining amount at updated_at, not the pre-refund total', () => {
    const m = mapShopifyOrderPayload({
      ...paidOrder, financial_status: 'partially_refunded',
      current_total_price: '59.95', updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/updated');
    expect(m.ok && !m.ignored && m.body).toMatchObject({
      orderId: 'shopify:5123456789012', status: 'partially_refunded',
      amount: 59.95, currency: 'AUD', occurredAt: '2026-12-21T15:00:00+11:00',
    });
    if (m.ok && !m.ignored) {
      expect(validateOrderEvent(m.body, 'tenant-a', Date.parse('2026-12-21T12:00:00Z')).ok).toBe(true);
    }
  });

  it('partially_refunded without current_total_price is ignored (remaining amount unprovable), zero remaining is refunded', () => {
    const noNet = mapShopifyOrderPayload(
      { ...paidOrder, financial_status: 'partially_refunded' }, 'orders/updated');
    expect(noNet.ok && noNet.ignored).toBe(true);
    const zero = mapShopifyOrderPayload({
      ...paidOrder, financial_status: 'partially_refunded',
      current_total_price: '0.00', updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/updated');
    expect(zero.ok && !zero.ignored && zero.body)
      .toMatchObject({ status: 'refunded', occurredAt: '2026-12-21T15:00:00+11:00' });
  });

  it('paid amount is the current (post-edit) total when Shopify sends one', () => {
    const m = mapShopifyOrderPayload(
      { ...paidOrder, current_total_price: '99.90' }, 'orders/paid');
    expect(m.ok && !m.ignored && m.body).toMatchObject({ status: 'paid', amount: 99.9 });
  });
});

describe('shopify bridge test orders (dash0232)', () => {
  it('a Shopify test order (test:true) never counts as bought, paid or partially refunded', () => {
    const paid = mapShopifyOrderPayload({ ...paidOrder, test: true }, 'orders/paid');
    expect(paid.ok && paid.ignored).toBe(true);
    const partial = mapShopifyOrderPayload({
      ...paidOrder, test: true, financial_status: 'partially_refunded',
      current_total_price: '59.95', updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/updated');
    expect(partial.ok && partial.ignored).toBe(true);
    // Some forwarders stringify booleans; "true" is still a test order.
    const stringy = mapShopifyOrderPayload({ ...paidOrder, test: 'true' }, 'orders/paid');
    expect(stringy.ok && stringy.ignored).toBe(true);
  });

  it('refund/cancel of a test order still supersedes, so a test order recorded before this guard can be removed', () => {
    const refunded = mapShopifyOrderPayload({
      ...paidOrder, test: true, financial_status: 'refunded',
      updated_at: '2026-12-21T15:00:00+11:00',
    }, 'orders/updated');
    expect(refunded.ok && !refunded.ignored && refunded.body)
      .toMatchObject({ status: 'refunded' });
    const cancelled = mapShopifyOrderPayload({
      ...paidOrder, test: true, cancelled_at: '2026-12-21T10:00:00+11:00',
    }, 'orders/cancelled');
    expect(cancelled.ok && !cancelled.ignored && cancelled.body)
      .toMatchObject({ status: 'cancelled' });
  });

  it('test:false is a real order and still counts', () => {
    const m = mapShopifyOrderPayload({ ...paidOrder, test: false }, 'orders/paid');
    expect(m.ok && !m.ignored && m.body).toMatchObject({ status: 'paid', amount: 119.9 });
  });
});
