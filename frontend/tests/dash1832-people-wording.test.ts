// Run: node --test tests/dash1832-people-wording.test.ts   (from frontend/)
// Home tile/status/empty states and the bell empty state hardcoded
// "customers" for every kind, while the nav/customersLabel already
// calls a clinic/SaaS owner's people leads — a booking/SaaS owner saw
// "Customers waiting for you" / "waiting for the first customer" on
// Home. Known booking/SaaS must say visitors; store and unknown
// (recorded-data rescue) keep the legacy customer wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  peopleNoun,
  personNoun,
  waitingPeopleLabel,
} from '../src/lib/business-kind-core.ts';

test('people noun is per-kind', () => {
  assert.equal(peopleNoun('booking'), 'visitors');
  assert.equal(peopleNoun('saas'), 'visitors');
  assert.equal(peopleNoun('store'), 'customers');
  assert.equal(peopleNoun('unknown'), 'customers');
});

test('person noun is per-kind', () => {
  assert.equal(personNoun('booking'), 'visitor');
  assert.equal(personNoun('saas'), 'visitor');
  assert.equal(personNoun('store'), 'customer');
  assert.equal(personNoun('unknown'), 'customer');
});

test('waiting tile label is per-kind', () => {
  assert.equal(waitingPeopleLabel('booking'), 'Visitors waiting for you');
  assert.equal(waitingPeopleLabel('saas'), 'Visitors waiting for you');
  assert.equal(waitingPeopleLabel('store'), 'Customers waiting for you');
  assert.equal(waitingPeopleLabel('unknown'), 'Customers waiting for you');
});
