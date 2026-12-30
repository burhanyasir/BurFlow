// Run: node --test tests/fasttrack-dashboard-dec30.test.ts (from frontend/)
// Fast-track 2026-12-30: dashboard tabs must never read empty when the
// truth is "no access" / "load failed" / "wrong workspace", and the
// daily visitor chart must name the month across a boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitorDailyChart } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('daily chart labels name the month at start and month change', () => {
  const chart = visitorDailyChart([
    { date: '2026-12-30', sessions: 1, pageViews: 2 },
    { date: '2026-12-31', sessions: 2, pageViews: 3 },
    { date: '2027-01-01', sessions: 3, pageViews: 4 },
    { date: '2027-01-02', sessions: 4, pageViews: 5 },
  ]);
  assert.deepEqual(chart?.days.map((d: any) => d.label), ['30 Dec', '31', '1 Jan', '2']);
});

test('knowledge page: non-manager gets honest who-can panel, not empty state', () => {
  const page = read('../src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(page, /managed by a workspace owner or admin/);
  assert.match(page, /!canManage && \(/);
});

test('lead inbox: reminders load failure is shown, not silently empty', () => {
  const page = read('../src/pages/admin/leads/LeadInboxPage.tsx');
  assert.match(page, /remindersError/);
  assert.match(page, /Reminders could not be loaded/);
});

test('google login picks the token workspace, not tenants[0]', () => {
  const ctx = read('../src/lib/auth-context.tsx');
  const google = ctx.slice(ctx.indexOf('completeGoogleLogin'));
  assert.match(google, /currentTenantId \|\| decodeTokenClaim\(token, 'tenantId'\)/);
});
