// groupE jan2: auth surfaces (login/signup/forgot/reset/verify via
// AuthLayout, accept-invite standalone) sat outside .dash-main, so
// the dashboard mobile layer never covered them — 14px inputs
// auto-zoom iOS Safari on focus, 40px fields and bare icon buttons
// are under the 44px tap target. Source-wiring evidence only; real
// phone login remains Burhan/VM proof, not claimed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'src/styles/dashboard.css'), 'utf8');
const layout = readFileSync(join(here, '..', 'src/pages/auth/AuthLayout.tsx'), 'utf8');
const invite = readFileSync(join(here, '..', 'src/pages/auth/AcceptInvitePage.tsx'), 'utf8');
const settings = readFileSync(join(here, '..', 'src/pages/admin/settings/SettingsPage.tsx'), 'utf8');

test('auth shell class on AuthLayout + accept-invite', () => {
  assert.match(layout, /auth-shell flex min-h-dvh/);
  // Accept-invite no longer hand-rolls its shell: it renders inside
  // AuthLayout, so the auth-shell mobile layer covers it too.
  assert.match(invite, /import \{ AuthLayout[^}]*\} from '\.\/AuthLayout'/);
  assert.match(invite, /<AuthLayout\b/);
});

test('mobile auth layer: 16px inputs (no iOS zoom), 44px targets', () => {
  const block = css.slice(css.indexOf('Auth mobile'));
  assert.match(block, /@media \(max-width: 767px\)/);
  assert.match(block, /\.auth-shell input[\s\S]{0,200}font-size: 16px/);
  assert.match(block, /\.auth-shell button \{[^}]*min-height: 2\.75rem/);
  assert.match(block, /\.auth-shell a \{[^}]*min-height: 2\.75rem/);
});

test('danger-zone workspace delete URL-encodes the tenant id', () => {
  assert.match(settings, /apiClient\.delete\(`\/tenants\/\$\{encodeURIComponent\(tenant\.id\)\}`/);
});
