// Run: node --test tests/team2-empty-state-activity-1832.test.ts   (from frontend/)
//
// Team 2 2026-12-24 18:32 PKT — dashboard bought/visitor audit, next gap.
// Home (DashboardPage) called itself "empty" from chats + business
// docs only, and Results (AnalyticsDashboard) from chats + visits
// only. A store whose order feed already reported bought/revenue
// (or a site with recorded visits / leads / bookings / help prompts
// but no chats yet) was shown "No results yet" / "Your results will
// appear here" and the VisitorInsights panel — the only place bought,
// revenue and the order-feed connect panel live — never rendered.
// Reproduces below before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  visitorHasRecordedActivity,
  analyticsNothingYet,
} from '../src/lib/visitor-insights-core.ts';

const zeroVisitor = {
  totalSessions: 0,
  dailySessions: [{ date: '2026-12-24', sessions: 0, pageViews: 0 }],
  stages: [{ type: 'page_view', sessions: 0 }],
  engagementFunnel: {
    stages: [
      { type: 'lead', count: 0 },
      { type: 'purchase', count: 0 },
    ],
  },
  orderFeed: { orders: 0, revenueByCurrency: [] },
  proactive: { shown: 0, clicked: 0, dismissed: 0 },
  comparison: { previous: { totalSessions: 0 } },
};
const zeroRevenue = {
  funnel: {
    leads: 0,
    recordedDeals: 0,
    bookings: { requested: 0, confirmed: 0, declined: 0 },
  },
  currencies: [],
  bySource: [],
};

test('truly nothing recorded is still empty (no invented activity)', () => {
  assert.equal(visitorHasRecordedActivity(zeroVisitor), false);
  assert.equal(visitorHasRecordedActivity(null), false);
  assert.equal(visitorHasRecordedActivity(undefined), false);
  assert.equal(analyticsNothingYet({
    totalChats: 0, visitorLoading: false, visitorError: false,
    visitor: zeroVisitor, revenue: zeroRevenue, revenueError: false,
  }), true);
});

test('bought/revenue with zero visits and zero chats is NOT nothing', () => {
  const bought = {
    ...zeroVisitor,
    engagementFunnel: { stages: [{ type: 'purchase', count: 3 }] },
    orderFeed: {
      orders: 3,
      revenueByCurrency: [{ currency: 'AUD', amount: 179.85, orders: 3 }],
    },
  };
  assert.equal(visitorHasRecordedActivity(bought), true);
  assert.equal(analyticsNothingYet({
    totalChats: 0, visitorLoading: false, visitorError: false,
    visitor: bought, revenue: zeroRevenue, revenueError: false,
  }), false);
});

test('recorded visits/leads/bookings/prompts/previous-window each count', () => {
  const variants = [
    { ...zeroVisitor, totalSessions: 12 },
    { ...zeroVisitor, stages: [{ type: 'add_to_cart', sessions: 2 }] },
    { ...zeroVisitor, engagementFunnel: { stages: [{ type: 'lead', count: 1 }] } },
    { ...zeroVisitor, engagementFunnel: { stages: [{ type: 'booking', count: 1 }] } },
    { ...zeroVisitor, proactive: { shown: 4, clicked: 0, dismissed: 1 } },
    // Current window empty but previous had visits: the decline/trend
    // panel must not be hidden behind "No results yet".
    { ...zeroVisitor, comparison: { previous: { totalSessions: 40 } } },
  ];
  for (const v of variants) assert.equal(visitorHasRecordedActivity(v), true);
});

test('revenue-attribution leads/deals/bookings alone clear the empty state', () => {
  for (const revenue of [
    { ...zeroRevenue, funnel: { ...zeroRevenue.funnel, leads: 2 } },
    { ...zeroRevenue, funnel: { ...zeroRevenue.funnel, recordedDeals: 1 } },
    {
      ...zeroRevenue,
      funnel: {
        ...zeroRevenue.funnel,
        bookings: { requested: 1, confirmed: 0, declined: 0 },
      },
    },
  ]) {
    assert.equal(analyticsNothingYet({
      totalChats: 0, visitorLoading: false, visitorError: false,
      visitor: zeroVisitor, revenue, revenueError: false,
    }), false);
  }
});

test('loading or failed loads never claim nothing-yet', () => {
  const base = {
    totalChats: 0, visitorLoading: false, visitorError: false,
    visitor: zeroVisitor, revenue: zeroRevenue, revenueError: false,
  };
  assert.equal(analyticsNothingYet({ ...base, visitorLoading: true }), false);
  assert.equal(analyticsNothingYet({ ...base, visitorError: true }), false);
  // Revenue not loaded yet (null, no error): empty claim would flip
  // once bought/leads arrive, so it must wait.
  assert.equal(analyticsNothingYet({ ...base, revenue: null }), false);
  assert.equal(analyticsNothingYet({ ...base, totalChats: 1 }), false);
});

test('both pages wire the shared gate (Home + Results)', () => {
  const analytics = readFileSync(
    new URL('../src/pages/admin/analytics/AnalyticsDashboard.tsx', import.meta.url),
    'utf8',
  );
  assert.match(analytics, /analyticsNothingYet\(/);
  const home = readFileSync(
    new URL('../src/pages/admin/dashboard/DashboardPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(home, /visitorHasRecordedActivity\(/);
  assert.match(home, /useVisitorFunnel\(30, true, canViewVisitor\)/);
});
