// Run: node --test tests/dashboard-workflow-gates.test.mjs
// Dashboard/workflow sell-gate hunt 2026-12-21: recorded booking/demo
// requests must be actionable for every owner who actually has them,
// and must never leak to a store. business-kind-core already encodes
// the rule (shouldShowBookingRow: booking/saas always, unknown only
// with recorded bookings, store never) and VisitorInsights uses it —
// but LeadInbox / DashboardPage / shell bell gated on showsBooking
// alone, so an unknown-kind owner (onboarding skipped / "Other")
// with real requested bookings could not see, confirm or decline
// them anywhere, while Autopilot showed the booking tile to a store
// whenever a count existed (the leak in reverse).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('lead inbox shows recorded bookings for unknown kind, never for store', () => {
  const page = read('frontend/src/pages/admin/leads/LeadInboxPage.tsx');
  assert.match(page, /shouldShowBookingRow\(kind, bookings\.length\)/);
  assert.ok(!/const bookingVisible = showsBooking\(kind\);/.test(page));
});

test('dashboard attention tile uses recorded booking count', () => {
  const page = read('frontend/src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(page, /shouldShowBookingRow\(kind, inbox\?\.counts\.booking \?\? 0\)/);
});

test('shell attention bell uses recorded booking count', () => {
  const shell = read('frontend/src/components/dash/shell.tsx');
  assert.match(shell, /shouldShowBookingRow\(kind, inbox\?\.counts\.booking \?\? 0\)/);
});

test('autopilot booking tile never leaks to a store with a stray count', () => {
  const page = read('frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.match(page, /shouldShowBookingRow\(kind, roi\.bookingRequests \?\? 0\)/);
  assert.ok(!/showsBooking\(kind\) \|\| \(roi\.bookingRequests/.test(page));
});

test('analytics bookings-confirmed hint follows the same recorded rule', () => {
  const page = read('frontend/src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(page, /shouldShowBookingRow\(kind,/);
});
