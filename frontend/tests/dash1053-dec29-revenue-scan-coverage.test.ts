// Run: node --test tests/dash1053-dec29-revenue-scan-coverage.test.ts (from frontend/)
//
// dash1053-dec29 — Results leads/revenue tiles read exact past the
// revenue-attribution lead cap. GET /leads/revenue-attribution loads
// only the newest 10,000 leads (searchLeads created_at DESC, CAP in
// routes/leads.ts) and ships truncated=true past it, but the page
// rendered that flag only under "Where recorded sales came from" —
// a section that renders only when a loaded lead already has a
// recorded deal. A tenant past 10k leads with no deal in the newest
// 10k saw "10,000" leads and "None recorded yet" as exact totals,
// with older leads/deals silently excluded. Ship scanned/total
// leads and name the cut above the tiles (conversation-scan parity),
// floor-mark the capped tiles, and never claim none-recorded from a
// partial scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { revenueScanCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('cut scan: exact newest-N-of-M from shipped counts', () => {
  assert.equal(
    revenueScanCoverageNote({ truncated: true, scannedLeads: 10000, totalLeads: 25001 }),
    'Lead and recorded-revenue numbers below cover your newest 10,000 of 25,001 leads only — older leads are not included, so they may be lower than the real totals.',
  );
  // Counts alone prove the cut even if a legacy flag is missing.
  assert.match(
    revenueScanCoverageNote({ scannedLeads: 10000, totalLeads: 10001 }) ?? '',
    /newest 10,000 of 10,001 leads/,
  );
});

test('legacy truncated flag without counts: honest, no invented numbers', () => {
  assert.equal(
    revenueScanCoverageNote({ truncated: true }),
    'Lead and recorded-revenue numbers below cover your newest leads only — older leads are not included, so they may be lower than the real totals.',
  );
  // Corrupt counts fall back to the flag wording, never print them.
  assert.equal(
    revenueScanCoverageNote({ truncated: true, scannedLeads: 10000, totalLeads: 5 }),
    'Lead and recorded-revenue numbers below cover your newest leads only — older leads are not included, so they may be lower than the real totals.',
  );
});

test('complete or absent payload: silent', () => {
  assert.equal(revenueScanCoverageNote({ truncated: false, scannedLeads: 10000, totalLeads: 10000 }), null);
  assert.equal(revenueScanCoverageNote({ truncated: false, scannedLeads: 42, totalLeads: 42 }), null);
  assert.equal(revenueScanCoverageNote({}), null);
  assert.equal(revenueScanCoverageNote(null), null);
  assert.equal(revenueScanCoverageNote(undefined), null);
});

test('Results page wires the note above the tiles and floors capped values', () => {
  const page = read('../src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(page, /revenueScanCoverageNote\(revenue\)/);
  assert.match(page, /scannedLeads/);
  assert.match(page, /totalLeads/);
  // Capped leads/revenue values carry the floor marker.
  assert.match(page, /revenue\.truncated \? '\+' : ''/);
  // "None recorded yet" must not be claimed from a partial scan.
  assert.match(page, /None recorded in the newest leads loaded/);
  // The old bottom-only disclosure is gone (note now sits with tiles).
  assert.doesNotMatch(page, /Based on the most recent leads loaded/);
});

test('backend ships scanned/total leads beside truncated', () => {
  const svc = read('../../engine/packages/saas-api/src/services/revenue-attribution.ts');
  assert.match(svc, /scannedLeads/);
  assert.match(svc, /totalLeads/);
  const route = read('../../engine/packages/saas-api/src/routes/leads.ts');
  assert.match(route, /scannedLeads: leads\.length, totalLeads: total/);
});
