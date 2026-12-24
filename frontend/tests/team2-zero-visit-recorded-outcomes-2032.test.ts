// Run: node --test tests/team2-zero-visit-recorded-outcomes-2032.test.ts   (from frontend/)
//
// Team 2 2026-12-24 20:32 PKT — next defect after the empty-state fix.
// That fix made Home/Results render the VisitorInsights panel when
// bought/leads/bookings were recorded with zero chats/visits, but the
// panel's own total===0 branch still showed only "No visits recorded
// yet" (+ revenue line / help prompts / connect panel). Recorded
// outcomes come from leads + the order feed, independent of visitor
// sessions, so a store with lead-recorded sales (no feed revenue), a
// clinic with bookings, or any site with leads saw none of those
// counts in the panel. The same branch also passed 0 recorded
// purchases to the order-feed connect gate, hiding connect help from
// an unknown-kind tenant with a recorded sale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recordedOutcomeRows } from '../src/lib/visitor-insights-core.ts';

const summary = (stages: { type: string; count: number }[], orders = 0) => ({
  engagementFunnel: { stages },
  orderFeed: { orders, revenueByCurrency: [] },
});

test('store with lead-recorded sales and zero visits sees Bought + leads', () => {
  const rows = recordedOutcomeRows(
    summary([{ type: 'lead', count: 4 }, { type: 'purchase', count: 2 }]),
    'store',
  );
  assert.deepEqual(rows, [
    { label: 'Left their details / signed up', value: 4 },
    { label: 'Bought (sale recorded)', value: 2 },
  ]);
});

test('feed orders are named as orders, unknown kind rescued by recorded sale', () => {
  const rows = recordedOutcomeRows(
    summary([{ type: 'purchase', count: 3 }], 3),
    'unknown',
  );
  assert.deepEqual(rows, [{ label: 'Bought (orders reported)', value: 3 }]);
});

test('clinic/SaaS see bookings/demo, never a bought row from a stray count', () => {
  assert.deepEqual(
    recordedOutcomeRows(
      summary([{ type: 'lead', count: 1 }, { type: 'booking', count: 5 }, { type: 'purchase', count: 9 }]),
      'booking',
    ),
    [
      { label: 'Shared their details', value: 1 },
      { label: 'Asked to book', value: 5 },
    ],
  );
  assert.deepEqual(
    recordedOutcomeRows(summary([{ type: 'booking', count: 2 }]), 'saas'),
    [{ label: 'Asked for a demo', value: 2 }],
  );
});

test('store never sees a booking row; unknown without records sees nothing', () => {
  assert.deepEqual(
    recordedOutcomeRows(summary([{ type: 'booking', count: 7 }]), 'store'),
    [],
  );
  assert.deepEqual(recordedOutcomeRows(summary([]), 'unknown'), []);
  assert.deepEqual(recordedOutcomeRows(null, 'store'), []);
  assert.deepEqual(
    recordedOutcomeRows(summary([{ type: 'lead', count: 0 }, { type: 'purchase', count: 0 }]), 'store'),
    [],
  );
});

test('panel zero-visit branch renders recorded outcomes and real connect gate', () => {
  const panel = readFileSync(
    new URL('../src/components/dash/VisitorInsights.tsx', import.meta.url),
    'utf8',
  );
  assert.match(panel, /recordedOutcomeRows\(v, kind\)/);
  // Connect gate must use the recorded purchase count, not a hard 0
  // (unknown kind + recorded sale was hidden in the zero-visit branch).
  assert.doesNotMatch(panel, /orderFeedConnectMode\(kind, 0,/);
});
