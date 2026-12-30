// Run: node --test tests/dash1353-insight-trend-labels.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  insightTrendPeriodLabel,
  insightTrendValueLabel,
  insightTrendChangeTone,
} from '../src/lib/visitor-insights-core.ts';

/**
 * dash1353 — trend-table labelling helpers: the compared window is
 * named from the shipped day counts (never invented on a legacy
 * payload), a percent row renders its % sign, and an increase in
 * human handoffs (lower-is-better) never reads as good news.
 */

test('period label names both halves exactly', () => {
  assert.equal(
    insightTrendPeriodLabel(15, 15),
    'Last 15 days compared with the 15 days before.',
  );
  assert.equal(
    insightTrendPeriodLabel(15, 16),
    'Last 15 days compared with the 16 days before.',
  );
  assert.equal(
    insightTrendPeriodLabel(1, 1),
    'Last 1 day compared with the 1 day before.',
  );
});

test('legacy/corrupt window counts invent no label', () => {
  assert.equal(insightTrendPeriodLabel(undefined, undefined), null);
  assert.equal(insightTrendPeriodLabel(15, undefined), null);
  assert.equal(insightTrendPeriodLabel(0, 15), null);
  assert.equal(insightTrendPeriodLabel(15.5, 15), null);
  assert.equal(insightTrendPeriodLabel(-15, 15), null);
});

test('percent rows carry their sign; counts and averages do not', () => {
  assert.equal(insightTrendValueLabel(50, 'percent'), '50%');
  assert.equal(insightTrendValueLabel(33.3, 'percent'), '33.3%');
  assert.equal(insightTrendValueLabel(0, 'percent'), '0%');
  assert.equal(insightTrendValueLabel(1234, 'count'), '1,234');
  assert.equal(insightTrendValueLabel(2.5, 'average'), '2.5');
  // Legacy payload without a unit renders the bare value as before.
  assert.equal(insightTrendValueLabel(50, undefined), '50');
});

test('change tone follows polarity, New included', () => {
  // More handoffs is bad news; fewer is good.
  assert.equal(insightTrendChangeTone(50, true), 'error');
  assert.equal(insightTrendChangeTone(-50, true), 'success');
  assert.equal(insightTrendChangeTone(null, true), 'error');
  // Ordinary measures keep the old reading.
  assert.equal(insightTrendChangeTone(50, false), 'success');
  assert.equal(insightTrendChangeTone(-50, false), 'error');
  assert.equal(insightTrendChangeTone(null, false), 'success');
  assert.equal(insightTrendChangeTone(0, true), 'muted');
  assert.equal(insightTrendChangeTone(0, false), 'muted');
});
