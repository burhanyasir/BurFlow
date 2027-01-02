// Run: node --test tests/dash1453-dec29-owner-panel-tenant-search.test.ts (from frontend/)
//
// dash1453-dec29 — the main Owner panel loaded only the newest 100
// businesses (GET /owner/tenants?limit=100) and searched/filtered/
// sorted that page in the browser, even though the endpoint already
// scans every tenant server-side for ?search=/?plan=/?status=/?sort=
// (dash1753). Past 100 businesses an older customer was unreachable
// for plan override/extend/rename/delete here (Manual Billing got
// server search in dash1253-dec29, this panel did not), the Signups
// "Manage business" deep link landed on a false "No businesses match"
// for older tenants, and "Most conversations" ranked only the newest
// 100. The panel must query server-side and name the 100-row cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ownerTenantsQuery,
  ownerTenantListCoverageNote,
} from '../src/lib/owner-powers-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('query sends search/plan/status/sort to the server, encoded, defaults omitted', () => {
  assert.equal(ownerTenantsQuery({}), '/tenants?limit=100');
  assert.equal(
    ownerTenantsQuery({ search: '  wag breeze&co ', plan: 'advanced', status: 'past_due', sort: 'conversations' }),
    '/tenants?limit=100&search=wag%20breeze%26co&plan=advanced&status=past_due&sort=conversations',
  );
  // Default sort and blank filters stay off the wire (unfiltered fast path).
  assert.equal(ownerTenantsQuery({ search: '   ', plan: '', status: '', sort: 'newest' }), '/tenants?limit=100');
});

test('note names the cut: newest unfiltered, matching when filtered', () => {
  assert.equal(
    ownerTenantListCoverageNote(100, 250, false),
    'Showing the newest 100 of 250 businesses — search or filter to reach an older business.',
  );
  assert.equal(
    ownerTenantListCoverageNote(100, 130, true),
    'Showing 100 of 130 matching businesses — narrow the search or filters to see the rest.',
  );
});

test('note stays silent when complete and invents nothing on legacy/corrupt totals', () => {
  assert.equal(ownerTenantListCoverageNote(40, 40, false), null);
  assert.equal(ownerTenantListCoverageNote(40, 12, true), null);
  assert.equal(ownerTenantListCoverageNote(40, undefined, false), null);
  assert.equal(ownerTenantListCoverageNote(40, null, true), null);
  assert.equal(ownerTenantListCoverageNote(40, Number.NaN, false), null);
  assert.equal(ownerTenantListCoverageNote(0, 250, false), null);
});

test('owner business list queries server-side instead of filtering the loaded page', () => {
  // The ONE list is AdminCommandCentre since the duplicate
  // OwnerAdminPanel list was removed (2027-01-02); it must keep
  // querying the server (search/plan/status + server sorts) and
  // name the 100-row cut against the shipped total.
  const page = read('../src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(page, /ownerTenantsQuery\(\{/);
  assert.match(page, /search: search\.trim\(\), plan: planFilter, status: statusFilter/);
  // Cut named via the shared core note (exact shown-of-total,
  // filtered vs newest wording, silent on corrupt/absent total).
  assert.match(page, /ownerTenantListCoverageNote\(\s*rows\.length, total, Boolean\(search\.trim\(\) \|\| planFilter \|\| statusFilter\)/);
  assert.match(page, /\{tenantCoverageNote\}/);
  const panel = read('../src/pages/admin/owner/OwnerAdminPanel.tsx');
  // No second list / browser-only filter over the capped page remains.
  assert.doesNotMatch(panel, /const filteredTenants/);
  assert.doesNotMatch(panel, /owner-tenant-search/);
});
