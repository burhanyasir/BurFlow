// Run: node --test tests/design-owner-jan1-command-centre.test.ts (from frontend/)
// Owner design slice (BurFlow_dashboards.pdf pp.1-3): design panels
// derive only from real existing payloads — per-kind funnel labels,
// journey share, needs-you-first alerts, bookings-per-day from real
// request dates, and a store's orders-per-day stays null (no dated
// order series exists; never a visits chart relabelled as orders).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commandCentreView, outcomeCardLabel } from '../src/lib/command-centre-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

const storeVisitor = {
  totalSessions: 100,
  stages: [
    { type: 'page_view', sessions: 100 },
    { type: 'product_view', sessions: 60 },
    { type: 'widget_open', sessions: 30 },
    { type: 'message_sent', sessions: 20 },
    { type: 'add_to_cart', sessions: 10 },
    { type: 'checkout_view', sessions: 6 },
  ],
  sequentialFunnel: [
    { type: 'visit', sessions: 100, conversionFromPreviousPct: null, conversionFromFirstPct: 100 },
    { type: 'product_view', sessions: 60, conversionFromPreviousPct: 60, conversionFromFirstPct: 60 },
    { type: 'bought', sessions: 5, conversionFromPreviousPct: 8.3, conversionFromFirstPct: 5 },
  ],
  engagementFunnel: {
    stages: [
      { type: 'lead', count: 12 },
      { type: 'purchase', count: 5 },
    ],
  },
  orderFeed: { orders: 5, linkedOrders: 2, revenueByCurrency: [{ currency: 'AUD', amount: 300, orders: 5 }] },
  topJourneys: [{ journey: '/ → /products/vest', sessions: 25 }],
  dwellBuckets: [{ bucket: '60-180s', exits: 40, sessions: 40, sharePct: 40 }],
  dailySessions: [{ date: '2027-01-01', sessions: 9, pageViews: 20 }],
  comparison: { totalSessionsDeltaPct: 12.5, previous: { totalSessions: 89 } },
};

test('store design funnel: plain labels, share of visited, no booking leak', () => {
  const v = commandCentreView({ kind: 'store', visitor: storeVisitor });
  assert.equal(v.outcomeCardLabel, 'Orders');
  assert.deepEqual(
    v.designFunnel.map((r) => r.label),
    ['Visited', 'Viewed product', 'Chatted', 'Added to cart', 'Shared details', 'Bought'],
  );
  assert.equal(v.designFunnel[0].sharePct, 100);
  assert.equal(v.designFunnel.at(-1)?.value, 5);
  assert.equal(v.leadsRecorded, 12);
  assert.equal(v.visitorsDeltaPct, 12.5);
  assert.deepEqual(v.journeys, [{ label: 'Home page → /products/vest', sessions: 25, sharePct: 25 }]);
  assert.deepEqual(v.dwellRows, [{ label: '1–3 minutes', exits: 40, sharePct: 40 }]);
  assert.deepEqual(v.dailyVisitors, [9]);
});

test('booking design funnel: bookings label, no cart/bought/revenue leak', () => {
  const v = commandCentreView({
    kind: 'booking',
    visitor: {
      ...storeVisitor,
      engagementFunnel: { stages: [{ type: 'lead', count: 8 }, { type: 'booking', count: 4 }] },
      orderFeed: null,
    },
    outcomeDates: [new Date().toISOString(), new Date().toISOString()],
  });
  assert.equal(v.outcomeCardLabel, 'Bookings');
  assert.ok(!v.designFunnel.some((r) => /cart|Bought|product/i.test(r.label)));
  assert.ok(v.designFunnel.some((r) => r.label === 'Asked to book' && r.value === 4));
  assert.equal(v.outcomePerDay?.length, 7);
  assert.equal(v.outcomePerDay?.at(-1)?.count, 2);
});

test('store orders-per-day is null (not connected), never relabelled visits', () => {
  const v = commandCentreView({
    kind: 'store', visitor: storeVisitor,
    outcomeDates: [new Date().toISOString()],
  });
  assert.equal(v.outcomePerDay, null);
});

