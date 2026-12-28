// Run: node --test tests/dash1153-concern-list-coverage.test.ts (from frontend/)
//
// dash1153 — Results "concerns people raised" list silently capped.
// Backend ships top-5 objections (of 6 possible kinds) and the page
// sliced to 5 again under a heading that reads complete, with no
// total anywhere to disclose the cut. The page must render the shared
// visitorListCoverageNote from the shipped distinct total: exact
// "top 5 of 6" when cut, silent when complete, and never invent a
// total on a legacy payload that ships none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorListCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('cut concern list: exact top-N-of-M from shipped total', () => {
  assert.equal(
    visitorListCoverageNote(5, 5, 6, 'concerns'),
    'Showing the top 5 of 6 concerns.',
  );
});

test('complete or legacy payload: silent, no invented total', () => {
  assert.equal(visitorListCoverageNote(3, 3, 3, 'concerns'), null);
  assert.equal(visitorListCoverageNote(5, 5, undefined, 'concerns'), null);
  assert.equal(visitorListCoverageNote(0, 0, 0, 'concerns'), null);
});

test('Results page wires shipped totals into the shared note', () => {
  const page = read('../src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(page, /topObjectionsTotal/);
  assert.match(page, /topCtaClicksTotal/);
  assert.match(page, /visitorListCoverageNote\(/);
  assert.match(page, /topicRows\.note/);
});
