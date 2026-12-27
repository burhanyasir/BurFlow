// Run: node --test tests/ops1832-monitoring-billing-honest.test.ts (from frontend/)
// Backend already returns the honest ops state — monitoring
// processingDocuments, billing currentPeriodStart/End, status,
// cancelAtPeriodEnd/scheduledChangeAt, pastDueGraceEndsAt — but the
// Executive dashboard dropped all of it: processing documents were
// invisible in Knowledge Health (coverage % with no explanation, an
// all-processing KB showed an empty source list), any unknown
// document status in the sources branch rendered "Indexed", the
// billing period was read from fields the API never sends
// (periodStart/periodEnd) and never rendered anyway, a scheduled
// cancellation / past-due grace read as a plain active plan, and a
// malformed billing payload invented a "Free" plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  knowledgeSourceStatusOrNull,
  billingNoticeOrNull,
  billingPeriodOrNull,
  planNameOrNull,
} from '../src/pages/admin/dashboard/dashboardMetrics.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('knowledgeSourceStatusOrNull: only real indexed statuses read indexed', () => {
  assert.equal(knowledgeSourceStatusOrNull('published'), 'indexed');
  assert.equal(knowledgeSourceStatusOrNull('completed'), 'indexed');
  assert.equal(knowledgeSourceStatusOrNull('failed'), 'failed');
  for (const s of ['pending', 'queued', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding']) {
    assert.equal(knowledgeSourceStatusOrNull(s), 'processing', s);
  }
  // Unknown/absent is unknown — never fake "Indexed".
  assert.equal(knowledgeSourceStatusOrNull('deleted'), null);
  assert.equal(knowledgeSourceStatusOrNull('weird'), null);
  assert.equal(knowledgeSourceStatusOrNull(undefined), null);
  assert.equal(knowledgeSourceStatusOrNull(42), null);
});

test('planNameOrNull: malformed billing payload invents no Free plan', () => {
  assert.equal(planNameOrNull({ planName: 'Pro' }), 'Pro');
  assert.equal(planNameOrNull({ planName: 'Free' }), 'Free');
  assert.equal(planNameOrNull({}), null);
  assert.equal(planNameOrNull({ planName: '' }), null);
  assert.equal(planNameOrNull({ planName: 7 }), null);
  assert.equal(planNameOrNull(null), null);
  assert.equal(planNameOrNull(undefined), null);
});

test('billingPeriodOrNull: reads the currentPeriod fields the API sends', () => {
  assert.deepEqual(
    billingPeriodOrNull({ currentPeriodStart: '2026-12-01T00:00:00Z', currentPeriodEnd: '2027-01-01T00:00:00Z' }),
    { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  );
  // Invalid/absent dates are dropped, never rendered as Invalid Date.
  assert.deepEqual(billingPeriodOrNull({ currentPeriodStart: 'junk', currentPeriodEnd: null }), { start: null, end: null });
  assert.deepEqual(billingPeriodOrNull(null), { start: null, end: null });
  assert.deepEqual(billingPeriodOrNull({ currentPeriodEnd: '2027-01-01T00:00:00Z' }), { start: null, end: '2027-01-01T00:00:00Z' });
});

test('billingNoticeOrNull: scheduled cancel and past-due never read plain active', () => {
  const cancel = billingNoticeOrNull({
    status: 'active', cancelAtPeriodEnd: true,
    scheduledChangeAction: 'cancel', scheduledChangeAt: '2027-01-01T00:00:00Z',
    currentPeriodEnd: '2027-01-01T00:00:00Z',
  });
  assert.match(cancel ?? '', /[Cc]ancellation scheduled/);
  assert.match(cancel ?? '', /2027/);

  const pastDue = billingNoticeOrNull({ status: 'past_due', pastDueGraceEndsAt: '2026-12-30T00:00:00Z' });
  assert.match(pastDue ?? '', /past due/i);
  assert.match(pastDue ?? '', /2026/);

  assert.match(billingNoticeOrNull({ status: 'cancelled' }) ?? '', /cancelled/i);
  assert.match(billingNoticeOrNull({ status: 'expired' }) ?? '', /expired/i);

  // Healthy / unknown states invent no warning.
  assert.equal(billingNoticeOrNull({ status: 'active', cancelAtPeriodEnd: false }), null);
  assert.equal(billingNoticeOrNull({ status: 'trialing' }), null);
  assert.equal(billingNoticeOrNull({ status: 'weird' }), null);
  assert.equal(billingNoticeOrNull(null), null);
  assert.equal(billingNoticeOrNull({}), null);
  // A cancel flag with junk dates still warns, without a fake date.
  const noDate = billingNoticeOrNull({ status: 'active', cancelAtPeriodEnd: true, scheduledChangeAt: 'junk' });
  assert.match(noDate ?? '', /[Cc]ancellation scheduled/);
  assert.doesNotMatch(noDate ?? '', /Invalid|junk/);
});

test('Executive dashboard wires processing count and billing state through', () => {
  const dash = read('src/pages/admin/dashboard/ExecutiveDashboard.tsx');
  assert.match(dash, /processingDocuments/);
  assert.match(dash, /processingDocs=/);
  assert.match(dash, /knowledgeSourceStatusOrNull/);
  assert.match(dash, /billingNoticeOrNull/);
  assert.match(dash, /billingPeriodOrNull/);
  assert.match(dash, /planNameOrNull/);
  assert.doesNotMatch(dash, /subscription\?\.periodStart/);
  assert.doesNotMatch(dash, /planName \|\| 'Free'/);
});

test('sections render processing line, billing notice and period', () => {
  const kh = read('src/components/dashboard/sections/DashboardKnowledgeHealthSection.tsx');
  assert.match(kh, /processingDocs/);
  assert.match(kh, /still processing/);
  const ub = read('src/components/dashboard/sections/DashboardUsageBillingSection.tsx');
  assert.match(ub, /notice/);
  assert.match(ub, /periodStart/);
  assert.match(ub, /periodEnd/);
  assert.match(ub, /role="alert"/);
});
