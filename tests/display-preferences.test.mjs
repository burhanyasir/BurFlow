// Run: node --test tests/display-preferences.test.mjs
// Node >= 22 strips erasable types, so the frontend TS module imports directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DISPLAY_PREFERENCES,
  DISPLAY_PREFERENCES_KEY,
  applyDisplayPreferences,
  loadDisplayPreferences,
  normalizeDisplayPreferences,
  parseDisplayPreferences,
  saveDisplayPreferences,
  updateDisplayPreference,
} from '../frontend/src/lib/display-preferences.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test('defaults are all off', () => {
  assert.deepEqual({ ...DEFAULT_DISPLAY_PREFERENCES }, {
    reduceMotion: false, highContrast: false, largeText: false,
    strongFocus: false, reduceEffects: false,
  });
});

test('normalize keeps only known boolean keys', () => {
  const out = normalizeDisplayPreferences({
    reduceMotion: true, largeText: 'yes', unknownKey: true, highContrast: 1,
  });
  assert.equal(out.reduceMotion, true);
  assert.equal(out.largeText, false);
  assert.equal(out.highContrast, false);
  assert.equal('unknownKey' in out, false);
});

test('normalize tolerates null/garbage and honours seeded defaults', () => {
  const seeded = { ...DEFAULT_DISPLAY_PREFERENCES, reduceMotion: true };
  assert.equal(normalizeDisplayPreferences(null, seeded).reduceMotion, true);
  assert.equal(normalizeDisplayPreferences('nope', seeded).reduceMotion, true);
  // An explicit stored choice beats the OS-seeded default.
  assert.equal(normalizeDisplayPreferences({ reduceMotion: false }, seeded).reduceMotion, false);
});

test('parse handles missing and corrupt JSON', () => {
  assert.deepEqual(parseDisplayPreferences(null), { ...DEFAULT_DISPLAY_PREFERENCES });
  assert.deepEqual(parseDisplayPreferences('{broken'), { ...DEFAULT_DISPLAY_PREFERENCES });
  assert.equal(parseDisplayPreferences('{"largeText":true}').largeText, true);
});

test('save/load round-trips through storage under the stable key', () => {
  const storage = fakeStorage();
  const prefs = { ...DEFAULT_DISPLAY_PREFERENCES, highContrast: true, reduceEffects: true };
  saveDisplayPreferences(prefs, storage);
  assert.ok(storage.map.has(DISPLAY_PREFERENCES_KEY));
  assert.deepEqual(loadDisplayPreferences(storage), prefs);
});

test('load survives a throwing storage (blocked/private context)', () => {
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(loadDisplayPreferences(throwing), { ...DEFAULT_DISPLAY_PREFERENCES });
  assert.doesNotThrow(() => saveDisplayPreferences({ ...DEFAULT_DISPLAY_PREFERENCES }, throwing));
});

test('update returns a new object and does not mutate the input', () => {
  const before = { ...DEFAULT_DISPLAY_PREFERENCES };
  const after = updateDisplayPreference(before, 'strongFocus', true);
  assert.equal(after.strongFocus, true);
  assert.equal(before.strongFocus, false);
});

test('apply writes every data attribute the stylesheet keys off', () => {
  const rootEl = { dataset: {} };
  applyDisplayPreferences(
    { reduceMotion: true, highContrast: false, largeText: true, strongFocus: false, reduceEffects: true },
    rootEl,
  );
  assert.deepEqual(rootEl.dataset, {
    reduceMotion: 'true', highContrast: 'false', largeText: 'true',
    strongFocus: 'false', reduceEffects: 'true',
  });
  assert.doesNotThrow(() => applyDisplayPreferences({ ...DEFAULT_DISPLAY_PREFERENCES }, null));
});

test('stylesheet covers each toggle plus skip link and OS reduced motion', () => {
  const css = read('frontend/src/styles/accessibility.css');
  for (const attr of ['reduce-motion', 'high-contrast', 'large-text', 'strong-focus', 'reduce-effects']) {
    assert.ok(css.includes(`data-${attr}='true'`), `missing rule for ${attr}`);
  }
  assert.ok(css.includes('.skip-link:focus-visible'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
});

test('settings page exposes the Accessibility tab with named switches', () => {
  const page = read('frontend/src/pages/admin/settings/SettingsPage.tsx');
  assert.ok(page.includes("'Accessibility'"));
  assert.ok(page.includes('AccessibilitySection'));
  assert.ok(page.includes('ariaLabel={row.title}'));
  // Notification switch has an accessible name. (Weekly/monthly/error/
  // billing/in-app toggles were removed as dead controls — nothing sent
  // those notifications; only the wired lead-alert toggle remains.)
  assert.ok(page.includes('ariaLabel="Email lead alerts"'), 'missing switch name Email lead alerts');
  for (const dead of ['Weekly summary', 'Monthly report', 'In-App Notifications', 'Session Timeout', 'IP Allowlist']) {
    assert.ok(!page.includes(dead), `dead control still present: ${dead}`);
  }
  // Tab strip is keyboard navigable.
  assert.ok(page.includes("e.key === 'ArrowRight'"));
});

test('switch exposes role, state and an accessible name', () => {
  const sw = read('frontend/src/components/ui/Switch.tsx');
  assert.ok(sw.includes('role="switch"'));
  assert.ok(sw.includes('aria-checked={checked}'));
  assert.ok(sw.includes('aria-label={ariaLabel}'));
  assert.ok(sw.includes('aria-labelledby'));
});

test('skip links target a focusable main landmark in both shells', () => {
  for (const rel of ['frontend/src/layouts/PublicLayout.tsx', 'frontend/src/components/dash/shell.tsx']) {
    const src = read(rel);
    assert.ok(src.includes('href="#main-content"'), rel);
    assert.ok(src.includes('id="main-content"'), rel);
    assert.ok(src.includes('tabIndex={-1}'), rel);
  }
});

test('performance: no eager widget preload, widget loads at idle, prefs apply pre-paint', () => {
  const html = read('frontend/index.html');
  assert.ok(!html.includes('rel="preload" href="/widget/styles.css"'));
  const launcher = read('frontend/src/components/landing/WidgetLauncher.tsx');
  assert.ok(launcher.includes('requestIdleCallback'));
  assert.ok(launcher.includes('cancelIdleCallback'));
  const main = read('frontend/src/main.tsx');
  assert.ok(main.indexOf('initDisplayPreferences()') < main.indexOf('createRoot'));
  assert.ok(main.includes("import './styles/accessibility.css'"));
});

test('changed surfaces never use the banned word', () => {
  const banned = ['chat', 'bot'].join('');
  const files = [
    'frontend/src/lib/display-preferences.ts',
    'frontend/src/styles/accessibility.css',
    'frontend/src/pages/admin/settings/SettingsPage.tsx',
    'frontend/src/components/ui/Switch.tsx',
    'frontend/src/components/landing/WidgetLauncher.tsx',
    'frontend/src/layouts/PublicLayout.tsx',
    'frontend/src/components/dash/shell.tsx',
    'frontend/src/main.tsx',
    'frontend/index.html',
    'tests/display-preferences.test.mjs',
  ];
  for (const rel of files) {
    assert.ok(!read(rel).toLowerCase().includes(banned), `${rel} contains banned word`);
  }
});
