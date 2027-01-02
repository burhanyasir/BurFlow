// Run: node --test tests/team2-dash-0632.test.ts   (from frontend/)
//
// Team 2 2026-12-25 06:32 PKT — 04:32 Future plan slice:
// Analytics/Insights/Owner filtered/period-empty + per-type labels.
// Recorded-revenue ("Sales recorded" / "Record a sale") and the
// converted-stage chip ("Customer") were hardcoded store wording on
// Analytics + Leads for clinic/SaaS owners; OwnerPowers hid the
// 14-day visitor chart entirely at zero and showed nothing while a
// business's visitors loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore pure core, node --test strips types
import * as core from '../src/lib/business-kind-core.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const analytics = read('../src/pages/admin/analytics/AnalyticsDashboard.tsx');
const leads = read('../src/pages/admin/leads/LeadInboxPage.tsx');
const insights = read('../src/pages/admin/insights/InsightsDashboard.tsx');
const owner = read('../src/pages/admin/owner/OwnerPowers.tsx');

test('recorded-revenue labels are per-type, sale wording store-only', () => {
  assert.equal(core.recordedRevenueLabel('store'), 'Sales recorded');
  assert.equal(core.recordedRevenueLabel('booking'), 'Booking revenue recorded');
  assert.equal(core.recordedRevenueLabel('saas'), 'Subscription revenue recorded');
  assert.equal(core.recordedRevenueLabel('unknown'), 'Revenue recorded');
  assert.equal(core.recordedDealNoun('store', 1), 'sale');
  assert.equal(core.recordedDealNoun('store', 2), 'sales');
  assert.equal(core.recordedDealNoun('booking', 2), 'bookings');
  assert.equal(core.recordedDealNoun('saas', 1), 'subscription');
  assert.equal(core.recordedDealNoun('unknown', 2), 'deals');
  assert.equal(core.recordDealActionLabel('store'), 'Record a sale');
  assert.equal(core.recordDealActionLabel('booking'), 'Record booking revenue');
  assert.equal(core.recordDealActionLabel('saas'), 'Record subscription revenue');
  assert.equal(core.recordDealActionLabel('unknown'), 'Record revenue');
  for (const kind of ['booking', 'saas', 'unknown'] as const) {
    assert.doesNotMatch(core.recordedRevenueLabel(kind), /sale/i);
    assert.doesNotMatch(core.recordDealActionLabel(kind), /sale/i);
  }
});

test('Analytics + Leads use per-type recorded labels, no hardcoded sale', () => {
  assert.match(analytics, /recordedRevenueLabel\(kind\)/);
  assert.match(analytics, /recordedDealNoun\(kind/);
  assert.match(analytics, /recordDealActionLabel\(kind\)/);
  assert.doesNotMatch(analytics, /label="Sales recorded"/);
  assert.doesNotMatch(analytics, /Where recorded sales came from/);
  assert.doesNotMatch(analytics, /Record a sale/);
  assert.match(leads, /recordDealActionLabel\(kind\)/);
  assert.match(leads, /recordedDealNoun\(kind/);
  assert.doesNotMatch(leads, />Record a sale</);
  assert.doesNotMatch(leads, /turns into a sale/);
  assert.doesNotMatch(leads, /counts under Results as a recorded sale/);
});

test('converted stage chip is per-type on Analytics + Leads', () => {
  assert.equal(core.customerStageShortLabel('booking'), 'Booked');
  assert.equal(core.customerStageShortLabel('saas'), 'Signed up');
  assert.equal(core.customerStageShortLabel('store'), 'Customer');
  assert.match(analytics, /customer: customerStageShortLabel\(kind\)/);
  assert.match(leads, /customer: customerStageShortLabel\(kind\)/);
  assert.doesNotMatch(analytics, /customer: 'Customer'/);
  assert.doesNotMatch(leads, /customer: 'Customer'/);
});

test('Owner visitor panel: loading shown, 14-day zero not silently hidden', () => {
  assert.match(owner, /visitorsLoading/);
  assert.match(owner, /Loading visitor activity/);
  // DayBars renders whenever daily data arrived; its emptyText
  // carries the period-scoped zero instead of the chart vanishing.
  assert.match(owner, /visitorDailyChart\(visitors\?\.dailySessions\)/); assert.match(owner, /\{chart && \(/);
  assert.doesNotMatch(owner, /daily\.some\(\(d: any\) => d\.sessions > 0\)/);
  assert.match(owner, /No visits in the last 14 days\./);
});

test('Insights empties stay error-separated and period-scoped (pin)', () => {
  // Each section: load failure is an error, never an empty claim.
  for (const s of ['usage', 'history', 'insights', 'trends']) {
    assert.match(insights, new RegExp(`errors\\.${s}`));
  }
  assert.match(insights, /No usage history yet/);
  assert.match(insights, /Nothing to compare yet — this appears once there are earlier periods/);
  assert.match(insights, /not zero/);
});
