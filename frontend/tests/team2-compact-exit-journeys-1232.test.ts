// Run: node --test tests/team2-compact-exit-journeys-1232.test.ts   (from frontend/)
//
// Team 2 2026-12-24 12:32 PKT — bought/visitor pipeline next gap.
// Visitor behaviour is the owner's main product (how many, page
// from/to, time stayed, add-to-cart, bought), but the compact Home
// panel hid "Last page before leaving" (exit pages) and "Common
// journeys" (page from→to) behind the full analytics page, and the
// order-feed revenue the API already returns (revenueByCurrency)
// was never rendered anywhere. Both reproduce below before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  visitorExitJourneyRows,
  orderFeedRevenueLabel,
} from '../src/lib/visitor-insights-core.ts';

const summary = {
  exitPages: [
    { path: '/cart', sessions: 9 },
    { path: '/', sessions: 7 },
    { path: '/products/vest', sessions: 5 },
    { path: '/checkout', sessions: 3 },
    { path: '/about', sessions: 2 },
    { path: '/faq', sessions: 1 },
  ],
  topJourneys: [
    { journey: '/ → /products/vest → /cart', sessions: 6 },
    { journey: '/ → /products/vest', sessions: 4 },
    { journey: '/products/vest → /cart', sessions: 3 },
    { journey: '/ → /about', sessions: 2 },
    { journey: '/about → /', sessions: 1 },
  ],
};

test('compact Home still shows exit pages + journeys (page from/to), top 3', () => {
  const { exit, journeys } = visitorExitJourneyRows(summary, true);
  assert.deepEqual(exit, [
    { label: '/cart', value: 9 },
    { label: 'Home page', value: 7 },
    { label: '/products/vest', value: 5 },
  ]);
  assert.deepEqual(journeys, [
    { label: 'Home page → /products/vest → /cart', value: 6 },
    { label: 'Home page → /products/vest', value: 4 },
    { label: '/products/vest → /cart', value: 3 },
  ]);
});

test('full analytics keeps the wider lists (5 exit, 4 journeys)', () => {
  const { exit, journeys } = visitorExitJourneyRows(summary, false);
  assert.equal(exit.length, 5);
  assert.equal(journeys.length, 4);
});

test('missing/empty summary data yields empty rows, never invented pages', () => {
  assert.deepEqual(visitorExitJourneyRows({}, true), { exit: [], journeys: [] });
  assert.deepEqual(
    visitorExitJourneyRows({ exitPages: [], topJourneys: [] }, false),
    { exit: [], journeys: [] },
  );
});

test('reported order revenue renders per currency for a store', () => {
  const label = orderFeedRevenueLabel(
    {
      orders: 3,
      revenueByCurrency: [
        { currency: 'AUD', amount: 119.9, orders: 2 },
        { currency: 'USD', amount: 49, orders: 1 },
      ],
    },
    'store',
    3,
  );
  assert.equal(
    label,
    'Reported order revenue in the last 30 days: AUD 119.90 (2 orders) · USD 49.00 (1 order).',
  );
});

test('revenue never leaks to booking/saas, nor unknown without a recorded sale', () => {
  const feed = {
    orders: 2,
    revenueByCurrency: [{ currency: 'AUD', amount: 119.9, orders: 2 }],
  };
  assert.equal(orderFeedRevenueLabel(feed, 'booking', 2), null);
  assert.equal(orderFeedRevenueLabel(feed, 'saas', 2), null);
  assert.equal(orderFeedRevenueLabel(feed, 'unknown', 0), null);
  assert.match(orderFeedRevenueLabel(feed, 'unknown', 2) ?? '', /AUD 119\.90/);
});

test('no revenue recorded (empty/zero/null feed) renders nothing, not a fake 0.00', () => {
  assert.equal(orderFeedRevenueLabel(null, 'store', 0), null);
  assert.equal(orderFeedRevenueLabel(undefined, 'store', 0), null);
  assert.equal(
    orderFeedRevenueLabel({ orders: 0, revenueByCurrency: [] }, 'store', 0),
    null,
  );
  assert.equal(
    orderFeedRevenueLabel(
      { orders: 1, revenueByCurrency: [{ currency: 'AUD', amount: 0, orders: 1 }] },
      'store',
      1,
    ),
    null,
  );
});

test('VisitorInsights wires both: no !compact gate on exit/journeys, revenue label rendered', () => {
  const src = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(
    !src.includes('{!compact && ('),
    'exit pages / journeys must not be hidden on compact Home',
  );
  assert.ok(src.includes('visitorExitJourneyRows'), 'panel uses the shared rows helper');
  assert.ok(src.includes('orderFeedRevenueLabel'), 'panel renders reported revenue');
  assert.ok(
    (src.match(/\{revenueLabel && \(/g) || []).length >= 2,
    'revenue also shows when orders were reported but no visits recorded yet',
  );
  assert.ok(src.includes('Last page before leaving'));
  assert.ok(src.includes('Common journeys'));
});
