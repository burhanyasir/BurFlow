// Run: node --test tests/settings-tenant-load-dec30.test.ts (from frontend/)
//
// Slice B 2026-12-30: Settings showed "Failed to load your business
// details" + "Failed to load branding settings" toasts over an empty
// Appearance form, and no Arabic/Urdu/RTL selector was findable.
// The tenant-backed sections (Workspace/Branding/Notifications) were
// the only settings sections with no inline error/Retry — every other
// section (Team/API keys/Webhooks/Audit) already had one — and a
// transient cold-wake failure was never retried. Settings also
// offered a partial 8-language list with no RTL label while the chat
// editor offered all 26.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SETTINGS_LANGUAGE_OPTIONS, settingsLanguageChoice,
  tenantLoadErrorKind, isTransientTenantLoadError,
} from '../src/lib/settings-tenant-core.ts';

const page = readFileSync(
  new URL('../src/pages/admin/settings/SettingsPage.tsx', import.meta.url),
  'utf8',
);
const widgetPage = readFileSync(
  new URL('../src/pages/admin/widget/WidgetDashboard.tsx', import.meta.url),
  'utf8',
);

test('load errors classify access vs transient vs other', () => {
  assert.equal(tenantLoadErrorKind({ status: 403 }), 'access');
  assert.equal(tenantLoadErrorKind({ status: 401 }), 'access');
  assert.equal(tenantLoadErrorKind({ code: 'REQUEST_TIMEOUT' }), 'transient');
  assert.equal(tenantLoadErrorKind({ status: 503 }), 'transient');
  assert.equal(tenantLoadErrorKind({ status: 502 }), 'transient');
  assert.equal(tenantLoadErrorKind(new TypeError('Failed to fetch')), 'transient');
  assert.equal(tenantLoadErrorKind({ status: 500 }), 'other');
  assert.equal(tenantLoadErrorKind(new Error('boom')), 'other');
  assert.equal(isTransientTenantLoadError({ status: 403 }), false);
});

test('settings language list is all 26 locales, ar/ur RTL-labelled near the top', () => {
  // Auto ('en' stored) + 25 pinned locales; explicit English is the
  // Auto/English-fallback entry, so 26 options cover 26 locales.
  assert.equal(SETTINGS_LANGUAGE_OPTIONS.length, 26);
  assert.equal(SETTINGS_LANGUAGE_OPTIONS[0].value, 'en');
  assert.match(SETTINGS_LANGUAGE_OPTIONS[0].label, /Auto/);
  const ar = SETTINGS_LANGUAGE_OPTIONS.findIndex(o => o.value === 'ar');
  const ur = SETTINGS_LANGUAGE_OPTIONS.findIndex(o => o.value === 'ur');
  assert.ok(ar > 0 && ar <= 2, `ar near top, got index ${ar}`);
  assert.ok(ur > 0 && ur <= 3, `ur near top, got index ${ur}`);
  assert.match(SETTINGS_LANGUAGE_OPTIONS[ar].label, /Arabic.*RTL/);
  assert.match(SETTINGS_LANGUAGE_OPTIONS[ur].label, /Urdu.*RTL/);
  assert.equal(settingsLanguageChoice('ur'), 'ur');
  assert.equal(settingsLanguageChoice('ja'), 'en');
  assert.equal(settingsLanguageChoice(undefined), 'en');
});

test('tenant sections render inline error + Retry, never an empty form', () => {
  assert.match(page, /function TenantLoadError/);
  assert.match(page, /Couldn't load your business details/);
  assert.match(page, /Couldn't load your appearance settings/);
  assert.match(page, /Couldn't load your alert preferences/);
  assert.doesNotMatch(page, /Failed to load your business details/);
  assert.doesNotMatch(page, /Failed to load branding settings/);
  assert.doesNotMatch(page, /Failed to load notification settings/);
  // One transient retry inside fetchTenant, access never retried.
  assert.match(page, /attempt === 0 && isTransientTenantLoadError\(err\)/);
});

test('chat language selector is the first Appearance control in the chat editor', () => {
  const appearance = widgetPage.indexOf('>Appearance and colours</h2>');
  const locale = widgetPage.indexOf('id="widget-locale"');
  const primary = widgetPage.indexOf('id="widget-primary-color-label"');
  assert.ok(appearance !== -1 && locale > appearance, 'locale inside Appearance');
  assert.ok(locale < primary, 'locale before primary colour');
  assert.match(widgetPage, /Chat language — Arabic\/Urdu are right-to-left \(RTL\)/);
});
