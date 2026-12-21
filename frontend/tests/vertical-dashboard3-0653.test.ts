// Run: node --test tests/vertical-dashboard3-0653.test.ts (from frontend/)
// Per-vertical leak matrix 2026-12-21 06:53: SaaS demo wording, intent
// wording, party-size (restaurant) column, bought-note disclosure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingRequestsLabel,
  bookingRequestLabel,
  intentLabel,
  shouldShowPartyColumn,
  shouldShowBoughtNote,
} from '../src/lib/business-kind-core.ts';

test('booking-request wording is demo wording for saas, booking otherwise', () => {
  assert.equal(bookingRequestsLabel('saas'), 'Demo requests');
  assert.equal(bookingRequestsLabel('booking'), 'Booking requests');
  assert.equal(bookingRequestsLabel('unknown'), 'Booking requests');
  assert.equal(bookingRequestLabel('saas'), 'Demo request');
  assert.equal(bookingRequestLabel('booking'), 'Booking request');
});

test('intent wording follows kind, never "buying" for clinic/saas', () => {
  assert.equal(intentLabel('store'), 'Buying intent');
  assert.equal(intentLabel('unknown'), 'Buying intent');
  assert.equal(intentLabel('booking'), 'Booking intent');
  assert.equal(intentLabel('saas'), 'Demo intent');
});

test('party column only when a party size was actually recorded', () => {
  assert.equal(shouldShowPartyColumn([]), false);
  assert.equal(shouldShowPartyColumn([{ partySize: null }, {}]), false);
  assert.equal(shouldShowPartyColumn([{ partySize: 4 }]), true);
  assert.equal(shouldShowPartyColumn([{ partySize: 0 }]), false);
});

test('bought no-order-feed note shows whenever the bought row shows', () => {
  // Store always; unknown with a recorded sale (row shown by the
  // recorded-data rescue) must still get the honest disclosure.
  assert.equal(shouldShowBoughtNote('store', 0), true);
  assert.equal(shouldShowBoughtNote('unknown', 2), true);
  assert.equal(shouldShowBoughtNote('unknown', 0), false);
  assert.equal(shouldShowBoughtNote('booking', 5), false);
  assert.equal(shouldShowBoughtNote('saas', 5), false);
});
