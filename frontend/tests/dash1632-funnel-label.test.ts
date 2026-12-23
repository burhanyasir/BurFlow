// Run: node --test tests/dash1632-funnel-label.test.ts   (from frontend/)
// Funnel stage "purchase_intent" must render per business kind on every
// owner surface that uses funnelLabel (conversation detail "Where they
// are", executive activity timeline) — a clinic/SaaS owner must not see
// "Purchase Intent" while the rest of the dashboard says booking/demo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { funnelLabel } from '../src/types/conversation-intelligence.ts';

test('purchase_intent label is per-kind', () => {
  assert.equal(funnelLabel('purchase_intent', 'booking'), 'Ready to book');
  assert.equal(funnelLabel('purchase_intent', 'saas'), 'Ready to start');
  assert.equal(funnelLabel('purchase_intent', 'store'), 'Purchase Intent');
  assert.equal(funnelLabel('purchase_intent', 'unknown'), 'Purchase Intent');
  // No kind = recorded-data rescue, unchanged legacy wording.
  assert.equal(funnelLabel('purchase_intent'), 'Purchase Intent');
});

test('other stages unchanged for every kind', () => {
  for (const kind of ['store', 'booking', 'saas', 'unknown'] as const) {
    assert.equal(funnelLabel('greeting', kind), 'Greeting');
    assert.equal(funnelLabel('evaluation', kind), 'Evaluation');
    assert.equal(funnelLabel('customer', kind), 'Customer');
    assert.equal(funnelLabel('support', kind), 'Support');
    assert.equal(funnelLabel('something_new', kind), 'something_new');
  }
});
