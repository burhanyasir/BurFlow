// Run: node --test tests/dash1153-recorded-revenue-cents.test.ts (from frontend/)
//
// dash1153 — Results recorded-revenue tile whole-unit rounded the
// owner's recorded deals. The owner records an exact amount in
// Leads (e.g. A$59.95), the API sums it to the cent (round2 in
// revenue-attribution.ts), but AnalyticsDashboard money() formatted
// with maximumFractionDigits: 0 — one vest deal read "A$60", three
// read "A$160" for A$159.90 recorded, and a small deal under 0.50
// read "A$0" beside "1 recorded deal". Worse, dash1053-dec29 marks
// capped revenue with a floor '+': rounding UP made "A$160+" claim
// at least 160 was loaded when only 159.90 was — the floor was
// false. Order-feed revenue on the same page already shows exact
// 2dp; recorded deals must reconcile the same way. Whole amounts
// stay clean (no invented ".00"), zero-decimal currencies (JPY)
// stay whole via Intl's own fraction digits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatRecordedMoney } from '../src/lib/visitor-insights-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('recorded cents survive: 59.95 and 159.90 never read 60 / 160', () => {
  assert.match(formatRecordedMoney(59.95, 'AUD'), /59\.95/);
  assert.doesNotMatch(formatRecordedMoney(59.95, 'AUD'), /60/);
  assert.match(formatRecordedMoney(159.9, 'AUD'), /159\.90/);
  assert.doesNotMatch(formatRecordedMoney(159.9, 'AUD'), /160/);
});

test('small recorded deal never reads as zero revenue', () => {
  assert.match(formatRecordedMoney(0.4, 'USD'), /0\.40/);
  assert.match(formatRecordedMoney(0.01, 'USD'), /0\.01/);
});

test('whole amounts stay clean, no invented cents', () => {
  const whole = formatRecordedMoney(60, 'AUD');
  assert.match(whole, /60/);
  assert.doesNotMatch(whole, /\.00/);
  assert.match(formatRecordedMoney(1234567.89, 'USD'), /1,234,567\.89/);
});

test('zero-decimal currency keeps Intl fraction digits (JPY whole)', () => {
  const jpy = formatRecordedMoney(1500, 'JPY');
  assert.match(jpy, /1,500/);
  assert.doesNotMatch(jpy, /\.\d/);
});

test('unusable currency code falls back to code + exact amount, never rounded', () => {
  assert.equal(formatRecordedMoney(59.95, 'US'), 'US 59.95');
  assert.equal(formatRecordedMoney(60, 'US'), 'US 60');
});

test('non-finite amount reads unavailable, not a made-up number', () => {
  assert.equal(formatRecordedMoney(Number.NaN, 'AUD'), '—');
  assert.equal(formatRecordedMoney(Number.POSITIVE_INFINITY, 'AUD'), '—');
});

test('Results page uses the shared formatter, no whole-unit rounding left', () => {
  const page = read('../src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.match(page, /formatRecordedMoney\(topCurrency\.assistedRevenue, topCurrency\.currency\)/);
  assert.match(page, /formatRecordedMoney\(c\.assistedRevenue, c\.currency\)/);
  assert.doesNotMatch(page, /maximumFractionDigits: 0/);
  assert.doesNotMatch(page, /Math\.round\(amount\)/);
});
