// Run: node --test tests/custdash-jan1-outcome-kpi.test.ts (from frontend/)
// Team 16/8 custdash Jan 1: Command Centre outcome KPI per kind.
// A clinic/restaurant/SaaS owner saw "Bookings/Demo requests —"
// forever: the KPI value was the store orders count, nulled for
// non-store kinds, while the recorded booking count sat in the
// same visitor payload (engagementFunnel) that VisitorInsights
// already shows. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commandCentreView } from '../src/lib/command-centre-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

// Same payload shape the visitor summary API ships: orderFeed is
// null for booking/SaaS workspaces, recorded outcomes live in
// engagementFunnel stages.
const bookingVisitor = {
  totalSessions: 80,
  orderFeed: null,
  engagementFunnel: {
    stages: [
      { type: 'lead', count: 12 },
      { type: 'booking', count: 7 },
      { type: 'purchase', count: 0 },
    ],
  },
};

test('booking kind: outcome KPI counts recorded bookings, not store orders', () => {
  const v = commandCentreView({ kind: 'booking', visitor: bookingVisitor });
  assert.equal(v.outcomeLabel, 'Bookings');
  assert.equal(v.outcomeCount, 7);
  assert.equal(v.orders, null);
  assert.equal(v.showRevenue, false);
});

test('saas kind: outcome KPI counts recorded demo requests', () => {
  const v = commandCentreView({ kind: 'saas', visitor: bookingVisitor });
  assert.equal(v.outcomeLabel, 'Demo requests');
  assert.equal(v.outcomeCount, 7);
});

test('booking kind: stray order feed never becomes the outcome', () => {
  const v = commandCentreView({
    kind: 'booking',
    visitor: {
      ...bookingVisitor,
      orderFeed: { orders: 99, revenueByCurrency: [{ currency: 'AUD', amount: 1, orders: 99 }] },
    },
  });
  assert.equal(v.outcomeCount, 7);
  assert.equal(v.orders, null);
  assert.deepEqual(v.revenue, []);
});

test('booking kind: no booking stage recorded = not measured (null), stage at 0 = measured zero', () => {
  const absent = commandCentreView({
    kind: 'booking',
    visitor: { totalSessions: 10, orderFeed: null, engagementFunnel: { stages: [{ type: 'lead', count: 2 }] } },
  });
  assert.equal(absent.outcomeCount, null);
  const zero = commandCentreView({
    kind: 'booking',
    visitor: { totalSessions: 10, orderFeed: null, engagementFunnel: { stages: [{ type: 'booking', count: 0 }] } },
  });
  assert.equal(zero.outcomeCount, 0);
});

test('store kind: outcome stays reported orders, booking stage ignored', () => {
  const v = commandCentreView({
    kind: 'store',
    visitor: {
      totalSessions: 100,
      orderFeed: { orders: 10, revenueByCurrency: [{ currency: 'AUD', amount: 599.5, orders: 10 }] },
      engagementFunnel: { stages: [{ type: 'booking', count: 7 }, { type: 'purchase', count: 10 }] },
    },
  });
  assert.equal(v.outcomeLabel, 'Bought');
  assert.equal(v.outcomeCount, 10);
});

test('unknown kind: recorded bookings surface when no order feed, orders when feed present', () => {
  const bookingsOnly = commandCentreView({ kind: 'unknown', visitor: bookingVisitor });
  assert.equal(bookingsOnly.outcomeCount, 7);
  const withFeed = commandCentreView({
    kind: 'unknown',
    visitor: {
      totalSessions: 50,
      orderFeed: { orders: 3, revenueByCurrency: [] },
      engagementFunnel: { stages: [{ type: 'booking', count: 7 }] },
    },
  });
  assert.equal(withFeed.outcomeCount, 3);
});

test('intent wording follows kind (no buying intent for clinic/SaaS)', () => {
  assert.equal(commandCentreView({ kind: 'booking' }).intentLabel, 'Booking intent');
  assert.equal(commandCentreView({ kind: 'saas' }).intentLabel, 'Demo intent');
  assert.equal(commandCentreView({ kind: 'store' }).intentLabel, 'Buying intent');
  assert.equal(commandCentreView({ kind: 'unknown' }).intentLabel, 'Buying intent');
});

test('CommandCentre renders outcomeCount + per-kind outcome label, not orders/Buying intent literals', () => {
  const src = read('../src/components/dash/CommandCentre.tsx');
  assert.match(src, /view\.outcomeCount/);
  assert.doesNotMatch(src, /view\.orders === null/);
  assert.match(src, /view\.outcomeCardLabel/);
  assert.doesNotMatch(src, />Buying intent</);
});
