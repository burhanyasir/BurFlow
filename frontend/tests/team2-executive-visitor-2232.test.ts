// Run: node --test tests/team2-executive-visitor-2232.test.ts   (from frontend/)
//
// Team 2 2026-12-24 22:32 PKT — bought/visitor follow-up audit.
// ExecutiveDashboard (/dashboard/executive) decided "empty" from
// chats + business docs only and never fetched visitor activity, so
// an owner with recorded visits / bought / leads / bookings but no
// chats or docs yet got the fresh-start "Welcome" screen, and even
// past that gate the page showed no visitor/bought figures at all.
// Home/Results already fixed this class with visitorHasRecordedActivity
// + the VisitorInsights panel; Executive must do the same. A loading
// or failed visitor load must never claim the welcome/empty state.
// Insights + OwnerPowers button/zero-visit audit assertions live here
// too so the whole slice stays pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorHasRecordedActivity } from '../src/lib/visitor-insights-core.ts';
import { ownerVisitorFunnelRows } from '../src/lib/business-kind-core.ts';

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), 'utf8');
const executive = read('../src/pages/admin/dashboard/ExecutiveDashboard.tsx');
const insights = read('../src/pages/admin/insights/InsightsDashboard.tsx');
const ownerPowers = read('../src/pages/admin/owner/OwnerPowers.tsx');
const app = read('../src/App.tsx');

test('recorded bought/visits with zero chats and zero docs is data', () => {
  const bought = {
    totalSessions: 0,
    engagementFunnel: { stages: [{ type: 'purchase', count: 3 }] },
    orderFeed: {
      orders: 3,
      revenueByCurrency: [{ currency: 'AUD', amount: 179.85, orders: 3 }],
    },
  };
  assert.equal(visitorHasRecordedActivity(bought), true);
  assert.equal(visitorHasRecordedActivity({ totalSessions: 12 }), true);
  assert.equal(visitorHasRecordedActivity({ totalSessions: 0 }), false);
});

test('Executive fetches visitor activity and gates empty on it', () => {
  assert.match(executive, /useVisitorFunnel\(visitorDays, true, canViewVisitor\)/);
  assert.match(executive, /visitorHasRecordedActivity\(visitor\.data\)/);
  // Loading/failed visitor load never claims the welcome empty state.
  assert.match(executive, /!visitor\.loading && !visitor\.error/);
});

test('Executive renders the visitor panel, not just KPI zeros', () => {
  // Per-kind row gates (booking/SaaS never bought, store never
  // booking) live inside VisitorInsights, same as Home/Results.
  assert.match(executive, /<VisitorInsights key=\{visitorRefresh\} kind=\{kind\} compact days=\{visitorDays\} onDaysChange=\{setVisitorDays\} \/>/);
  // Page Refresh must reload the visitor figures too (gate fetch +
  // panel remount), not leave stale bought/visits on screen.
  assert.match(executive, /visitor\.reload\(\)/);
  assert.match(executive, /key=\{visitorRefresh\}/);
});

test('Executive/Insights buttons all land on real routes/handlers', () => {
  for (const route of [
    '/dashboard/knowledge', '/dashboard/widget', '/dashboard/conversations',
    '/dashboard/analytics', '/dashboard/billing', '/dashboard/executive',
    '/dashboard/insights',
  ]) {
    assert.ok(app.includes(`path="${route}"`), `route ${route} exists`);
  }
  // Insights: Refresh + every section Retry re-run the loader; the
  // limit banner button goes to billing. No dead/no-op buttons.
  assert.ok((insights.match(/onClick=\{loadData\}/g) || []).length >= 1);
  assert.ok((insights.match(/onRetry=\{loadData\}/g) || []).length >= 4);
  assert.match(insights, /navigate\('\/dashboard\/billing'\)/);
  assert.doesNotMatch(insights, /onClick=\{\(\) => \{\}\}/);
});

test('OwnerPowers buttons hit real owner actions, none decorative', () => {
  assert.match(ownerPowers, /onClick=\{load\}/); // Refresh + retries
  assert.match(ownerPowers, /onChange=\{\(e\) => loadVisitors\(e\.target\.value\)\}/);
  assert.match(ownerPowers, /onClick=\{\(\) => applyPlan\(item\)\}/);
  assert.match(ownerPowers, /onClick=\{\(\) => resolve\(item\)\}/);
  assert.match(ownerPowers, /disabled=\{busy === `plan-\$\{item\.tenantId\}`\}/);
  assert.match(ownerPowers, /disabled=\{busy === item\.id\}/);
  assert.doesNotMatch(ownerPowers, /onClick=\{\(\) => \{\}\}/);
});

test('OwnerPowers zero-visit: recorded outcomes show, per-type only', () => {
  const store = ownerVisitorFunnelRows({
    totalSessions: 0,
    stages: [{ type: 'page_view', sessions: 0 }],
    engagementFunnel: {
      stages: [
        { type: 'lead', count: 2 },
        { type: 'booking', count: 5 },
        { type: 'purchase', count: 3 },
      ],
    },
    orderFeed: { businessKind: 'store', orders: 3 },
  });
  assert.ok(store.some((r) => r.label.startsWith('Bought') && r.value === 3));
  assert.ok(store.some((r) => r.label === 'Left their details' && r.value === 2));
  // A store never gains a booking row, even from a stray stage.
  assert.ok(!store.some((r) => /Booking/.test(r.label)));

  // Booking/SaaS marker is orderFeed=null: no bought/commerce leak,
  // booking requests still visible at zero visits.
  const clinic = ownerVisitorFunnelRows({
    totalSessions: 0,
    stages: [{ type: 'page_view', sessions: 0 }],
    engagementFunnel: {
      stages: [
        { type: 'booking', count: 4 },
        { type: 'purchase', count: 9 },
      ],
    },
    orderFeed: null,
  });
  assert.ok(clinic.some((r) => r.label === 'Booking/demo requests' && r.value === 4));
  assert.ok(!clinic.some((r) => /Bought|cart|checkout|product/i.test(r.label)));
});
