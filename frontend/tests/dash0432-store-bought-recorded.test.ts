// Run: node --test tests/dash0432-store-bought-recorded.test.ts (from frontend/)
// Team 2+17/18 dash0432 Jan 1: Command Centre Bought KPI must match
// VisitorInsights Bought. Server purchase stage = feed orders +
// lead-recorded sales (deduped); the KPI read feed orders only, so a
// store with lead-recorded sales and no order feed read "Bought —"
// while the panel showed the sale. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandCentreView } from '../src/lib/command-centre-core.ts';

test('store: lead-recorded sale with no order feed counts as Bought', () => {
  const v = commandCentreView({
    kind: 'store',
    visitor: {
      totalSessions: 40,
      orderFeed: null,
      engagementFunnel: { stages: [{ type: 'lead', count: 3 }, { type: 'purchase', count: 2 }] },
    },
  });
  assert.equal(v.outcomeLabel, 'Bought');
  assert.equal(v.outcomeCount, 2);
  assert.equal(v.orders, null);
});

test('store: mixed feed orders + recorded sales use the deduped purchase stage', () => {
  const v = commandCentreView({
    kind: 'store',
    visitor: {
      totalSessions: 100,
      orderFeed: { orders: 10, revenueByCurrency: [{ currency: 'AUD', amount: 599.5, orders: 10 }] },
      engagementFunnel: { stages: [{ type: 'purchase', count: 13 }] },
    },
  });
  assert.equal(v.outcomeCount, 13);
  assert.equal(v.orders, 10);
});

test('store: legacy payload without purchase stage falls back to feed orders', () => {
  const v = commandCentreView({
    kind: 'store',
    visitor: {
      totalSessions: 100,
      orderFeed: { orders: 4, revenueByCurrency: [] },
      engagementFunnel: { stages: [{ type: 'lead', count: 9 }] },
    },
  });
  assert.equal(v.outcomeCount, 4);
});

test('store: measured zero stays zero, absent everything stays null', () => {
  const zero = commandCentreView({
    kind: 'store',
    visitor: { totalSessions: 10, orderFeed: null, engagementFunnel: { stages: [{ type: 'purchase', count: 0 }] } },
  });
  assert.equal(zero.outcomeCount, 0);
  const absent = commandCentreView({ kind: 'store', visitor: { totalSessions: 10, orderFeed: null } });
  assert.equal(absent.outcomeCount, null);
});

test('booking/saas: stray purchase stage never becomes the outcome', () => {
  for (const kind of ['booking', 'saas']) {
    const v = commandCentreView({
      kind,
      visitor: {
        totalSessions: 80,
        orderFeed: null,
        engagementFunnel: { stages: [{ type: 'booking', count: 7 }, { type: 'purchase', count: 99 }] },
      },
    });
    assert.equal(v.outcomeCount, 7, kind);
  }
});

test('unknown: recorded purchases surface when no bookings/feed; bookings keep priority when both recorded', () => {
  const purchasesOnly = commandCentreView({
    kind: 'unknown',
    visitor: {
      totalSessions: 30,
      orderFeed: null,
      engagementFunnel: { stages: [{ type: 'booking', count: 0 }, { type: 'purchase', count: 5 }] },
    },
  });
  assert.equal(purchasesOnly.outcomeCount, 5);
  const both = commandCentreView({
    kind: 'unknown',
    visitor: {
      totalSessions: 30,
      orderFeed: null,
      engagementFunnel: { stages: [{ type: 'booking', count: 7 }, { type: 'purchase', count: 5 }] },
    },
  });
  assert.equal(both.outcomeCount, 7);
  const withFeed = commandCentreView({
    kind: 'unknown',
    visitor: {
      totalSessions: 30,
      orderFeed: { orders: 3, revenueByCurrency: [] },
      engagementFunnel: { stages: [{ type: 'booking', count: 7 }, { type: 'purchase', count: 4 }] },
    },
  });
  assert.equal(withFeed.outcomeCount, 4);
});
