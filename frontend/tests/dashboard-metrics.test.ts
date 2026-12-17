// Run: node --test tests/dashboard-metrics.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rateOrNull,
  coverageOrNull,
  healthScoreOrNull,
  usagePercentOrNull,
  countOrNull,
} from '../src/pages/admin/dashboard/dashboardMetrics.ts';

test('rateOrNull: measured 0% stays 0, no-denominator is null', () => {
  assert.equal(rateOrNull(0, 12), 0);
  assert.equal(rateOrNull(42.6, 12), 43);
  assert.equal(rateOrNull(0, 0), null); // 0 sessions -> rate undefined, not 0%
  assert.equal(rateOrNull(undefined, 12), null);
  assert.equal(rateOrNull(50, undefined), null);
  assert.equal(rateOrNull(null, null), null);
});

test('coverageOrNull: 0/0 and missing monitoring are null, real 0% stays', () => {
  assert.equal(coverageOrNull(0, 0), null);
  assert.equal(coverageOrNull(undefined, undefined), null);
  assert.equal(coverageOrNull(0, 5), 0);
  assert.equal(coverageOrNull(3, 4), 75);
});

test('healthScoreOrNull: nothing measured is null, not a fake critical 0', () => {
  assert.equal(healthScoreOrNull([{ value: null, weight: 40 }]), null);
  assert.equal(healthScoreOrNull([]), null);
  // Renormalised over measured parts only: no free points, no zero drag.
  assert.equal(
    healthScoreOrNull([
      { value: 80, weight: 40 },
      { value: null, weight: 30 },
      { value: 50, weight: 20 },
    ]),
    70,
  );
  assert.equal(healthScoreOrNull([{ value: 0, weight: 40 }]), 0);
});

test('usagePercentOrNull: unknown usage/limit is null, not 0% consumed', () => {
  assert.equal(usagePercentOrNull(null, 100), null);
  assert.equal(usagePercentOrNull(10, null), null);
  assert.equal(usagePercentOrNull(10, 0), null);
  assert.equal(usagePercentOrNull(0, 100), 0);
  assert.equal(usagePercentOrNull(25, 100), 25);
});

test('countOrNull: absent field is null, measured zero stays zero', () => {
  assert.equal(countOrNull(undefined), null);
  assert.equal(countOrNull(null), null);
  assert.equal(countOrNull(0), 0);
  assert.equal(countOrNull(7), 7);
});
