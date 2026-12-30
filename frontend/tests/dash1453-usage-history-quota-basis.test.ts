// Run: node --test tests/dash1453-usage-history-quota-basis.test.ts (from frontend/)
//
// dash1453 — Insights "Usage history" rendered every past month
// against the tenant's current plan limit ("Over limit" / "Within
// limit" / "% of monthly limit"), but the limit in force in a past
// month is recorded nowhere. The page must only show quota, percent
// and status for the current period the payload names, and say why
// past months show conversations only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { usageHistoryQuotaView } from '../src/lib/visitor-insights-core.ts';

const page = readFileSync(
  new URL('../src/pages/admin/insights/InsightsDashboard.tsx', import.meta.url),
  'utf8',
);

test('current period keeps quota, percent and status', () => {
  assert.deepEqual(
    usageHistoryQuotaView(
      { month: '2026-12', conversations: 500, quota: 10000, percent: 5 },
      '2026-12',
    ),
    {
      quotaLabel: '10,000',
      percentLabel: '5.0%',
      statusLabel: 'Within limit',
      statusTone: 'success',
    },
  );
  assert.equal(
    usageHistoryQuotaView(
      { month: '2026-12', conversations: 12000, quota: 10000, percent: 120 },
      '2026-12',
    ).statusLabel,
    'Over limit',
  );
});

test('past month shows no quota/percent/status even if payload carries them', () => {
  // Legacy payload shape: today's quota stamped on a past month.
  assert.deepEqual(
    usageHistoryQuotaView(
      { month: '2026-10', conversations: 150, quota: 10000, percent: 1.5 },
      '2026-12',
    ),
    { quotaLabel: null, percentLabel: null, statusLabel: null, statusTone: null },
  );
  // New payload shape: explicit nulls.
  assert.deepEqual(
    usageHistoryQuotaView(
      { month: '2026-10', conversations: 150, quota: null, percent: null },
      '2026-12',
    ),
    { quotaLabel: null, percentLabel: null, statusLabel: null, statusTone: null },
  );
});

test('legacy payload without currentPeriod invents no quota basis', () => {
  assert.deepEqual(
    usageHistoryQuotaView(
      { month: '2026-12', conversations: 500, quota: 10000, percent: 5 },
      undefined,
    ),
    { quotaLabel: null, percentLabel: null, statusLabel: null, statusTone: null },
  );
});

test('corrupt current-period quota/percent render nothing, not NaN%', () => {
  for (const item of [
    { month: '2026-12', conversations: 5, quota: 0, percent: 0 },
    { month: '2026-12', conversations: 5, quota: Number.NaN, percent: 5 },
    { month: '2026-12', conversations: 5, quota: 10000, percent: null },
    { month: '2026-12', conversations: 5, quota: null, percent: 5 },
  ]) {
    assert.deepEqual(usageHistoryQuotaView(item as any, '2026-12'), {
      quotaLabel: null, percentLabel: null, statusLabel: null, statusTone: null,
    });
  }
});

test('Insights page wires the helper and discloses the basis', () => {
  assert.match(page, /usageHistoryQuotaView\(item, historyCurrentPeriod\)/);
  assert.match(page, /historyBody\.currentPeriod/);
  assert.match(page, /limit in force in earlier months isn(&apos;|')t recorded/);
});
