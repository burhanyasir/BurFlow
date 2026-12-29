// Run: node --test tests/dash2053-proactive-visitor-labels.test.ts   (from frontend/)
// dash2053: "Visitors who opened/dismissed it" carried raw prompt
// event counts (one visitor, three prompts = three "visitors").
// With the server's distinct-session counts the visitor rows show
// distinct visitors and visitor rates; a legacy payload without
// them must label the event counts as prompts, never visitors.
// Second class: funnelPercent capped a recorded step past visits
// (15 bought, 10 visits) at a fabricated 100% — refuse the percent,
// keep the exact count, like every other dashboard percent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proactiveHelpSummary } from '../src/lib/visitor-insights-core.ts';
import { funnelPercent } from '../src/lib/business-kind-core.ts';

test('visitor rows show distinct visitors, not prompt events', () => {
  const s = proactiveHelpSummary(
    {
      shown: 5, clicked: 2, dismissed: 2, clickRatePct: 40, dismissRatePct: 40,
      shownSessions: 3, clickedSessions: 1, dismissedSessions: 1,
      clickVisitorRatePct: 33.3, dismissVisitorRatePct: 33.3,
    } as any,
    true,
  );
  assert.ok(s);
  assert.deepEqual(s.rows, [
    { label: 'Help prompts shown', value: 5, display: '5' },
    { label: 'Visitors who saw it', value: 3, display: '3' },
    { label: 'Visitors who opened it', value: 1, display: '1 · 33.3%' },
    { label: 'Visitors who dismissed it', value: 1, display: '1 · 33.3%' },
  ]);
});

test('legacy payload without distinct counts labels events as prompts', () => {
  const s = proactiveHelpSummary(
    { shown: 40, clicked: 6, dismissed: 10, clickRatePct: 15, dismissRatePct: 25 },
    true,
  );
  assert.ok(s);
  assert.deepEqual(s.rows, [
    { label: 'Help prompts shown', value: 40, display: '40' },
    { label: 'Help prompts opened', value: 6, display: '6 · 15%' },
    { label: 'Help prompts dismissed', value: 10, display: '10 · 25%' },
  ]);
});

test('unusable distinct counts never earn the visitors label', () => {
  // All-zero sessions beside real events = session hash missing on
  // stored rows; distinct visitors are unknown, not zero.
  const zero = proactiveHelpSummary(
    {
      shown: 4, clicked: 1, dismissed: 1, clickRatePct: 25, dismissRatePct: 25,
      shownSessions: 0, clickedSessions: 0, dismissedSessions: 0,
      clickVisitorRatePct: null, dismissVisitorRatePct: null,
    } as any,
    true,
  );
  assert.ok(zero);
  assert.equal(zero.rows[1].label, 'Help prompts opened');
  // Corrupt: more distinct visitors than events cannot be distinct.
  const corrupt = proactiveHelpSummary(
    {
      shown: 2, clicked: 1, dismissed: 0, clickRatePct: 50, dismissRatePct: 0,
      shownSessions: 9, clickedSessions: 1, dismissedSessions: 0,
      clickVisitorRatePct: 11.1, dismissVisitorRatePct: 0,
    } as any,
    true,
  );
  assert.ok(corrupt);
  assert.equal(corrupt.rows[1].label, 'Help prompts opened');
});

test('visitor rate refused past shown visitors keeps the exact count', () => {
  const s = proactiveHelpSummary(
    {
      shown: 1, clicked: 2, dismissed: 0, clickRatePct: null, dismissRatePct: 0,
      shownSessions: 1, clickedSessions: 2, dismissedSessions: 0,
      clickVisitorRatePct: null, dismissVisitorRatePct: 0,
    } as any,
    true,
  );
  assert.ok(s);
  assert.deepEqual(s.rows[2], { label: 'Visitors who opened it', value: 2, display: '2' });
});

test('funnelPercent refuses a step past visits instead of capping at 100%', () => {
  assert.equal(funnelPercent(15, 10), null); // 15 bought, 10 visits: not 100%
  assert.equal(funnelPercent(11, 10), null);
  assert.equal(funnelPercent(10, 10), 100);
  assert.equal(funnelPercent(1, 4), 25);
  assert.equal(funnelPercent(0, 10), 0);
  assert.equal(funnelPercent(-1, 10), null);
  assert.equal(funnelPercent(5, 0), null);
});
