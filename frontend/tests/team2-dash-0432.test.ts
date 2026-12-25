// Run: node --test tests/team2-dash-0432.test.ts   (from frontend/)
//
// Team 2 2026-12-25 04:32 PKT — signed-in gate tayyari, 02:32 Future
// plan slice: Conversations/FollowUps/Unanswered filtered-empty pin
// + Autopilot ROI per-type labels. Visitor signals stay per-type:
// store sees cart/bought, booking/saas never; booking row inverse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore pure core, node --test strips types
import * as core from '../src/lib/business-kind-core.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const conv = read('../src/pages/admin/conversations/ConversationDashboard.tsx');
const follow = read('../src/pages/admin/followups/FollowUpQueuePage.tsx');
const unans = read('../src/pages/admin/unanswered/UnansweredDashboard.tsx');
const autopilot = read('../src/pages/admin/autopilot/AutopilotHubPage.tsx');

test('visitor rows are per-type only (cart/bought vs booking)', () => {
  assert.equal(core.shouldShowStoreRows('store', 0), true);
  assert.equal(core.shouldShowStoreRows('booking', 99), false);
  assert.equal(core.shouldShowStoreRows('saas', 99), false);
  assert.equal(core.shouldShowBoughtRow('store', 0), true);
  assert.equal(core.shouldShowBoughtRow('booking', 99), false);
  assert.equal(core.shouldShowBoughtRow('saas', 99), false);
  assert.equal(core.shouldShowBookingRow('booking', 0), true);
  assert.equal(core.shouldShowBookingRow('saas', 0), true);
  assert.equal(core.shouldShowBookingRow('store', 99), false);
  // Unknown: recorded data rescues, nothing guessed.
  assert.equal(core.shouldShowBoughtRow('unknown', 0), false);
  assert.equal(core.shouldShowBoughtRow('unknown', 1), true);
});

test('Autopilot ROI labels are per-type, sale wording store-only', () => {
  assert.equal(core.roiValueLabel('store'), 'Average sale value');
  assert.equal(core.roiValueLabel('booking'), 'Average booking value');
  assert.equal(core.roiValueLabel('saas'), 'Average subscription value');
  assert.equal(core.roiValueLabel('unknown'), 'Average deal value');
  assert.equal(core.roiExpectedLabel('store'), 'Expected sales (estimate)');
  assert.equal(core.roiExpectedLabel('booking'), 'Expected bookings (estimate)');
  assert.equal(core.roiExpectedLabel('saas'), 'Expected subscriptions (estimate)');
  assert.equal(core.roiExpectedLabel('unknown'), 'Expected revenue (estimate)');
  assert.match(core.roiCloseRateLabel('booking'), /bookings/);
  assert.match(core.roiCloseRateLabel('saas'), /subscriptions/);
  assert.doesNotMatch(core.roiCloseRateLabel('booking'), /sales/);
  // Page uses the labels, no hardcoded sale wording left.
  assert.match(autopilot, /roiValueLabel\(kind\)/);
  assert.match(autopilot, /roiExpectedLabel\(kind\)/);
  assert.match(autopilot, /roiCloseRateLabel\(kind\)/);
  assert.doesNotMatch(autopilot, />Average sale value</);
  assert.doesNotMatch(autopilot, />Expected sales \(estimate\)</);
  assert.doesNotMatch(autopilot, /Share that become sales/);
});

test('Conversations filter-only empty does not claim no chats yet', () => {
  // Filter active, no query: title/body must name the filter view,
  // not "chats will appear once someone writes in".
  assert.match(conv, /No conversations in this view/);
  assert.match(conv, /activeFilter !== 'all'/);
  // Query + filter both active: one clear action resets both.
  assert.match(conv, /Clear search and filters/);
  assert.match(conv, /clearSearchAndFilters/);
  // Truly-empty guidance remains for all+no-query.
  assert.match(conv, /Visitor chats will appear here/);
});

test('FollowUps empty page with total>0 is not "All caught up"', () => {
  assert.match(follow, /total > 0/);
  assert.match(follow, /Nothing on this page/);
  assert.match(follow, /setPage\(0\)/);
  assert.match(follow, /All caught up/); // truly-empty title kept
});

test('Unanswered empty is period-scoped, not absolute', () => {
  assert.match(unans, /in this period/);
  assert.match(unans, /allClear/);
});
