// Run: node --test tests/vest-dash-dec30-widget-locale-load.test.ts (from frontend/)
//
// Team 3Vest+Dashboard 2026-12-30: "Chat on your website" failed
// "Couldn't load your chat settings" on every retry and no
// Arabic/Urdu/RTL selector was visible. The editor loaded through
// the public visitor config (origin-gated against allowedDomains);
// it must load through the owner surface, and the language selector
// (ar/ur labelled RTL) must be on the page, saved, and previewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  WIDGET_LOCALE_OPTIONS, isRtlWidgetLocale, widgetLocaleChoice,
} from '../src/lib/widget-locale-core.ts';

const page = readFileSync(
  new URL('../src/pages/admin/widget/WidgetDashboard.tsx', import.meta.url),
  'utf8',
);

test('selector offers auto + all 26 widget locales, ar/ur labelled RTL', () => {
  assert.equal(WIDGET_LOCALE_OPTIONS.length, 27);
  const ar = WIDGET_LOCALE_OPTIONS.find(o => o.value === 'ar');
  const ur = WIDGET_LOCALE_OPTIONS.find(o => o.value === 'ur');
  assert.match(ar?.label || '', /Arabic.*RTL/);
  assert.match(ur?.label || '', /Urdu.*RTL/);
  assert.equal(isRtlWidgetLocale('ar'), true);
  assert.equal(isRtlWidgetLocale('ur'), true);
  assert.equal(isRtlWidgetLocale('en'), false);
  assert.equal(isRtlWidgetLocale('auto'), false);
  assert.equal(widgetLocaleChoice('ar'), 'ar');
  assert.equal(widgetLocaleChoice(null), 'auto');
  assert.equal(widgetLocaleChoice('xx'), 'auto');
});

test('editor loads via owner-config, never the public visitor config', () => {
  assert.match(page, /apiClient\.get<[^>]*>\('\/widget\/owner-config'\)/);
  assert.doesNotMatch(page, /'\/widget\/token'/);
  assert.doesNotMatch(page, /x-widget-token/);
});

test('language selector is rendered, saved, and drives preview direction', () => {
  assert.match(page, /id="widget-locale"/);
  assert.match(page, /Chat language/);
  assert.match(page, /WIDGET_LOCALE_OPTIONS\.map/);
  assert.match(page, /locale,\n {6}\}\);/);
  assert.match(page, /dir=\{isRtlWidgetLocale\(locale\) \? 'rtl' : 'ltr'\}/);
});
