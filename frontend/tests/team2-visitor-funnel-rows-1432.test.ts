// Run: node --test tests/team2-visitor-funnel-rows-1432.test.ts   (from frontend/)
// The VisitorInsights funnel rows (visit -> cart -> bought for a
// store, booking/demo for a service) lived untested inside the
// component; only the API payload + sibling cores were proven
// (supervisor 2026-12-25 12:32). These pin the exact row shaping
// per business kind, including a stray commerce/purchase payload
// reaching a booking/SaaS owner (defence in depth behind the
// server-side gate).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visitorFunnelRows, visitorStoreEventTotal } from '../src/lib/visitor-insights-core.ts';

const stages = [
  { type: 'page_view', sessions: 100 },
  { type: 'product_view', sessions: 40 },
  { type: 'add_to_cart', sessions: 12 },
  { type: 'cart_view', sessions: 9 },
  { type: 'checkout_view', sessions: 5 },
  { type: 'widget_open', sessions: 20 },
  { type: 'message_sent', sessions: 9 },
];
const engagement = (lead: number, booking: number, purchase: number) => ({
  stages: [
    { type: 'lead', count: lead },
    { type: 'booking', count: booking },
    { type: 'purchase', count: purchase },
  ],
});

test('store: sequential counts win, cart from stage totals, bought named as orders, no booking row', () => {
  const v = {
    totalSessions: 100,
    stages,
    sequentialFunnel: [
      { type: 'product_view', sessions: 38 },
      { type: 'add_to_cart', sessions: 11 },
      { type: 'checkout_view', sessions: 4 },
    ],
    engagementFunnel: engagement(7, 3, 4),
    orderFeed: { orders: 3 },
  };
  assert.equal(visitorStoreEventTotal(v), 40 + 12 + 9 + 5);
  assert.deepEqual(visitorFunnelRows(v, 'store'), [
    { label: 'Visited your website', value: 100 },
    { label: 'Looked at a product', value: 38 },
    { label: 'Added to cart', value: 11 },
    { label: 'Looked at their cart', value: 9 },
    { label: 'Reached checkout', value: 4 },
    { label: 'Opened the chat', value: 20 },
    { label: 'Sent a message', value: 9 },
    { label: 'Left their details / signed up', value: 7, note: 'recorded' },
    { label: 'Bought (orders reported)', value: 4, note: 'recorded' },
  ]);
});

test('store with no feed orders: bought row stays, named as recorded sale', () => {
  const rows = visitorFunnelRows({
    totalSessions: 10,
    stages: [{ type: 'page_view', sessions: 10 }],
    engagementFunnel: engagement(0, 0, 0),
    orderFeed: { orders: 0 },
  }, 'store');
  assert.deepEqual(rows.at(-1), { label: 'Bought (sale recorded)', value: 0, note: 'recorded' });
  assert.ok(rows.some((r) => r.label === 'Added to cart' && r.value === 0));
});

test('booking: stray commerce + purchase payload never leaks, booking row shows', () => {
  const rows = visitorFunnelRows({
    totalSessions: 100, stages,
    engagementFunnel: engagement(6, 3, 4),
    orderFeed: { orders: 4 },
  }, 'booking');
  assert.deepEqual(rows.map((r) => r.label), [
    'Visited your website', 'Opened the chat', 'Sent a message',
    'Shared their details', 'Asked to book',
  ]);
  assert.equal(rows.at(-1)?.value, 3);
});

test('saas: demo wording, no cart/bought leak from a stray payload', () => {
  const rows = visitorFunnelRows({
    totalSessions: 100, stages,
    engagementFunnel: engagement(6, 2, 4),
    orderFeed: { orders: 4 },
  }, 'saas');
  assert.deepEqual(rows.map((r) => r.label), [
    'Visited your website', 'Opened the chat', 'Sent a message',
    'Shared their details', 'Asked for a demo',
  ]);
});

test('unknown: recorded store events + sale + booking all rescue, nothing hidden', () => {
  const rows = visitorFunnelRows({
    totalSessions: 100, stages,
    engagementFunnel: engagement(5, 1, 2),
    orderFeed: { orders: 0 },
  }, 'unknown');
  assert.deepEqual(rows.map((r) => r.label), [
    'Visited your website', 'Looked at a product', 'Added to cart',
    'Looked at their cart', 'Reached checkout', 'Opened the chat',
    'Sent a message', 'Left their details / signed up', 'Asked to book',
    'Bought (sale recorded)',
  ]);
});

test('unknown with nothing recorded: neutral rows only, no invented store/booking signal', () => {
  const rows = visitorFunnelRows({
    totalSessions: 8,
    stages: [
      { type: 'page_view', sessions: 8 },
      { type: 'widget_open', sessions: 2 },
      { type: 'message_sent', sessions: 1 },
    ],
    engagementFunnel: engagement(1, 0, 0),
    orderFeed: null,
  }, 'unknown');
  assert.deepEqual(rows.map((r) => r.label), [
    'Visited your website', 'Opened the chat', 'Sent a message', 'Shared their details',
  ]);
});

test('visited falls back to totalSessions when page_view stage is absent', () => {
  const rows = visitorFunnelRows({ totalSessions: 42, stages: [] }, 'booking');
  assert.deepEqual(rows[0], { label: 'Visited your website', value: 42 });
});
