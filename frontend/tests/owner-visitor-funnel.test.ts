// Run: node --test tests/owner-visitor-funnel.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerVisitorFunnelRows } from '../src/lib/business-kind-core.ts';

const stages = [
  { type: 'page_view', sessions: 100 },
  { type: 'product_view', sessions: 40 },
  { type: 'add_to_cart', sessions: 12 },
  { type: 'checkout_view', sessions: 5 },
  { type: 'widget_open', sessions: 20 },
  { type: 'message_sent', sessions: 9 },
];

test('store: bought row from order feed, no booking row at zero', () => {
  const rows = ownerVisitorFunnelRows({
    totalSessions: 100, stages,
    engagementFunnel: { stages: [
      { type: 'lead', count: 7 }, { type: 'booking', count: 0 }, { type: 'purchase', count: 4 },
    ] },
    orderFeed: { businessKind: 'store', orders: 3 },
  });
  assert.deepEqual(rows.map((r) => r.label), [
    'Visited', 'Looked at a product', 'Added to cart', 'Looked at their cart',
    'Reached checkout',
    'Opened chat', 'Sent a message', 'Left their details', 'Bought (orders reported)',
  ]);
  assert.equal(rows.at(-1)?.value, 4);
});

test('store with empty feed: bought still visible at zero', () => {
  const rows = ownerVisitorFunnelRows({
    totalSessions: 10, stages: [{ type: 'page_view', sessions: 10 }],
    engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] },
    orderFeed: { businessKind: 'store', orders: 0 },
  });
  assert.deepEqual(rows.at(-1), { label: 'Bought (sale recorded)', value: 0 });
});

test('booking/saas summary (no purchase stage, orderFeed null): no bought leak', () => {
  const rows = ownerVisitorFunnelRows({
    totalSessions: 50,
    stages: [{ type: 'page_view', sessions: 50 }, { type: 'widget_open', sessions: 8 }],
    engagementFunnel: { stages: [{ type: 'lead', count: 6 }, { type: 'booking', count: 3 }] },
    orderFeed: null,
  });
  assert.ok(!rows.some((r) => r.label.startsWith('Bought')));
  assert.deepEqual(rows.at(-1), { label: 'Booking/demo requests', value: 3 });
});

test('unknown kind: bought only when a sale was recorded', () => {
  const base = {
    totalSessions: 5, stages: [{ type: 'page_view', sessions: 5 }],
    orderFeed: { businessKind: 'unknown' as const, orders: 0 },
  };
  const zero = ownerVisitorFunnelRows({ ...base,
    engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] } });
  assert.ok(!zero.some((r) => r.label.startsWith('Bought')));
  const some = ownerVisitorFunnelRows({ ...base,
    engagementFunnel: { stages: [{ type: 'purchase', count: 2 }] } });
  assert.deepEqual(some.at(-1), { label: 'Bought (sale recorded)', value: 2 });
});
