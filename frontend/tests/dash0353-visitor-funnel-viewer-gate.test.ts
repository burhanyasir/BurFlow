// Run: node --test tests/dash0353-visitor-funnel-viewer-gate.test.ts (from frontend/)
// GET /api/analytics/visitor-funnel is staffOrAbove server-side
// (routes/analytics.ts, security7: revenue totals ride the payload),
// but Home/Results/Executive rendered VisitorInsights for every
// signed-in role. A viewer member therefore got a permanent
// "could not be loaded" panel with a Retry button that always 403s,
// and the parent pages' visitor.error blocked their empty states.
// The frontend must mirror the gate (same pattern as dash0232
// knowledge/data-sources): staff roles fetch, viewer never does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canViewVisitorFunnel } from '../src/lib/owner-powers-core.ts';

test('canViewVisitorFunnel mirrors server STAFF_OR_ABOVE exactly', () => {
  assert.equal(canViewVisitorFunnel('owner'), true);
  assert.equal(canViewVisitorFunnel('admin'), true);
  assert.equal(canViewVisitorFunnel('support_agent'), true);
  assert.equal(canViewVisitorFunnel('viewer'), false);
  assert.equal(canViewVisitorFunnel(undefined), false);
  assert.equal(canViewVisitorFunnel(null), false);
  assert.equal(canViewVisitorFunnel('member'), false);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('VisitorInsights gates the fetch and shows no dead Retry to viewer', () => {
  const src = read('../src/components/dash/VisitorInsights.tsx');
  assert.match(src, /canViewVisitorFunnel\(user\?\.role\)/);
  assert.match(src, /useVisitorFunnel\(windowDays, true, canView\)/);
  assert.match(src, /if \(!canView\)/);
});

test('parent pages pass the same gate so visitor.error cannot stick', () => {
  for (const p of [
    '../src/pages/admin/dashboard/DashboardPage.tsx',
    '../src/pages/admin/analytics/AnalyticsDashboard.tsx',
    '../src/pages/admin/dashboard/ExecutiveDashboard.tsx',
  ]) {
    const src = read(p);
    assert.match(src, /canViewVisitorFunnel\(user\?\.role\)/, p);
    assert.match(src, /useVisitorFunnel\((?:7|30|visitorDays), true, canViewVisitor\)/, p);
  }
});

test('useVisitorFunnel disabled mode never fetches and never errors', () => {
  const src = read('../src/hooks/useConversationIntelligence.ts');
  assert.match(src, /useVisitorFunnel\(days = 30, compare = false, enabled = true\)/);
  assert.match(src, /if \(!enabled\)/);
});
