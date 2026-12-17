// Run: node --test tests/branding-render-legacy.test.mjs
// Dashboard branding render guards (legacy/other-writer stored values)
// + legacy root-server admin fail-closed behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { safeHexColor, safeImageUrl } from '../frontend/src/lib/branding-safe.ts';
import { buildWidgetSnippet } from '../frontend/src/lib/widget-snippet.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('safeImageUrl accepts http(s)/root-relative/raster data only', () => {
  assert.equal(safeImageUrl('https://example.com/logo.png'), 'https://example.com/logo.png');
  assert.equal(safeImageUrl('/logo.png'), '/logo.png');
  assert.ok(safeImageUrl('data:image/png;base64,iVBORw0KGgo='));
  for (const bad of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
    '//evil.example/logo.png',
    'https://user:pass@example.com/logo.png',
    'file:///etc/passwd',
    '\\\\evil.example\\logo.png',
    '', null, undefined, 42, {},
  ]) assert.equal(safeImageUrl(bad), undefined, String(bad));
});

test('safeHexColor accepts plain hex only', () => {
  assert.equal(safeHexColor('#A8244B'), '#a8244b');
  assert.equal(safeHexColor('#abc'), '#abc');
  for (const bad of ['red', 'red;background-image:url(https://evil.example/x)', '#12345', "x\\';alert(1);//", '', null, 0]) {
    assert.equal(safeHexColor(bad), undefined, String(bad));
  }
});

test('snippet drops non-hex stored colour on every platform (no code injection)', () => {
  const payload = "x\\';alert(1);//";
  for (const platform of ['vanilla', 'react', 'wordpress', 'shopify', 'webflow']) {
    const snippet = buildWidgetSnippet(platform, { tenantId: 'acme', primaryColor: payload });
    assert.ok(!snippet.includes('alert(1)'), platform);
    assert.ok(!snippet.includes('primaryColor ='), platform);
    assert.ok(!snippet.includes('data-primary-color'), platform);
  }
});

test('snippet escapes backslash+quote in tenant id for JS/PHP literals', () => {
  const tenantId = "x\\';alert(1);//";
  const react = buildWidgetSnippet('react', { tenantId, primaryColor: '#006248' });
  // The literal must contain the fully escaped form, never a bare \'
  // sequence that would close the string.
  assert.ok(react.includes("tenantId = 'x\\\\\\';alert(1);//';"), react);
  const wp = buildWidgetSnippet('wordpress', { tenantId, primaryColor: '#006248' });
  assert.ok(wp.includes('data-tenant-id="x\\\\\\\';alert(1);//"'), wp);
  const vanilla = buildWidgetSnippet('vanilla', { tenantId: 'acme', primaryColor: '#006248' });
  assert.ok(vanilla.includes('data-primary-color="#006248"'));
});

test('dashboard renders stored branding only through the guards', () => {
  const settings = read('frontend/src/pages/admin/settings/SettingsPage.tsx');
  assert.ok(settings.includes('src={safeImageUrl(logoUrl)}'));
  assert.ok(!settings.includes('src={logoUrl}'));
  const widget = read('frontend/src/pages/admin/widget/WidgetDashboard.tsx');
  assert.ok(widget.includes('safeHexColor(widgetRes.primaryColor)'));
  assert.ok(widget.includes('safeHexColor(widgetRes.detectedPrimaryColor)'));
});

// --- legacy root server admin guard -------------------------------------
const require = createRequire(import.meta.url);

function runGuard(env, headers = {}) {
  const prev = { ...process.env };
  delete process.env.LEGACY_ADMIN_TOKEN;
  delete process.env.LEGACY_ADMIN_ALLOW_INSECURE;
  delete process.env.NODE_ENV;
  Object.assign(process.env, env);
  delete require.cache[require.resolve('../lib/admin-auth.js')];
  const { requireAdmin } = require('../lib/admin-auth.js');
  let status = null; let nexted = false;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json() { return this; } };
  requireAdmin({ headers }, res, () => { nexted = true; });
  process.env = prev;
  return { status, nexted };
}

test('legacy admin guard fails closed without token in any environment', () => {
  assert.deepEqual(runGuard({}), { status: 503, nexted: false });
  assert.deepEqual(runGuard({ NODE_ENV: 'development' }), { status: 503, nexted: false });
  assert.deepEqual(runGuard({ NODE_ENV: 'production' }), { status: 503, nexted: false });
});

test('legacy admin guard: explicit insecure opt-in or matching token only', () => {
  assert.deepEqual(runGuard({ LEGACY_ADMIN_ALLOW_INSECURE: 'true' }), { status: null, nexted: true });
  assert.deepEqual(runGuard({ LEGACY_ADMIN_TOKEN: 's3cret' }), { status: 401, nexted: false });
  assert.deepEqual(runGuard({ LEGACY_ADMIN_TOKEN: 's3cret' }, { 'x-admin-token': 'wrong' }), { status: 401, nexted: false });
  assert.deepEqual(runGuard({ LEGACY_ADMIN_TOKEN: 's3cret' }, { 'x-admin-token': 's3cret' }), { status: null, nexted: true });
  assert.deepEqual(runGuard({ LEGACY_ADMIN_TOKEN: 's3cret' }, { authorization: 'Bearer s3cret' }), { status: null, nexted: true });
});
