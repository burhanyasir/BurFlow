// Run: node --test tests/vertical1753-business-kind.test.ts   (from frontend/)
// Team C 2026-12-24 17:53 PKT: dashboard kind must agree with the
// engine classifiers (order-feed classifyBusinessKind mirror).
// Shop-suffix trades and cafe-shaped shops are booking businesses,
// never stores with a Bought row; ordering trades are stores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBusinessType,
  shouldShowBookingRow,
  shouldShowBoughtRow,
  intentLabel,
} from '../src/lib/business-kind-core.ts';

const BOOKING = [
  'barber shop', 'repair shop', 'phone repair shop', 'coffee shop',
  'bakery', 'skincare clinic', 'beauty clinic', 'pet clinic',
  'car rental', 'equipment rental', 'yoga studio', 'pilates studio',
  'tattoo studio', 'dance studio', 'mortgage broker',
  'insurance broker', 'hotel', 'badminton academy', 'music lessons',
  'language tutor', 'accounting firm', 'clinic', 'restaurant',
  'salon', 'real estate', 'education',
];
const STORE = [
  'pet store', 'ecommerce', 'pharmacy', 'supermarket', 'bookstore',
  'florist', 'grocery store', 'clothing brand', 'meal kit',
  'beauty products', 'home & living',
];

test('vertical1753 booking trades show booking, never bought', () => {
  for (const type of BOOKING) {
    assert.equal(classifyBusinessType(type), 'booking', type);
    assert.equal(shouldShowBookingRow('booking', 0), true, type);
    assert.equal(shouldShowBoughtRow('booking', 0), false, type);
    assert.equal(intentLabel('booking'), 'Booking intent', type);
  }
});

test('vertical1753 stores show bought, never booking', () => {
  for (const type of STORE) {
    assert.equal(classifyBusinessType(type), 'store', type);
    assert.equal(shouldShowBoughtRow('store', 0), true, type);
    assert.equal(shouldShowBookingRow('store', 5), false, type);
    assert.equal(intentLabel('store'), 'Buying intent', type);
  }
});

test('vertical1753 saas stays demo intent', () => {
  assert.equal(classifyBusinessType('saas'), 'saas');
  assert.equal(intentLabel('saas'), 'Demo intent');
  assert.equal(shouldShowBoughtRow('saas', 0), false);
});
