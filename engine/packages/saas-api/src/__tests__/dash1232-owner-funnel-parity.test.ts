import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import { ownerVisitorFunnelRows } from '../../../../../frontend/src/lib/business-kind-core';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import { ownerBoughtNote } from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * Team 2 dashboard bought/visitor gate (2026-12-22 12:32 PKT).
 * Residual parity gaps reproduced here, tenant VisitorInsights vs the
 * platform OwnerPowers view over the same summary payload:
 *  1. Tenant shows "Looked at their cart" (cart_view stage) and uses
 *     sequential in-order counts for product/add/checkout; the owner
 *     funnel dropped the cart row and used raw any-session stages, so
 *     the two surfaces could disagree on the same business.
 *  2. Tenant Bought row travels with its disclosure (orders reported
 *     count, feed-empty honesty, external-checkout limit); the owner
 *     Bought row stood alone, so an empty feed read as "no sales".
 *  3. Per-type defence in depth: a known store never gains a booking
 *     row and a known booking/SaaS summary (orderFeed null) never
 *     gains commerce/bought rows, even if stray stages are present.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

const storeSummary = {
  totalSessions: 100,
  stages: [
    { type: 'page_view', sessions: 100 },
    { type: 'product_view', sessions: 55 },
    { type: 'add_to_cart', sessions: 20 },
    { type: 'cart_view', sessions: 14 },
    { type: 'checkout_view', sessions: 9 },
    { type: 'widget_open', sessions: 25 },
    { type: 'message_sent', sessions: 10 },
  ],
  sequentialFunnel: [
    { type: 'page_view', sessions: 100 },
    { type: 'product_view', sessions: 40 },
    { type: 'add_to_cart', sessions: 12 },
    { type: 'checkout_view', sessions: 5 },
  ],
  engagementFunnel: { stages: [
    { type: 'lead', count: 7 },
    { type: 'booking', count: 3 },
    { type: 'purchase', count: 4 },
  ] },
  orderFeed: { businessKind: 'store' as const, orders: 3 },
};

describe('platform owner funnel parity with tenant VisitorInsights', () => {
  it('shows the cart row and sequential counts, never a booking row for a store', () => {
    const rows = ownerVisitorFunnelRows(storeSummary);
    expect(rows).toEqual([
      { label: 'Visited', value: 100 },
      { label: 'Looked at a product', value: 40 },
      { label: 'Added to cart', value: 12 },
      { label: 'Looked at their cart', value: 14 },
      { label: 'Reached checkout', value: 5 },
      { label: 'Opened chat', value: 25 },
      { label: 'Sent a message', value: 10 },
      { label: 'Left their details', value: 7 },
      { label: 'Bought (orders reported)', value: 4 },
    ]);
  });

  it('known store keeps commerce rows visible at zero, like the tenant view', () => {
    const rows = ownerVisitorFunnelRows({
      totalSessions: 10,
      stages: [{ type: 'page_view', sessions: 10 }],
      engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] },
      orderFeed: { businessKind: 'store' as const, orders: 0 },
    });
    expect(rows.map((r: any) => r.label)).toEqual([
      'Visited', 'Looked at a product', 'Added to cart',
      'Looked at their cart', 'Reached checkout', 'Bought (sale recorded)',
    ]);
  });

  it('booking/SaaS summary never gains commerce or bought rows from stray stages', () => {
    const rows = ownerVisitorFunnelRows({
      totalSessions: 50,
      stages: [
        { type: 'page_view', sessions: 50 },
        { type: 'product_view', sessions: 8 },
        { type: 'add_to_cart', sessions: 4 },
        { type: 'cart_view', sessions: 3 },
        { type: 'checkout_view', sessions: 2 },
        { type: 'widget_open', sessions: 9 },
      ],
      engagementFunnel: { stages: [
        { type: 'lead', count: 6 },
        { type: 'booking', count: 3 },
        { type: 'purchase', count: 2 },
      ] },
      orderFeed: null,
    });
    expect(rows.map((r: any) => r.label)).toEqual([
      'Visited', 'Opened chat', 'Left their details', 'Booking/demo requests',
    ]);
  });

  it('unknown kind keeps the recorded-data rescue for cart and bought', () => {
    const rows = ownerVisitorFunnelRows({
      totalSessions: 20,
      stages: [
        { type: 'page_view', sessions: 20 },
        { type: 'cart_view', sessions: 6 },
      ],
      engagementFunnel: { stages: [{ type: 'purchase', count: 2 }] },
      orderFeed: { businessKind: 'unknown' as const, orders: 0 },
    });
    expect(rows).toContainEqual({ label: 'Looked at their cart', value: 6 });
    expect(rows.at(-1)).toEqual({ label: 'Bought (sale recorded)', value: 2 });
  });
});

describe('platform owner bought disclosure', () => {
  it('store with reported orders names the count and the checkout limit', () => {
    const note = ownerBoughtNote(storeSummary);
    expect(note).toContain('3 orders reported in the last 30 days');
    expect(note).toContain('plus sales recorded on leads');
    expect(note).toContain('checkout happens on another site');
  });

  it('store with an empty feed says real orders may be higher', () => {
    const note = ownerBoughtNote({
      engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] },
      orderFeed: { businessKind: 'store', orders: 0 },
    });
    expect(note).toContain('no orders were reported in the last 30 days');
    expect(note).toContain('real orders may be higher');
  });

  it('no bought row, no note: booking/SaaS and unknown-at-zero stay clean', () => {
    expect(ownerBoughtNote({ orderFeed: null })).toBeNull();
    expect(ownerBoughtNote({
      engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] },
      orderFeed: { businessKind: 'unknown', orders: 0 },
    })).toBeNull();
    expect(ownerBoughtNote(null)).toBeNull();
  });

  it('OwnerPowers page renders the bought note under the funnel', () => {
    const page = read('pages/admin/owner/OwnerPowers.tsx');
    expect(page).toContain('ownerBoughtNote');
  });
});
