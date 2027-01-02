// Run: node --test tests/dashboard1153-settings-load-layout.test.ts (from frontend/)
//
// dashboard1153 live signed-in visual: Settings > "Your business"
// showed "Couldn't load your business details" + generic
// loading-error + Retry while the dashboard shell loaded; the top
// "Search chats" box was clipped at its top edge; settings tabs
// overflowed into a horizontal scrollbar with Danger Zone cut off.
//
// Root-cause class proven in the backend suite
// (dashboard1153-settings-tenant-load.test.ts): normal owner/admin
// loads return 200, but a dead/absent token tenant claim 404/400s
// in tenantGuard before the handler — kind 'other', Retry forever,
// no recovery (switch-workspace is behind the same guard, no
// refresh token stored). /auth/me already reports that state as
// currentTenantId=null; the frontend now re-scopes the session to
// the displayed workspace via POST /auth/rescope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rescopeTargetTenantId } from '../src/lib/auth-rescope-core.ts';

const settings = readFileSync(
  new URL('../src/pages/admin/settings/SettingsPage.tsx', import.meta.url), 'utf8');
const shell = readFileSync(
  new URL('../src/components/dash/shell.tsx', import.meta.url), 'utf8');
const authContext = readFileSync(
  new URL('../src/lib/auth-context.tsx', import.meta.url), 'utf8');
const authClient = readFileSync(
  new URL('../src/lib/auth-client.ts', import.meta.url), 'utf8');

test('rescope only when the claim is dead/absent and a workspace exists', () => {
  const tenants = [{ id: 'tenant-a' }, { id: 'tenant-b' }];
  assert.equal(rescopeTargetTenantId(null, tenants), 'tenant-a');
  assert.equal(rescopeTargetTenantId(undefined, tenants), 'tenant-a');
  assert.equal(rescopeTargetTenantId('', tenants), 'tenant-a');
  // Healthy claim: never rescope, even if it is not tenants[0].
  assert.equal(rescopeTargetTenantId('tenant-b', tenants), null);
  // No workspace to scope to: honest no-workspace state stays.
  assert.equal(rescopeTargetTenantId(null, []), null);
  assert.equal(rescopeTargetTenantId(null, null), null);
  assert.equal(rescopeTargetTenantId(null, [{ id: '' }, { id: 'tenant-c' }]), 'tenant-c');
});

test('refreshUser re-scopes a dead-claim session before displaying a workspace', () => {
  assert.match(authClient, /rescope\(tenantId: string\)/);
  assert.match(authClient, /'\/auth\/rescope'/);
  assert.match(authContext, /rescopeTargetTenantId\(/);
  assert.match(authContext, /authClient\.rescope\(rescopeTarget\)/);
  assert.match(authContext, /storage\.setAuthSession\(scoped\.token, user, tenant\)/);
});

test('settings tenant fetch encodes the id in the path', () => {
  assert.match(settings, /apiClient\.get<\{ tenant: TenantRecord \}>\(`\/tenants\/\$\{encodeURIComponent\(tenantId\)\}`\)/);
  assert.match(settings, /apiClient\.put\(`\/tenants\/\$\{encodeURIComponent\(tenantId\)\}`/);
});

test('settings tabs wrap — Danger Zone is never cut off behind a scrollbar', () => {
  assert.doesNotMatch(settings, /overflow-x-auto mb-8/);
  assert.doesNotMatch(settings, /min-w-max border-b/);
  assert.match(settings, /flex flex-wrap gap-x-1 gap-y-1 border-b border-hairline/);
  assert.match(settings, /role="tablist" aria-label="Settings sections"/);
});

test('dashboard header cannot clip the search box at its top edge', () => {
  assert.doesNotMatch(shell, /flex h-14 items-center/);
  assert.match(shell, /flex min-h-14 items-center gap-2[^"]*py-2/);
  assert.match(shell, /sm:min-h-16/);
  assert.match(shell, /relative ms-auto hidden w-full min-w-0 max-w-sm shrink sm:block/);
});
