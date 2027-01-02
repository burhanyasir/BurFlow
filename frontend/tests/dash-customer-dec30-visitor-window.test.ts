// Run: node --test tests/dash-customer-dec30-visitor-window.test.ts (from frontend/)
// Customer dashboard (2026-12-30): visitor behaviour is the main
// product but its window was hard-coded to 30 days with no refresh
// (prior owner audit P1-5), and every label said "30 days" in stone,
// so a window selector would have lied. Home also hardcoded
// "Booking and follow-up counts…" in the truncated-scan note — a
// store owner read booking wording for a signal stores never see
// (same class dashqa-c fixed in the shell bell).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VISITOR_WINDOW_DAYS,
  normalizeVisitorWindowDays,
  visitorDailyChart,
  orderFeedRevenueLabel,
} from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('visitor window options are exactly the backend-supported 7/30/90', () => {
  assert.deepEqual([...VISITOR_WINDOW_DAYS], [7, 30, 90]);
  assert.equal(normalizeVisitorWindowDays(7), 7);
  assert.equal(normalizeVisitorWindowDays(90), 90);
  // Anything else (stale state, hand-edited value) falls back to 30,
  // never a window the labels/backend did not agree on.
  assert.equal(normalizeVisitorWindowDays(14), 30);
  assert.equal(normalizeVisitorWindowDays(undefined), 30);
  assert.equal(normalizeVisitorWindowDays('7'), 30);
});

test('daily chart slices to the selected window, heading names it', () => {
  const daily = Array.from({ length: 91 }, (_, i) => ({
    date: `2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
    sessions: i,
    pageViews: i,
  }));
  // 7-day window: chart must not show 14 days under a 7-day title.
  const week = visitorDailyChart(daily, 7);
  assert.ok(week);
  assert.ok(week.days.length <= 8, `7d chart showed ${week.days.length} days`);
  assert.match(week.heading, /last \d+ days/);
  // 30/90 keep the legible last-14 cut, named in the heading.
  assert.equal(visitorDailyChart(daily, 30)?.days.length, 14);
  assert.equal(visitorDailyChart(daily, 90)?.days.length, 14);
  // Legacy callers without a window keep the old behaviour.
  assert.equal(visitorDailyChart(daily)?.days.length, 14);
});

test('order revenue label names the selected window, not always 30', () => {
  const feed = { orders: 2, revenueByCurrency: [{ currency: 'AUD', amount: 10, orders: 2 }] };
  assert.match(orderFeedRevenueLabel(feed, 'store', 2, 7) ?? '', /last 7 days/);
  assert.match(orderFeedRevenueLabel(feed, 'store', 2, 90) ?? '', /last 90 days/);
  assert.match(orderFeedRevenueLabel(feed, 'store', 2) ?? '', /last 30 days/);
  // Per-type gate unchanged: booking/SaaS never see bought revenue.
  assert.equal(orderFeedRevenueLabel(feed, 'booking', 0, 7), null);
  assert.equal(orderFeedRevenueLabel(feed, 'saas', 0, 7), null);
});

test('VisitorInsights has window selector + refresh, no hard-coded 30-day copy', () => {
  const src = read('../src/components/dash/VisitorInsights.tsx');
  assert.match(src, /VISITOR_WINDOW_DAYS/);
  assert.match(src, /ariaPressed/);
  assert.match(src, /visitor\.reload/);
  assert.doesNotMatch(src, /useVisitorFunnel\(30/);
  assert.doesNotMatch(src, /last 30 days|same 30 days|30 days before/);
  // Reloading/window change keeps the panel (controls stay reachable
  // on mobile) instead of collapsing to a skeleton.
  assert.match(src, /visitor\.loading && !v/);
});

test('Home truncated note is per-kind, never booking wording for a store', () => {
  const src = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.doesNotMatch(src, /Booking and follow-up counts cover/);
  assert.match(src, /inboxTruncatedOlderPhrase\(kind, bookingVisible\)/);
});

test('duplicate Overview is gone from nav and redirects; manual billing is linked for platform owner', () => {
  const shell = read('../src/components/dash/shell.tsx');
  assert.doesNotMatch(shell, /\/dashboard\/executive/);
  const app = read('../src/App.tsx');
  assert.match(app, /path="\/dashboard\/executive" element=\{<Navigate to="\/dashboard" replace \/>\}/);
  const owner = read('../src/pages/admin/owner/OwnerAdminPanel.tsx');
  assert.match(owner, /href="\/dashboard\/billing\/manual"/);
});

test('DashboardLayout no longer accepts silently-discarded nav props', () => {
  const layout = read('../src/components/dashboard/DashboardLayout.tsx');
  assert.doesNotMatch(layout, /sidebarItems|onNavigate|onLogout|onSettings|rightRail/);
  for (const page of [
    '../src/pages/admin/billing/AdminManualBilling.tsx',
    '../src/pages/admin/billing/BillingDashboard.tsx',
    '../src/pages/admin/owner/SignupDashboard.tsx',
    '../src/pages/admin/widget/WidgetDashboard.tsx',
  ]) {
    assert.doesNotMatch(read(page), /NAV_ITEMS|sidebarItems=/, page);
  }
});
