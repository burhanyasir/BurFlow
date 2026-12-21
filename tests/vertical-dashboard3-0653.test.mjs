// Run: node --test tests/vertical-dashboard3-0653.test.mjs
// Wiring: kind-aware wording must actually reach the owner surfaces;
// no hardcoded cross-type labels remain on those pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('lead inbox: demo wording, party column gated, title follows recorded bookings', () => {
  const page = read('frontend/src/pages/admin/leads/LeadInboxPage.tsx');
  assert.match(page, /bookingRequestsLabel\(kind\)/);
  assert.ok(!page.includes('>Booking requests</h2>'), 'hardcoded booking heading leaks to saas');
  assert.match(page, /shouldShowPartyColumn\(bookings\)/);
  assert.match(page, /customersLabel\(kind, bookingVisible\)/);
  assert.ok(!page.includes('>Buying intent<'), 'buying-intent label leaks to clinic/saas');
  assert.match(page, /intentLabel\(kind\)/);
});

test('bell + analytics use demo wording for saas', () => {
  const shell = read('frontend/src/components/dash/shell.tsx');
  assert.match(shell, /bookingRequestLabel\(kind\)/);
  const analytics = read('frontend/src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.ok(!analytics.includes('bookings confirmed'), 'analytics says bookings to saas');
  assert.match(analytics, /bookingRequestsLabel\(kind\)/);
});

test('follow-ups + conversation detail intent label follows kind', () => {
  for (const rel of [
    'frontend/src/pages/admin/followups/FollowUpQueuePage.tsx',
    'frontend/src/pages/admin/conversations/ConversationDetailPage.tsx',
  ]) {
    const page = read(rel);
    assert.ok(!page.includes('>Buying intent<'), `${rel} leaks store wording`);
    assert.match(page, /intentLabel\(kind\)/, rel);
  }
});

test('visitor funnel bought disclosure follows the bought row, not store rows', () => {
  const page = read('frontend/src/components/dash/VisitorInsights.tsx');
  assert.match(page, /shouldShowBoughtNote\(kind, recorded\('purchase'\)\)/);
});
