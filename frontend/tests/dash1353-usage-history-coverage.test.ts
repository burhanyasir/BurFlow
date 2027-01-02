// Run: node --test tests/dash1353-usage-history-coverage.test.ts (from frontend/)
//
// dash1353 — monthly usage history silently capped at newest 12.
// UsageRepository.listByTenant defaults to limit 12 (period DESC) and
// both routes discarded its total, so a tenant past 12 months saw
// "Usage history" (billing) / "Messages used per month" (owner panel)
// reading as the complete history with older months silently gone.
// Ship the month total and render the shared coverage note: exact
// newest-N-of-M when cut, silent when complete, never invent a total
// on a legacy payload that ships none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { usageHistoryCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('cut history: exact newest-N-of-M from shipped total', () => {
  assert.equal(
    usageHistoryCoverageNote(12, 30),
    'Showing the newest 12 of 30 months. Older months are not shown.',
  );
});

test('complete, legacy or corrupt payload: silent, no invented total', () => {
  assert.equal(usageHistoryCoverageNote(12, 12), null);
  assert.equal(usageHistoryCoverageNote(3, 3), null);
  assert.equal(usageHistoryCoverageNote(12, undefined), null);
  assert.equal(usageHistoryCoverageNote(12, null), null);
  assert.equal(usageHistoryCoverageNote(0, 0), null);
  assert.equal(usageHistoryCoverageNote(12, 5), null);
  assert.equal(usageHistoryCoverageNote(12, 30.5), null);
});

test('billing + owner pages wire shipped totals into the shared note', () => {
  const billing = read('../src/pages/admin/billing/BillingDashboard.tsx');
  assert.match(billing, /usageTotalMonths/);
  assert.match(billing, /usageHistoryCoverageNote\(/);
  // Owner detail moved to AdminCommandCentre (duplicate list removed).
  const owner = read('../src/pages/admin/owner/AdminCommandCentre.tsx');
  assert.match(owner, /historyTotal/);
  assert.match(owner, /usageHistoryCoverageNote\(/);
});
