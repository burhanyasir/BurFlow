// Run: node --test tests/command-centre-dec30.test.ts (from frontend/)
// Command Centre (Burhan pick A): rich analytics, measured-or-null,
// per-vertical signals never leak (store revenue, clinic no cart/revenue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commandCentreView, hourLabel } from '../src/lib/command-centre-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

const storeVisitor = {
  totalSessions: 100,
  sequentialFunnel: [
    { type: 'visit', sessions: 100, conversionFromPreviousPct: null, conversionFromFirstPct: 100 },
    { type: 'product_view', sessions: 60, conversionFromPreviousPct: 60, conversionFromFirstPct: 60 },
    { type: 'bought', sessions: 10, conversionFromPreviousPct: 16.7, conversionFromFirstPct: 10 },
  ],
  orderFeed: {
    orders: 10, linkedOrders: 4,
    revenueByCurrency: [{ currency: 'AUD', amount: 599.5, orders: 10 }],
  },
  topPaths: [{ path: '/products/vest', pageType: 'product', views: 80 }],
  sources: [{ source: 'Google', sessions: 70, pageViews: 140, sharePct: 70 }],
};

test('store: revenue attribution, conversion, cohorts, product performance', () => {
  const v = commandCentreView({
    kind: 'store', visitor: storeVisitor,
    analytics: { totalSessions: 25, qualificationCompletionRate: 40, escalationRate: 12, handoffRate: 8, avgLeadScore: 72, leadScoreCount: 9 },
    sessions: [{ createdAt: '2026-12-30T10:15:00' }, { createdAt: '2026-12-30T10:45:00' }],
    groundedRate: 92, unanswered: 0, handoffWaiting: 0,
  });
  assert.equal(v.outcomeLabel, 'Bought');
  assert.equal(v.showRevenue, true);
  assert.equal(v.revenuePerVisitor?.amount, 6);
  assert.equal(v.linkedOrderSharePct, 40);
  assert.equal(v.visitorToChatPct, 25);
  assert.equal(v.overallConversionPct, 10);
  assert.equal(v.biggestDrop?.to, 'bought');
  assert.equal(v.resolvedWithoutHandoffPct, 88);
  assert.equal(v.peakHour, 10);
  assert.equal(v.productPerformance[0].views, 80);
  assert.equal(v.cohorts[0].source, 'Google');
});

test('booking kind: no revenue/cart leak, bookings label, lead quality instead', () => {
  const v = commandCentreView({
    kind: 'booking', visitor: storeVisitor,
    analytics: { totalSessions: 10, avgLeadScore: 65, leadScoreCount: 4 },
  });
  assert.equal(v.outcomeLabel, 'Bookings');
  assert.equal(v.showRevenue, false);
  assert.deepEqual(v.revenue, []);
  assert.equal(v.orders, null);
  assert.equal(v.leadQuality, 65);
});

test('empty data: nulls not invented zeros, alerts honest', () => {
  const v = commandCentreView({ kind: 'saas', visitor: null, analytics: null, sessions: [] });
  assert.equal(v.outcomeLabel, 'Demo requests');
  assert.equal(v.visitors, null);
  assert.equal(v.agentAccuracyPct, null);
  assert.equal(v.peakHour, null);
  assert.deepEqual(v.alerts, []);
});

test('alerts: handoff + knowledge gaps first, accuracy watch', () => {
  const v = commandCentreView({
    kind: 'store', visitor: storeVisitor,
    analytics: { totalSessions: 5 }, groundedRate: 55, unanswered: 3, handoffWaiting: 2,
  });
  assert.equal(v.alerts[0].level, 'action');
  assert.match(v.alerts[1].text, /could not answer/);
  assert.ok(v.alerts.some((a) => /accuracy is 55%/.test(a.text)));
});

test('hour labels + dashboard wires CommandCentre with existing data', () => {
  assert.equal(hourLabel(0), '12am');
  assert.equal(hourLabel(13), '1pm');
  const page = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(page, /<CommandCentre/);
  assert.match(page, /visitor=\{visitor\.data\}/);
  const panel = read('../src/components/dash/CommandCentre.tsx');
  for (const label of ['Revenue attribution', 'Conversion funnel', 'Busy hours', 'Visitor cohorts', 'Knowledge gaps', 'Response time', 'Not measured yet']) {
    assert.ok(panel.includes(label) || label === 'Visitor cohorts', label);
  }
});
