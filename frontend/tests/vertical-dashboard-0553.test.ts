// Run: node --test tests/vertical-dashboard-0553.test.ts (from frontend/)
// Cross-type leak matrix 2026-12-21 05:53: ecommerce vs clinic/booking
// vs SaaS vs services dashboard signals + booking completion actions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldShowBoughtRow,
  readyToActLabel,
  customersLabel,
} from '../src/lib/business-kind-core.ts';
import { bookingActionsFor } from '../src/pages/admin/leads/booking-reschedule.ts';

test('bought row: store always, unknown only when recorded, booking/saas never', () => {
  assert.equal(shouldShowBoughtRow('store', 0), true);
  assert.equal(shouldShowBoughtRow('unknown', 0), false);
  assert.equal(shouldShowBoughtRow('unknown', 2), true);
  // A clinic / SaaS / services owner must not see a store "Bought" signal,
  // even if a stray recorded sale exists (reverse leak, symmetric rule).
  assert.equal(shouldShowBoughtRow('booking', 5), false);
  assert.equal(shouldShowBoughtRow('saas', 5), false);
});

test('ready-to-act wording follows kind, never "buy" for clinic/saas', () => {
  assert.equal(readyToActLabel('store'), 'Ready to buy');
  assert.equal(readyToActLabel('booking'), 'Ready to book');
  assert.equal(readyToActLabel('saas'), 'Ready to start');
  assert.equal(readyToActLabel('unknown'), 'Ready to buy');
});

test('customers label surfaces recorded bookings for unknown kind', () => {
  assert.equal(customersLabel('unknown'), 'Customers');
  assert.equal(customersLabel('unknown', true), 'Leads & bookings');
  assert.equal(customersLabel('store', true), 'Customers & sign-ups');
  assert.equal(customersLabel('saas'), 'Leads & demo requests');
});

// Mirror of backend ALLOWED transitions in routes/leads.ts PATCH
// /bookings/:id. Every offered action must be accepted; every
// completion state must be reachable by the owner.
const ALLOWED: Record<string, string[]> = {
  requested: ['requested', 'confirmed', 'declined', 'cancelled'],
  confirmed: ['requested', 'confirmed', 'declined', 'cancelled', 'completed', 'no_show'],
  declined: ['requested', 'declined', 'confirmed'],
  cancelled: ['requested', 'cancelled', 'confirmed'],
  completed: ['completed'],
  no_show: ['no_show', 'requested'],
};

test('booking actions never offer a transition the backend rejects (409 dead button)', () => {
  for (const [status, allowed] of Object.entries(ALLOWED)) {
    for (const action of bookingActionsFor(status)) {
      assert.ok(allowed.includes(action), `${status} -> ${action} would 409`);
      assert.notEqual(action, status, `${status} offers no-op ${action}`);
    }
  }
});

test('booking completion states are owner-reachable', () => {
  assert.ok(bookingActionsFor('requested').includes('cancelled'));
  assert.ok(bookingActionsFor('confirmed').includes('completed'));
  assert.ok(bookingActionsFor('confirmed').includes('no_show'));
  assert.ok(bookingActionsFor('confirmed').includes('cancelled'));
  assert.deepEqual(bookingActionsFor('completed'), []);
  assert.deepEqual(bookingActionsFor('no_show'), ['requested']);
});
