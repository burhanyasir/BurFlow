// Run: node --test tests/dashqa-c-dec30-shell-signal-leaks.test.ts (from frontend/)
// Dashboard QA C (2026-12-30): the shell bell/nav promised per-kind
// gating ("a store never sees booking items, counts or wording"), but
// the truncated-scan disclosure hardcoded "older booking requests"
// for every kind — a store owner read booking wording, a SaaS owner
// read booking instead of demo — and the "Chats needing you" handoff
// badge (only badged for booking/SaaS/unknown-rescue kinds) said
// "customers waiting" to clinic/SaaS owners.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  inboxTruncatedOlderPhrase,
  waitingPeopleBadgeText,
} from '../src/lib/business-kind-core.ts';

test('truncated disclosure names only signals the kind can see', () => {
  // Store: booking counts/items are removed entirely, so the
  // disclosure must not mention booking requests at all.
  assert.equal(inboxTruncatedOlderPhrase('store', false), 'older follow-ups');
  // Unknown with nothing recorded: same, no booking promise.
  assert.equal(inboxTruncatedOlderPhrase('unknown', false), 'older follow-ups');
  // Unknown rescued by recorded bookings: real requests, named.
  assert.equal(
    inboxTruncatedOlderPhrase('unknown', true),
    'older booking requests and follow-ups',
  );
  assert.equal(
    inboxTruncatedOlderPhrase('booking', true),
    'older booking requests and follow-ups',
  );
  // SaaS asks for demos, never bookings.
  assert.equal(
    inboxTruncatedOlderPhrase('saas', true),
    'older demo requests and follow-ups',
  );
});

test('waiting-people badge noun is per-kind', () => {
  assert.equal(waitingPeopleBadgeText('booking', 1), '1 visitor waiting for you');
  assert.equal(waitingPeopleBadgeText('saas', 3), '3 visitors waiting for you');
  assert.equal(waitingPeopleBadgeText('store', 1), '1 customer waiting for you');
  assert.equal(waitingPeopleBadgeText('store', 2), '2 customers waiting for you');
  assert.equal(waitingPeopleBadgeText('unknown', 2), '2 customers waiting for you');
});

test('shell wires the helpers, no hardcoded leak strings remain', () => {
  const shell = readFileSync(
    new URL('../src/components/dash/shell.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(!shell.includes('older booking requests'), 'hardcoded booking disclosure');
  assert.ok(shell.includes('inboxTruncatedOlderPhrase(kind, bookingVisible)'));
  assert.ok(shell.includes('waitingPeopleBadgeText(kind, n)'));
});
