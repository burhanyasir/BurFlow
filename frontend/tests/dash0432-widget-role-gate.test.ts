// Run: node --test tests/dash0432-widget-role-gate.test.ts (from frontend/)
// Every power on /dashboard/widget is owner/admin server-side
// (routes/widget.ts: POST /token, GET /owner-config, PUT/PATCH /config,
// POST /verify-install all check ['admin','owner'] via effectiveRole),
// but the route is ProtectedRoute for every role and the page had no
// role gate. A viewer/support_agent member therefore got either a
// misleading "Set up your business first" empty state (tenants list is
// findByOwner, empty for an invited member) or, when a tenant resolved,
// permanent "couldn't load" panels whose Retry always 403s, plus dead
// Save / Save domains / Pause chat buttons. Mirror the gate frontend-side
// (same pattern as dash0232 knowledge/data-sources, dash0353 visitor
// funnel): non-admin roles get an honest who-can panel and never fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canManageWidgetConfig } from '../src/lib/owner-powers-core.ts';

test('canManageWidgetConfig mirrors server widget admin/owner gate exactly', () => {
  assert.equal(canManageWidgetConfig('owner'), true);
  assert.equal(canManageWidgetConfig('admin'), true);
  assert.equal(canManageWidgetConfig('support_agent'), false);
  assert.equal(canManageWidgetConfig('viewer'), false);
  assert.equal(canManageWidgetConfig(undefined), false);
  assert.equal(canManageWidgetConfig(null), false);
  assert.equal(canManageWidgetConfig('member'), false);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('WidgetDashboard gates loads and shows who-can panel to non-admin roles', () => {
  const src = read('../src/pages/admin/widget/WidgetDashboard.tsx');
  assert.match(src, /canManageWidgetConfig\(user\?\.role\)/);
  // loadConfig must skip the admin-only token/config fetch when gated,
  // so no fake load-failure / dead Retry is ever produced.
  assert.match(src, /if \(!canManage\) return;/);
  assert.match(src, /!authLoading && !canManage/);
  assert.match(src, /Owners and admins only/);
});

test('widget gate is separate from workspace-config and visitor gates', () => {
  const src = read('../src/lib/owner-powers-core.ts');
  assert.match(src, /export function canManageWidgetConfig/);
  assert.match(src, /export function canManageWorkspaceConfig/);
  assert.match(src, /export function canViewVisitorFunnel/);
});