test('alerts: needs-you first, unanswered second, per-kind filtering', () => {
  const v = commandCentreView({
    kind: 'store',
    inboxAlerts: [
      { id: 'f', kind: 'followup', title: 'Follow up', detail: '', href: '/dashboard/followups', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'b', kind: 'booking', title: 'Booking', detail: '', href: '/dashboard/leads', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'u', kind: 'unanswered', title: 'Gap', detail: '', href: '/dashboard/unanswered', createdAt: '2027-01-01T00:00:00Z' },
      { id: 'h', kind: 'handoff', title: 'Waiting', detail: '', href: '/agent', createdAt: '2027-01-01T00:00:00Z' },
    ],
  });
  assert.deepEqual(v.inboxAlerts.map((a) => a.id), ['h', 'u', 'f']);
});

test('live chats sort needs-you first; gaps sort by asked times; caps hold', () => {
  const v = commandCentreView({
    kind: 'saas',
    liveChats: [
      { id: '1', label: 'Visitor', snippet: 'hi', status: 'active', at: '2027-01-01T10:00:00Z', href: '/dashboard/conversations/1' },
      { id: '2', label: 'Visitor', snippet: 'price?', status: 'needs-you', at: '2027-01-01T09:00:00Z', href: '/agent' },
    ],
    knowledgeGapRows: [
      { question: 'Gift wrapping?', askedTimes: 6 },
      { question: 'Wide-fit sizes?', askedTimes: 14 },
    ],
  });
  assert.equal(v.liveChats[0].id, '2');
  assert.equal(v.knowledgeGapRows[0].question, 'Wide-fit sizes?');
  assert.equal(outcomeCardLabel('saas', false), 'Demo requests');
  assert.equal(outcomeCardLabel('unknown', false), 'Leads');
});

test('unavailable visitor data: design figures are null/empty, not zero', () => {
  const v = commandCentreView({ kind: 'store', visitor: null, visitorState: 'error' });
  assert.equal(v.leadsRecorded, null);
  assert.equal(v.visitorsDeltaPct, null);
  assert.deepEqual(v.designFunnel, []);
  assert.deepEqual(v.journeys, []);
});

test('shell: design sidebar labels map to existing routes, mobile Home/Chats/CRM/More', () => {
  const shell = read('../src/components/dash/shell.tsx');
  for (const label of ['Command centre', 'Live chats', 'CRM', 'Knowledge', 'Analytics', 'Team', 'Settings']) {
    assert.match(shell, new RegExp(`label: '${label}'`), `${label} in sidebar`);
  }
  assert.match(shell, /label: booking \? \(kind === 'saas' \? 'Demo requests' : 'Bookings'\) : 'Orders'/);
  assert.match(shell, /const primaryPaths = \['\/dashboard', '\/dashboard\/conversations', '\/dashboard\/leads'\]/);
  assert.match(shell, /grid-cols-4/);
  // No dead design routes were invented.
  assert.doesNotMatch(shell, /to: '\/dashboard\/(orders|crm|team|live-chats)'/);
});

test('home: Command centre title, real APIs only, no sample figures', () => {
  const page = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  const centre = read('../src/components/dash/CommandCentre.tsx');
  assert.match(page, /title="Command centre"/);
  assert.match(page, /useVisitorFunnel\(7, true, canViewVisitor\)/);
  assert.match(page, /fetchLeads\(20, 0\)/);
  assert.match(page, /\/conversations\?page=1&limit=8/);
  assert.match(page, /\/admin\/unanswered\/clusters/);
  assert.doesNotMatch(centre, /Oak & Trail|Maya Ford|Noor Ali|8,430|4,280/);
  assert.match(centre, /Take over/);
  assert.match(centre, /Visitor behaviour/);
  assert.match(centre, /Where visitors drop off/);
  assert.match(centre, /Knowledge gaps/);
});
