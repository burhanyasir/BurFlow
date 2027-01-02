// Run: node --test tests/team2-dash-0832.test.ts   (from frontend/)
//
// Team 2 2026-12-25 08:32 PKT — 06:32 Future plan slice: remaining owner
// surfaces OwnerAdminPanel / SignupDashboard / OwnerInbox filtered,
// paged-empty and per-type label audit. These are cross-business owner
// surfaces, so visitor wording must stay neutral (no store "customer"
// claim for clinic/SaaS visitors), a capped/truncated list must say so,
// and a failed or out-of-range page must never read as a true empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const admin = read('../src/pages/admin/owner/OwnerAdminPanel.tsx');
// Business list/detail moved to AdminCommandCentre 2027-01-02
// (duplicate OwnerAdminPanel list removed); pins follow the surface.
const centre = read('../src/pages/admin/owner/AdminCommandCentre.tsx');
const signups = read('../src/pages/admin/owner/SignupDashboard.tsx');
const inbox = read('../src/pages/admin/owner/OwnerInbox.tsx');

test('OwnerAdminPanel: 100-business cap is stated, total not ignored', () => {
  // /tenants?limit=100 returns total; ignoring it made search/filter
  // over the first 100 read as "no businesses match" for the rest.
  assert.match(centre, /setTotal\(/);
  assert.match(centre, /ownerTenantListCoverageNote\(\s*rows\.length, total,/);
  assert.match(centre, /tenantCoverageNote/);
  assert.doesNotMatch(admin, /Every business using BurFlow\./);
  assert.doesNotMatch(centre, /Every business using BurFlow\./);
});

test('OwnerAdminPanel: detail loading/error visible, not a dead skeleton', () => {
  // selectedTenantId was set only after the fetch, so the loading
  // skeleton could never render and a failed detail was toast-only.
  assert.match(centre, /setDetailId\(tenantId\);\s*\n\s*setDetailError\(null\);/);
  assert.match(centre, /detailError/);
  assert.match(centre, /This business could not be loaded/);
});

test('owner surfaces: visitor chats neutral, no customer-chat claim', () => {
  assert.doesNotMatch(admin, /customer chats/i);
  assert.match(admin, /visitor chats/);
  assert.doesNotMatch(inbox, /Customer chats/);
  assert.doesNotMatch(inbox, /No customer chats/);
  assert.match(inbox, /Visitor chats/);
  assert.match(inbox, /No visitor chats yet\./);
});

test('SignupDashboard: out-of-range page is not "no signups"', () => {
  assert.match(signups, /No signups on this page\./);
  assert.match(signups, /Go to the first page/);
  // 14-day chart must not silently vanish on a filtered/zero page.
  assert.match(signups, /\{!loading && !listError && \(/);
  assert.doesNotMatch(signups, /\{!listError && items\.length > 0 && \(/);
  // Fast typing must not let a stale search response overwrite a newer one.
  assert.match(signups, /signupsRequestSeq/);
});

test('OwnerInbox: failed list never claims empty, detail states honest', () => {
  assert.match(inbox, /failedLists/);
  assert.match(inbox, /could not be loaded — this is not an empty list/);
  assert.match(inbox, /messagesLoading/);
  assert.match(inbox, /Loading messages/);
  assert.match(inbox, /No messages in this conversation yet\./);
  // agent-conversations is capped at the 50 most recent, no total.
  assert.match(inbox, /Showing \{sortedConvs\.length\} of \{convsTotal\} visitor chats — the most recent first\./);
});

test('already-honest empties stay pinned', () => {
  assert.match(centre, /No businesses match what you picked\./);
  assert.match(admin, /Nobody is waiting for a plan decision\./);
  assert.match(admin, /No plan requests yet\./);
  assert.match(signups, /No signups match your search\./);
  assert.match(signups, /Missing numbers are shown as a dash, never as zero\./);
  assert.match(inbox, /All clear — nothing is waiting for you here\./);
  assert.match(inbox, /Lists shown may be incomplete/);
});
