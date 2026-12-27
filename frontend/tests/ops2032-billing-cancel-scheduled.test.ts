// Run: node --test tests/ops2032-billing-cancel-scheduled.test.ts (from frontend/)
// Twin of ops1832 (Executive dashboard): GET /billing/current already
// sends cancelAtPeriodEnd / scheduledChangeAction / scheduledChangeAt,
// but BillingDashboard dropped them — a subscription with a scheduled
// cancellation read as plain "Active", the period row said "ends /
// renews", and the Cancel button still offered to cancel an already
// cancelling plan. Display state only; checkout/payment untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scheduledBillingChangeOrNull } from '../src/pages/admin/dashboard/dashboardMetrics.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('scheduled cancel is detected from either API field, with a real date only', () => {
  assert.deepEqual(
    scheduledBillingChangeOrNull({
      status: 'active', cancelAtPeriodEnd: true,
      scheduledChangeAction: 'cancel', scheduledChangeAt: '2027-01-01T00:00:00Z',
      currentPeriodEnd: '2027-01-01T00:00:00Z',
    }),
    { kind: 'cancel', endsAt: '2027-01-01T00:00:00Z' },
  );
  // Action alone (flag absent on an older payload) still counts.
  assert.deepEqual(
    scheduledBillingChangeOrNull({ status: 'trialing', scheduledChangeAction: 'cancel', currentPeriodEnd: '2027-02-01T00:00:00Z' }),
    { kind: 'cancel', endsAt: '2027-02-01T00:00:00Z' },
  );
  // Junk/absent dates: cancellation still shown, date honestly unknown.
  assert.deepEqual(
    scheduledBillingChangeOrNull({ status: 'active', cancelAtPeriodEnd: true, scheduledChangeAt: 'junk', currentPeriodEnd: null }),
    { kind: 'cancel', endsAt: null },
  );
});

test('no invented billing state: healthy, grace and malformed payloads', () => {
  assert.equal(scheduledBillingChangeOrNull({ status: 'active', cancelAtPeriodEnd: false, scheduledChangeAction: null }), null);
  assert.equal(scheduledBillingChangeOrNull({ status: 'trialing' }), null);
  // past_due_grace is the past-due row's job, not a scheduled cancel.
  assert.equal(scheduledBillingChangeOrNull({ status: 'past_due', scheduledChangeAction: 'past_due_grace', scheduledChangeAt: '2026-12-30T00:00:00Z' }), null);
  // Non-boolean flag / non-string action invent nothing.
  assert.equal(scheduledBillingChangeOrNull({ status: 'active', cancelAtPeriodEnd: 'true' }), null);
  assert.equal(scheduledBillingChangeOrNull({ status: 'active', cancelAtPeriodEnd: 1, scheduledChangeAction: 7 }), null);
  assert.equal(scheduledBillingChangeOrNull(null), null);
  assert.equal(scheduledBillingChangeOrNull({}), null);
  // Already cancelled/expired: a stale cancel flag is not a future event.
  assert.equal(scheduledBillingChangeOrNull({ status: 'cancelled', cancelAtPeriodEnd: true }), null);
  assert.equal(scheduledBillingChangeOrNull({ status: 'expired', scheduledChangeAction: 'cancel' }), null);
});

test('unknown scheduled action gets an honest unknown label, never a guess', () => {
  assert.deepEqual(
    scheduledBillingChangeOrNull({ status: 'active', scheduledChangeAction: 'downgrade_to_starter', scheduledChangeAt: '2027-03-01T00:00:00Z' }),
    { kind: 'unknown', action: 'downgrade_to_starter', at: '2027-03-01T00:00:00Z' },
  );
  assert.deepEqual(
    scheduledBillingChangeOrNull({ status: 'active', scheduledChangeAction: 'mystery', scheduledChangeAt: 'junk' }),
    { kind: 'unknown', action: 'mystery', at: null },
  );
});

test('BillingDashboard wires the scheduled-cancel state through', () => {
  const page = read('src/pages/admin/billing/BillingDashboard.tsx');
  // Type carries the fields the API actually sends.
  assert.match(page, /cancelAtPeriodEnd\?: boolean/);
  assert.match(page, /scheduledChangeAction\?: string \| null/);
  assert.match(page, /scheduledChangeAt\?: string \| null/);
  assert.match(page, /scheduledBillingChangeOrNull/);
  // Status never reads plain Active/trial when cancellation is scheduled.
  assert.match(page, /cancellation scheduled/i);
  // Period row must not promise a renewal that will not happen.
  assert.match(page, /Plan ends \(cancellation scheduled\)/);
  // Already-scheduled plans are not offered Cancel again; undo goes
  // through Whop only when a Whop membership exists (server 409s a
  // non-Whop resume of an active plan, so no fake undo button).
  assert.match(page, /canCancel = .*cancelScheduled/s);
  assert.match(page, /Undo cancellation in Whop/);
  assert.match(page, /canUndoCancel/);
});
