// Run: node --test tests/dash1032-conversation-scan-coverage.test.ts (from frontend/)
//
// dash1032 — conversation-scan 5,000 coverage honesty. The backend
// scans the newest 5,000 chats for analytics/insights aggregates
// (conversation-scan.ts) and ships scannedConversations /
// totalConversations / sampled / truncated. Only the Results page
// rendered that; Home ("Chats that became leads" rate + stage
// funnel) and Executive overview (qualification/confidence/handoff/
// lead-score KPIs) showed the same capped aggregates as exact, and
// Insights/Usage bannered a vague "newest chats only" with no
// scanned-of-total even though the API ships both numbers. The
// Results banner also printed blank numbers ("newest  of  chats")
// on a legacy payload with the flag but no counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conversationScanCoverageNote } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('exact scanned/total: note names newest N of M', () => {
  assert.equal(
    conversationScanCoverageNote(
      { scannedConversations: 5000, totalConversations: 12345, sampled: true, truncated: true },
      'Chat-quality numbers below',
    ),
    'Chat-quality numbers below cover your newest 5,000 of 12,345 chats only — older chats are not included, so the numbers are not full totals.',
  );
});

test('numbers alone prove the cut even without flags (legacy payload)', () => {
  assert.equal(
    conversationScanCoverageNote(
      { scannedConversations: 5000, totalConversations: 5001 },
      'Notes and trends below',
    ),
    'Notes and trends below cover your newest 5,000 of 5,001 chats only — older chats are not included, so the numbers are not full totals.',
  );
});

test('flag without usable numbers: honest note, never blank/invented counts', () => {
  const vague =
    'Chat numbers on this page cover your newest chats only — older chats are not included, so the numbers are not full totals.';
  assert.equal(conversationScanCoverageNote({ truncated: true }, 'Chat numbers on this page'), vague);
  assert.equal(conversationScanCoverageNote({ sampled: true }, 'Chat numbers on this page'), vague);
  // Corrupt numbers (scanned past total, negatives, NaN) never print.
  assert.equal(
    conversationScanCoverageNote(
      { truncated: true, scannedConversations: 9000, totalConversations: 5000 },
      'Chat numbers on this page',
    ),
    vague,
  );
  assert.equal(
    conversationScanCoverageNote(
      { truncated: true, scannedConversations: Number.NaN, totalConversations: -3 },
      'Chat numbers on this page',
    ),
    vague,
  );
});

test('complete scan stays silent', () => {
  assert.equal(
    conversationScanCoverageNote(
      { scannedConversations: 320, totalConversations: 320, sampled: false, truncated: false },
      'Chat numbers on this page',
    ),
    null,
  );
  // Exactly at the 5,000 bound with nothing cut is complete.
  assert.equal(
    conversationScanCoverageNote(
      { scannedConversations: 5000, totalConversations: 5000, sampled: false, truncated: false },
      'Chat numbers on this page',
    ),
    null,
  );
  assert.equal(conversationScanCoverageNote(null, 'Chat numbers on this page'), null);
  assert.equal(conversationScanCoverageNote(undefined, 'Chat numbers on this page'), null);
  assert.equal(conversationScanCoverageNote({}, 'Chat numbers on this page'), null);
});

test('every analytics/insights surface renders the shared note', () => {
  const results = read('../src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(results, /conversationScanCoverageNote\(data, 'Chat-quality numbers below'\)/);
  // The blank-number inline banner is gone.
  assert.doesNotMatch(results, /newest \{data\.scannedConversations/);

  const home = read('../src/pages/admin/dashboard/DashboardPage.tsx');
  assert.match(home, /conversationScanCoverageNote\(analyticsData, 'Chat numbers on this page'\)/);

  const exec = read('../src/pages/admin/dashboard/ExecutiveDashboard.tsx');
  assert.match(exec, /conversationScanCoverageNote\(analyticsData, 'Chat numbers on this page'\)/);

  const insights = read('../src/pages/admin/insights/InsightsDashboard.tsx');
  assert.match(insights, /conversationScanCoverageNote\(scanCoverage, 'Notes and trends below'\)/);
  // Scanned/total are captured from the API, not just the boolean.
  assert.match(insights, /scannedConversations/);
  assert.match(insights, /totalConversations/);
});
