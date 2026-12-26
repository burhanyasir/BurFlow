// Run: node --test tests/dash0632-onboarding-role-gate.test.ts (from frontend/)
// Every write in the onboarding wizard is owner/admin server-side
// (PUT /tenants/:id DB-role owner/admin; knowledge upload/faq/crawl
// adminOrOwner; widget token/config/verify-install ['admin','owner'];
// PUT /onboarding/progress + complete/skip-step + seed-demo-data
// adminGate), but /dashboard/onboarding is ProtectedRoute for every
// role and the page had no role gate. A viewer/support_agent member
// therefore walked the whole wizard into generic 403 failures — and
// worse, the tenants list is findByOwner (empty for an invited
// member), so Step 2 Continue fell into createWorkspace and minted a
// brand-new workspace they own, swapping their session token away
// from the workspace they were invited to. Mirror the gate
// frontend-side (same pattern as dash0232/dash0353/dash0432):
// non-admin roles get an honest who-can panel and never restore/run
// the wizard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canRunOnboarding } from '../src/lib/owner-powers-core.ts';

test('canRunOnboarding mirrors server onboarding admin/owner gates exactly', () => {
  assert.equal(canRunOnboarding('owner'), true);
  assert.equal(canRunOnboarding('admin'), true);
  assert.equal(canRunOnboarding('support_agent'), false);
  assert.equal(canRunOnboarding('viewer'), false);
  assert.equal(canRunOnboarding(undefined), false);
  assert.equal(canRunOnboarding(null), false);
  assert.equal(canRunOnboarding('member'), false);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('OnboardingPage gates restore and shows who-can panel to non-admin roles', () => {
  const src = read('../src/pages/admin/onboarding/OnboardingPage.tsx');
  assert.match(src, /canRunOnboarding\(user\?\.role\)/);
  // restoreWorkspace must not run when gated: it is what leaves an
  // invited member tenant-less and headed for createWorkspace.
  assert.match(src, /isAuthenticated && canRun/);
  assert.match(src, /!authLoading && !canRun/);
  assert.match(src, /Owners and admins only/);
});

test('onboarding gate is separate from widget/workspace/visitor gates', () => {
  const src = read('../src/lib/owner-powers-core.ts');
  assert.match(src, /export function canRunOnboarding/);
  assert.match(src, /export function canManageWidgetConfig/);
  assert.match(src, /export function canManageWorkspaceConfig/);
  assert.match(src, /export function canViewVisitorFunnel/);
});
