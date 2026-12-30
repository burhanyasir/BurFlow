// Run: node --test tests/dash1153-dec29-insights-usage-history.test.ts (from frontend/)
//
// dash1153-dec29 — Insights "Usage history" silently capped at the
// newest 12 months. dash1353 shipped the month total on billing +
// owner surfaces, but GET /admin/usage/history (Insights' source)
// still returned a bare capped array and the page rendered it as
// the complete history. The route now ships totalMonths beside the
// rows; the page must parse it (legacy bare array tolerated, no
// total invented) and render the shared coverage note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { usageHistoryCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('insights page wires shipped totalMonths into the shared note', () => {
  const page = read('../src/pages/admin/insights/InsightsDashboard.tsx');
  assert.match(page, /historyTotalMonths/);
  assert.match(page, /usageHistoryCoverageNote\(history\.length, historyTotalMonths\)/);
  // Legacy bare-array payload: rows render, total stays undefined.
  assert.match(page, /Array\.isArray\(historyBody\)/);
});

test('note names the cut exactly and stays silent when complete', () => {
  assert.equal(
    usageHistoryCoverageNote(12, 30),
    'Showing the newest 12 of 30 months. Older months are not shown.',
  );
  assert.equal(usageHistoryCoverageNote(12, 12), null);
  assert.equal(usageHistoryCoverageNote(12, undefined), null);
});
