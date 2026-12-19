// Run: node --test tests/business-kind.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBusinessType,
  shouldShowBookingRow,
  funnelPercent,
  INDUSTRY_KIND,
} from '../src/lib/business-kind-core.ts';

// Mirror of onboarding-context.ts INDUSTRIES — every value a new
// customer can pick must classify explicitly, never by regex luck.
// If INDUSTRIES gains a value, add it here and to INDUSTRY_KIND.
const INDUSTRIES = [
  'Pet', 'Beauty', 'Home & Living', 'SaaS', 'Restaurant', 'Healthcare',
  'Real Estate', 'Education', 'Services', 'E-commerce',
  'Technology', 'Finance', 'Travel', 'Hospitality', 'Legal', 'Other',
];

test('every onboarding industry has an explicit kind', () => {
  for (const industry of INDUSTRIES) {
    assert.ok(
      industry.toLowerCase() in INDUSTRY_KIND,
      `${industry} missing from INDUSTRY_KIND`,
    );
  }
});

test('onboarding industries classify to their real kind', () => {
  const expected: Record<string, string> = {
    'Pet': 'store',
    'Beauty': 'booking', // salon/spa appointments, not a cart store
    'Home & Living': 'store',
    'SaaS': 'saas',
    'Restaurant': 'booking',
    'Healthcare': 'booking',
    'Real Estate': 'booking',
    'Education': 'booking',
    'Services': 'booking',
    'E-commerce': 'store',
    'Technology': 'saas',
    'Finance': 'booking',
    'Travel': 'booking',
    'Hospitality': 'booking',
    'Legal': 'booking',
    'Other': 'unknown',
  };
  for (const industry of INDUSTRIES) {
    assert.equal(classifyBusinessType(industry), expected[industry], industry);
    // Case / spacing from stored progress must not matter.
    assert.equal(classifyBusinessType(`  ${industry.toUpperCase()} `), expected[industry], industry);
  }
});

test('free-text fallback: appointment phrases beat store words', () => {
  assert.equal(classifyBusinessType('beauty salon'), 'booking');
  assert.equal(classifyBusinessType('home services'), 'booking');
  assert.equal(classifyBusinessType('pet grooming'), 'booking');
  assert.equal(classifyBusinessType('dental clinic'), 'booking');
  assert.equal(classifyBusinessType('law firm'), 'booking');
  assert.equal(classifyBusinessType('pet store'), 'store');
  assert.equal(classifyBusinessType('beauty products'), 'store');
  assert.equal(classifyBusinessType('online shop'), 'store');
  assert.equal(classifyBusinessType('dental software'), 'saas');
  assert.equal(classifyBusinessType(''), 'unknown');
  assert.equal(classifyBusinessType(null), 'unknown');
  assert.equal(classifyBusinessType(undefined), 'unknown');
  assert.equal(classifyBusinessType('something unrecognisable'), 'unknown');
});

test('booking row: known kinds always, unknown only with recorded bookings, store never', () => {
  assert.equal(shouldShowBookingRow('booking', 0), true);
  assert.equal(shouldShowBookingRow('saas', 0), true);
  assert.equal(shouldShowBookingRow('unknown', 3), true);
  assert.equal(shouldShowBookingRow('unknown', 0), false);
  assert.equal(shouldShowBookingRow('store', 3), false);
});

test('funnelPercent caps at 100 and needs a real base', () => {
  assert.equal(funnelPercent(15, 10), 100); // recorded > page views: never 150%
  assert.equal(funnelPercent(10, 10), 100);
  assert.equal(funnelPercent(1, 4), 25);
  assert.equal(funnelPercent(0, 10), 0);
  assert.equal(funnelPercent(5, 0), null);
  assert.equal(funnelPercent(5, -1), null);
});
