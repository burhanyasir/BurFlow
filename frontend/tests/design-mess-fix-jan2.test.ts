// Run: node --test tests/design-mess-fix-jan2.test.ts (from frontend/)
//
// BurFlow mess fix (2027-01-02): per-kind gating on Notifications
// (clinic/SaaS never Orders, SaaS reads Demo requests, store never
// booking), Older group past a week, filter-empty is not "All caught
// up", visitor detail without duplicate intent/stage or an invented
// consent chip, CRM Add-contact reason visible (not tooltip-only),
// knowledge unanswered as count + link, RTL text-end numeric columns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, '..', p), 'utf8');

test('notifications gate bookings and orders per kind, SaaS says demo', () => {
  const page = read('src/pages/admin/notifications/NotificationsPage.tsx');
  // Shell/Autopilot recorded-data pattern, both directions.
  assert.match(page, /shouldShowBookingRow\(kind, inbox\?\.counts\.booking/);
  assert.match(page, /shouldShowStoreRows\(kind, inbox\?\.counts\.order/);
  assert.match(page, /orderVisible \|\| item\.kind !== 'order'/);
  assert.match(page, /bookingVisible \|\| item\.kind !== 'booking'/);
  // SaaS wording from the shared label helpers, never hardcoded Booking.
  assert.match(page, /bookingRequestsLabel\(kind\)/);
  assert.match(page, /bookingRequestLabel\(kind\)/);
  assert.match(page, /Open demo request/);
  assert.doesNotMatch(page, /label: 'Bookings & orders'/);
  // Kind-aware stats: booking/demo count and orders count, each gated.
  assert.match(page, /bookingVisible\n\s+\? \[\{ value: String\(inbox\.counts\.booking/);
  assert.match(page, /orderVisible\n\s+\? \[\{ value: String\(inbox\.counts\.order/);
});

test('notifications: older items leave This week, filter-empty is honest', () => {
  const page = read('src/pages/admin/notifications/NotificationsPage.tsx');
  assert.match(page, /title: 'Older'/);
  assert.match(page, /ageMs < 7 \* 24 \* 60 \* 60 \* 1000\) return 'week'/);
  assert.match(page, /return 'older'/);
  // Empty filter with items still waiting is not "All caught up".
  assert.match(page, /filter !== 'all' && visibleItems\.length > 0/);
  assert.match(page, /Nothing under \$\{activeFilterLabel\}/);
  assert.match(page, /Show all/);
  assert.match(page, /title="All caught up"/);
});

test('visitor detail: one intent, one stage, honest consent, RTL back', () => {
  const page = read('src/pages/admin/visitors/VisitorDetailPage.tsx');
  assert.match(page, /label=\{intentLabel\(kind\)\}/);
  assert.doesNotMatch(page, /label="Buying intent"/);
  assert.doesNotMatch(page, />Buying intent</);
  assert.doesNotMatch(page, />Stage</);
  // Stage renders once (stat card), not again in the signals panel.
  assert.equal(page.match(/funnelLabel\(data\.funnelStage, kind\)/g)?.length, 1);
  // No consent field on the session record: no green invented chip.
  assert.doesNotMatch(page, /Consent-based tracking/);
  assert.match(page, /Not recorded for this session/);
  // Signals are other real session facts.
  assert.match(page, /Topics discussed/);
  assert.match(page, /Concerns raised/);
  assert.match(page, /detailRows\(data\.qualificationState\)/);
  assert.match(page, /ArrowLeft className="size-4 rtl:-scale-x-100"/);
});

test('crm: add-contact reason visible, empty nouns per kind', () => {
  const page = read('src/pages/admin/leads/LeadInboxPage.tsx');
  // Reason is rendered text beside the disabled button, not title-only.
  assert.match(page, /max-w-64 text-xs text-white\/70">\n\s+Adding contacts manually is not connected yet/);
  assert.match(page, /isStore \? 'No customers yet' : 'No leads yet'/);
  assert.match(page, /peopleLabel=\{isStore \? 'customers' : 'leads'\}/);
  // Booking empty names only its own kind's noun.
  assert.match(page, /'Booking requests from your website chat/);
  assert.match(page, /'Demo requests from your website chat/);
  assert.doesNotMatch(page, /Appointment, table, viewing and counselling/);
  const board = read('src/pages/admin/leads/crm-board.tsx');
  assert.match(board, /peopleLabel = 'leads'/);
  assert.match(board, /No \{peopleLabel\} here/);
  assert.doesNotMatch(board, /No leads here/);
});

test('knowledge unanswered is count + link only', () => {
  const page = read('src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(page, /navigate\('\/dashboard\/unanswered'\)/);
  assert.match(page, /Open unanswered questions/);
  assert.match(page, /unanswered question\{gaps\.length === 1/);
  assert.doesNotMatch(page, /gapGroups\.map/);
  assert.doesNotMatch(page, /KbGapConvertModal|setConvertGap/);
});

test('insights, citations, billing numeric columns are RTL-safe', () => {
  for (const file of [
    'src/pages/admin/insights/InsightsDashboard.tsx',
    'src/pages/admin/citations/CitationDashboard.tsx',
    'src/pages/admin/billing/BillingDashboard.tsx',
  ]) {
    const page = read(file);
    assert.doesNotMatch(page, /text-right/, file);
    assert.match(page, /text-end/, file);
  }
});
