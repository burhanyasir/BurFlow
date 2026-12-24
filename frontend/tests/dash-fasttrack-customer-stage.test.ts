// Run: node --test tests/dash-fasttrack-customer-stage.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customerStageLabel, customerStageShortLabel } from '../src/lib/business-kind-core.ts';
import { funnelLabel } from '../src/types/conversation-intelligence.ts';

test('converted stage wording follows kind, never store wording for clinic/saas', () => {
  assert.equal(customerStageLabel('store'), 'Became a customer');
  assert.equal(customerStageLabel('unknown'), 'Became a customer');
  assert.equal(customerStageLabel('booking'), 'Booked with you');
  assert.equal(customerStageLabel('saas'), 'Signed up');
  assert.equal(customerStageShortLabel('store'), 'Customer');
  assert.equal(customerStageShortLabel('unknown'), 'Customer');
  assert.equal(customerStageShortLabel('booking'), 'Booked');
  assert.equal(customerStageShortLabel('saas'), 'Signed up');
});

test('funnelLabel customer stage is per-kind; no-kind keeps legacy', () => {
  assert.equal(funnelLabel('customer', 'booking'), 'Booked');
  assert.equal(funnelLabel('customer', 'saas'), 'Signed up');
  assert.equal(funnelLabel('customer', 'store'), 'Customer');
  assert.equal(funnelLabel('customer', 'unknown'), 'Customer');
  assert.equal(funnelLabel('customer'), 'Customer');
});
