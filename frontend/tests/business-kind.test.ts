// Run: node --test tests/business-kind.test.ts   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBusinessType,
  shouldShowBookingRow,
  shouldShowStoreRows,
  createBusinessKindCache,
  funnelPercent,
  INDUSTRY_KIND,
  VERTICAL_KIND,
  kindForVertical,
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
    // Canonical backend vertical 'beauty' is an ordering store
    // (shade/shipping starters); a salon resolves to 'services'
    // there, so the dashboard must not promise bookings for the
    // bare Beauty pick while the widget sells products.
    'Beauty': 'store',
    'Home & Living': 'store',
    'SaaS': 'saas',
    'Restaurant': 'booking',
    'Healthcare': 'booking',
    'Real Estate': 'booking',
    'Education': 'booking',
    'Services': 'booking',
    'E-commerce': 'store',
    // Backend classifier has no 'technology' vertical (generic
    // starters, no demo gate); dashboard must not promise a demo
    // funnel the widget/brain do not run. Software firms pick
    // SaaS or say software/platform, which still classify saas.
    'Technology': 'unknown',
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

test('canonical backend verticals map to one dashboard kind', () => {
  // Mirror of engine Vertical union (tenant-grounding.ts). The
  // onboarding PUT stores canonicalBusinessType() output in
  // progress.businessType, so these exact strings are what the
  // dashboard actually reads for new tenants — 'home' and
  // 'real-estate' previously fell through to unknown.
  const expected: Record<string, string> = {
    'pet': 'store',
    'beauty': 'store',
    'home': 'store',
    'saas': 'saas',
    'restaurant': 'booking',
    'clinic': 'booking',
    'real-estate': 'booking',
    'education': 'booking',
    'services': 'booking',
    'ecommerce': 'store',
    'generic': 'unknown',
  };
  for (const [vertical, kind] of Object.entries(expected)) {
    assert.equal(VERTICAL_KIND[vertical], kind, vertical);
    assert.equal(kindForVertical(vertical), kind, vertical);
    assert.equal(classifyBusinessType(vertical), kind, vertical);
    assert.equal(classifyBusinessType(` ${vertical.toUpperCase()} `), kind, vertical);
  }
  assert.equal(kindForVertical('real_estate'), 'booking');
  assert.equal(kindForVertical('not-a-vertical'), null);
  assert.equal(kindForVertical(null), null);
  assert.equal(kindForVertical(undefined), null);
});

test('canonical traps: salon/grooming free text still books, tech/agency align with backend', () => {
  // Owner-explicit service wording beats the bare vertical word.
  assert.equal(classifyBusinessType('beauty salon'), 'booking');
  assert.equal(classifyBusinessType('pet grooming'), 'booking');
  assert.equal(classifyBusinessType('dog training'), 'booking');
  assert.equal(classifyBusinessType('pet sitting'), 'booking');
  // Backend: agency -> services (booking), bare tech -> generic.
  assert.equal(classifyBusinessType('marketing agency'), 'booking');
  assert.equal(classifyBusinessType('tech startup'), 'unknown');
  assert.equal(classifyBusinessType('software company'), 'saas');
});

test('dash0632 parity: store wording beats booking-fallback word, same labels as server test', () => {
  // Server classifyBusinessKind (order-feed.ts) asserts these exact
  // labels; the two classifiers must never disagree about a tenant.
  for (const label of [
    'fitness equipment store', 'restaurant supplies store',
    'school supplies shop', 'travel accessories shop',
    'gym equipment store', 'education store',
  ]) {
    assert.equal(classifyBusinessType(label), 'store', label);
  }
  for (const label of ['beauty salon', 'pet grooming', 'home services', 'dental clinic']) {
    assert.equal(classifyBusinessType(label), 'booking', label);
  }
  for (const label of ['fitness', 'restaurant', 'marketing agency', 'travel']) {
    assert.equal(classifyBusinessType(label), 'booking', label);
  }
});

test('booking row: known kinds always, unknown only with recorded bookings, store never', () => {
  assert.equal(shouldShowBookingRow('booking', 0), true);
  assert.equal(shouldShowBookingRow('saas', 0), true);
  assert.equal(shouldShowBookingRow('unknown', 3), true);
  assert.equal(shouldShowBookingRow('unknown', 0), false);
  assert.equal(shouldShowBookingRow('store', 3), false);
});

test('store rows: store always, unknown only with recorded store events, booking/saas never', () => {
  // Symmetric with the booking-row rescue: recorded cart/product/
  // checkout data must not vanish because onboarding never saved a
  // type, but a known booking/saas workspace never gets cart rows
  // (that would be the cross-vertical leak in reverse).
  assert.equal(shouldShowStoreRows('store', 0), true);
  assert.equal(shouldShowStoreRows('unknown', 3), true);
  assert.equal(shouldShowStoreRows('unknown', 0), false);
  assert.equal(shouldShowStoreRows('booking', 3), false);
  assert.equal(shouldShowStoreRows('saas', 3), false);
});

test('kind cache: scoped per workspace, invalidation clears and notifies', () => {
  const cache = createBusinessKindCache();
  assert.equal(cache.get('tenant-a'), null);
  cache.set('tenant-a', { kind: 'store', raw: 'Pet' });
  assert.equal(cache.get('tenant-a')?.kind, 'store');
  // A different workspace must never read tenant-a's kind.
  assert.equal(cache.get('tenant-b'), null);
  assert.equal(cache.get(null), null);

  let notified = 0;
  const unsubscribe = cache.subscribe(() => { notified++; });
  const genBefore = cache.generation();
  cache.invalidate(); // workspace switch / logout / login
  assert.equal(cache.get('tenant-a'), null);
  assert.equal(notified, 1);
  assert.ok(cache.generation() > genBefore);
  unsubscribe();
  cache.invalidate();
  assert.equal(notified, 1);
});

test('funnelPercent refuses past the base and needs a real base', () => {
  assert.equal(funnelPercent(15, 10), null); // recorded > page views: no fabricated 100% (dash2053)
  assert.equal(funnelPercent(10, 10), 100);
  assert.equal(funnelPercent(1, 4), 25);
  assert.equal(funnelPercent(0, 10), 0);
  assert.equal(funnelPercent(5, 0), null);
  assert.equal(funnelPercent(5, -1), null);
});
