// Run: node --test tests/order-feed-connect.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldShowOrderFeedConnect,
  orderFeedEndpoint,
  orderFeedCurlExample,
  ORDER_FEED_EXAMPLE,
} from '../src/lib/order-feed-connect-core.ts';

test('connect help is store-only: booking/saas never, unknown only with recorded sale', () => {
  assert.equal(shouldShowOrderFeedConnect('store', 0), true);
  assert.equal(shouldShowOrderFeedConnect('booking', 5), false);
  assert.equal(shouldShowOrderFeedConnect('saas', 5), false);
  assert.equal(shouldShowOrderFeedConnect('unknown', 0), false);
  assert.equal(shouldShowOrderFeedConnect('unknown', 1), true);
});

test('endpoint is absolute for server-to-server callers', () => {
  assert.equal(
    orderFeedEndpoint('/api', 'https://bur-flow.vercel.app'),
    'https://bur-flow.vercel.app/api/analytics/order-events',
  );
  assert.equal(
    orderFeedEndpoint('https://api.example.com/api/', 'https://ignored.example'),
    'https://api.example.com/api/analytics/order-events',
  );
});

test('example matches the backend paid-order contract, no customer PII', () => {
  assert.ok(ORDER_FEED_EXAMPLE.orderId.length >= 1);
  assert.equal(ORDER_FEED_EXAMPLE.status, 'paid');
  assert.ok(ORDER_FEED_EXAMPLE.amount > 0);
  assert.match(ORDER_FEED_EXAMPLE.currency, /^[A-Z]{3}$/);
  const keys = Object.keys(ORDER_FEED_EXAMPLE);
  for (const pii of ['name', 'email', 'phone', 'address', 'customer']) {
    assert.ok(!keys.includes(pii), `example must not carry ${pii}`);
  }
  const curl = orderFeedCurlExample('https://x.example/api/analytics/order-events');
  assert.match(curl, /x-api-key: YOUR_WRITE_API_KEY/);
  assert.ok(!/widget/i.test(curl), 'never instruct the public widget token');
});

import { orderFeedConnectMode } from '../src/lib/order-feed-connect-core.ts';

test('connect panel mode: non-admin store member gets ask-admin, never the admin-only Settings path', () => {
  // Settings route + API-key creation are admin-only (AdminRoute /
  // adminOnly), so a non-admin must not be sent to a dead-end button.
  assert.equal(orderFeedConnectMode('store', 0, true), 'connect');
  assert.equal(orderFeedConnectMode('store', 0, false), 'ask-admin');
  assert.equal(orderFeedConnectMode('unknown', 1, false), 'ask-admin');
  assert.equal(orderFeedConnectMode('unknown', 0, true), 'hidden');
  assert.equal(orderFeedConnectMode('booking', 5, true), 'hidden');
  assert.equal(orderFeedConnectMode('saas', 5, false), 'hidden');
});
