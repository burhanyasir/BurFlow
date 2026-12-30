// Run: node --test tests/dash1253-dec29-manual-billing-tenant-coverage.test.ts (from frontend/)
//
// dash1253-dec29 — Manual Billing silently capped at the newest 100
// businesses. GET /owner/tenants caps limit at 100 (newest first) and
// ships the full total, and its ?search= scans every tenant
// server-side (dash1753) — but AdminManualBilling dropped the total
// and searched only the loaded 100 in the browser. Past 100
// businesses an older customer was unreachable for a manual plan
// change, and searching for them falsely read "No tenants match your
// search". The page must search server-side, keep the shipped total,
// and name the cut when more businesses match than are shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manualBillingTenantCoverageNote } from '../src/lib/owner-powers-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('note names the newest-100 cut and how to reach older businesses', () => {
  assert.equal(
    manualBillingTenantCoverageNote(100, 250, false),
    'Showing the newest 100 of 250 businesses — search by name, email, or tenant ID to reach an older business.',
  );
});

test('note names a search cut without claiming the list is complete', () => {
  assert.equal(
    manualBillingTenantCoverageNote(100, 130, true),
    'Showing 100 of 130 matching businesses — narrow the search to see the rest.',
  );
});

test('note stays silent when complete and invents nothing on legacy/corrupt totals', () => {
  assert.equal(manualBillingTenantCoverageNote(40, 40, false), null);
  assert.equal(manualBillingTenantCoverageNote(40, 12, false), null);
  assert.equal(manualBillingTenantCoverageNote(40, undefined, false), null);
  assert.equal(manualBillingTenantCoverageNote(40, null, true), null);
  assert.equal(manualBillingTenantCoverageNote(40, Number.NaN, false), null);
  assert.equal(manualBillingTenantCoverageNote(0, 250, false), null);
});

test('manual billing searches server-side and keeps the shipped total', () => {
  const page = read('../src/pages/admin/billing/AdminManualBilling.tsx');
  // Search goes to the endpoint that scans every tenant, encoded.
  assert.match(page, /\/tenants\?limit=100\$\{term \? `&search=\$\{encodeURIComponent\(term\)\}` : ''\}/);
  // The shipped total is kept, not dropped, and drives the note.
  assert.match(page, /setTenantsTotal\(typeof res\.total === 'number' \? res\.total : null\)/);
  assert.match(page, /manualBillingTenantCoverageNote\(tenants\.length, tenantsTotal, Boolean\(appliedSearch\)\)/);
  // No browser-only filtering over the capped page remains.
  assert.doesNotMatch(page, /tenants\.filter\(/);
});
