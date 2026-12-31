// Run: node --test tests/dash-0632-settings-no-workspace.test.ts (from frontend/)
//
// 06:32 PKT 2026-12-31: when auth finished with no tenant linked
// (refresh found no workspace), Workspace/Branding/Notifications
// cleared their skeleton and rendered empty EDITABLE forms; Save
// silently no-oped. That reads as "settings load fail / data lost".
// The sections must wait for auth, then show an honest no-workspace
// error instead of defaults.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tenantSectionLoadGate } from '../src/lib/settings-tenant-core.ts';

const page = readFileSync(
  new URL('../src/pages/admin/settings/SettingsPage.tsx', import.meta.url),
  'utf8',
);

test('gate waits for auth, flags missing workspace, else loads', () => {
  assert.equal(tenantSectionLoadGate(true, undefined), 'wait-auth');
  assert.equal(tenantSectionLoadGate(true, 't1'), 'wait-auth');
  assert.equal(tenantSectionLoadGate(false, undefined), 'no-workspace');
  assert.equal(tenantSectionLoadGate(false, ''), 'no-workspace');
  assert.equal(tenantSectionLoadGate(false, null), 'no-workspace');
  assert.equal(tenantSectionLoadGate(false, 't1'), 'load');
});

test('all three tenant sections use the gate, none clears loading on missing tenant', () => {
  assert.equal(page.match(/tenantSectionLoadGate\(authLoading, tenant\?\.id\)/g)?.length, 3);
  assert.doesNotMatch(page, /if \(!tenant\?\.id\) \{ setLoading\(false\); return; \}/);
  assert.match(page, /'no-workspace'/);
  // Honest copy + a recovery action that can actually change state.
  assert.match(page, /No workspace is linked/);
  assert.match(page, /window\.location\.reload\(\)/);
});
