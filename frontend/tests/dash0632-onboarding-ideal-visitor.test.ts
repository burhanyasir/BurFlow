// Run: node --test tests/dash0632-onboarding-ideal-visitor.test.ts (from frontend/)
// Step 1 runs before the industry pick, so "like a customer" guessed
// a store for every owner; Step 9 hardcoded "Ideal customer" even
// for clinic/SaaS/unknown, whose value already reads "Visitors
// evaluating ...". Store keeps customer, others get visitor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { idealAudienceLabel } from '../src/lib/business-kind-core.ts';

test('ideal audience label is per-kind', () => {
  assert.equal(idealAudienceLabel('store'), 'Ideal customer');
  assert.equal(idealAudienceLabel('booking'), 'Ideal visitor');
  assert.equal(idealAudienceLabel('saas'), 'Ideal visitor');
  assert.equal(idealAudienceLabel('unknown'), 'Ideal visitor');
});

test('step 1 (pre-industry) uses neutral visitor wording', () => {
  const src = readFileSync(new URL('../src/pages/admin/onboarding/steps/Step1Welcome.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /like a customer/);
  assert.match(src, /like a visitor would/);
});

test('step 9 label is kind-derived, not hardcoded', () => {
  const src = readFileSync(new URL('../src/pages/admin/onboarding/steps/Step9Success.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, />Ideal customer</);
  assert.match(src, /idealAudienceLabel\(classifyBusinessType\(data\.workspace\.industry\)\)/);
});
