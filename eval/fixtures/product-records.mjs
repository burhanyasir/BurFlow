// Typed records for the golden-eval PRODUCT adapter
// (eval/adapter-typed.mjs). Records are the only fixture here:
// every answer is produced by product code (deterministic
// planner -> validator -> executor -> renderer -> verifier).
// Each record group cites its verified source; no price, link or
// policy is invented beyond those sources. Where a case's source
// names a typed test fixture, that fixture's records are copied
// shape-for-shape (duplicates/stale garble included — hard shapes
// are the point of the gate).
//
// Sources:
//  - WagBreeze: eval/fixtures/kb.md (verified prices/links/policy)
//    + typed-commerce-binding-jan2.test.ts live-shaped duplicates
//    (Sale vest duplicate, XL mat + older mat duplicate, litter
//    mat, snuffle feeder, bandana stale AEDT garble) with buyUrls
//    only where kb.md verifies them (vest, cat hammock); bandana
//    buyUrl is asserted by buy-bandana-single, so it is carried
//    from that case. Other product URLs stay null (kb.md:
//    UNVERIFIED) — a case needing one fails honestly.
//  - Homepage: kb.md plan ladder + visitor-behaviour lines as
//    feature records (typed-groupA-intent-routing-jan2 shapes).
//    CAVEAT: feature records are not yet entered live (canary
//    decision 2027-01-02 §2); locally they prove the typed path,
//    not the live tenant.
//  - Consultant: snapshot Initial Consultation $150
//    (fixtures/snapshots) + groupA service list incl. free
//    Discovery Call (cheapest-service cases' named source).
//  - Electronics: snapshot headphones $129 + gateD phone/laptop/
//    accessory records (cheapest-phone cases' named source).
//  - Dentist/fashion/furniture/restaurant/commerce/homepage
//    fixture tenants: snapshot catalogue rows + chunk facts.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = '2027-01-02T00:00:00.000Z';
const OLD = '2026-12-20T00:00:00.000Z';

export const snapshots = new Map(
  readdirSync(join(here, 'snapshots'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const s = JSON.parse(readFileSync(join(here, 'snapshots', f), 'utf8'));
      return [s.fixtureId, s];
    }),
);

function base(tenantId, id, title, extra = {}) {
  return {
    id, tenantId, title, sourceUrl: null, sourceHash: 'eval-fixture',
    sourceKind: 'shopify-feed', observedAt: NOW, validUntil: null,
    confidence: 0.95, ownerApproved: false, status: 'active', ...extra,
  };
}
const opt = (optionId, form, units, priceCents, currency = 'AUD', variant = null) => ({
  optionId, form, units, variant, priceCents, currency,
  compareAtCents: null, availability: 'in-stock',
});
function product(tenantId, id, title, options, extra = {}) {
  return {
    ...base(tenantId, id, title), kind: 'product',
    productId: title.toLowerCase(), options, compareAtCents: null,
    availability: 'in-stock', imageUrl: null, buyUrl: null,
    description: null, ...extra,
  };
}
function service(tenantId, id, title, cents, currency = 'USD') {
  return {
    ...base(tenantId, id, title), kind: 'service',
    serviceId: title.toLowerCase(),
    options: [{
      optionId: `${id}-opt`, label: title, priceCents: cents,
      currency: cents === null ? null : currency, priceBasis: 'fixed',
    }],
    durationMinutes: null, bookingOptionId: null, description: null,
  };
}
function policy(tenantId, id, topic, statement, extra = {}) {
  return {
    ...base(tenantId, id, `${topic} policy`), kind: 'policy', topic,
    freeShipping: null, shippingCents: null, currency: null,
    shippingScope: null, dispatchDays: null, deliveryDays: null,
    returnWindowDays: null, exchangeWindowDays: null, conditions: [],
    sale: null, hours: null, contact: null, statement, ...extra,
  };
}
function booking(tenantId, id, title, bookingKind, fields) {
  return {
    ...base(tenantId, id, title), kind: 'booking-option', bookingKind,
    serviceId: null, fields, qualification: null, slotPolicy: null,
    feeCents: null, currency: null, confirmation: 'request-only',
  };
}

// ── WagBreeze (kb.md + commerce-binding hard shapes) ──────────
const WB = 'burhan-s-organization-9ee3ad';
const wagbreeze = [
  product(WB, 'rec-vest-sale', 'Sale Dog Cooling Vest',
    [opt('vest-sale-single', 'single', 1, 5995)],
    { observedAt: OLD, sourceUrl: 'https://wagbreeze.store/collections/sale' }),
  product(WB, 'rec-vest', 'Dog Cooling Vest',
    [opt('vest-single', 'single', 1, 5995), opt('vest-pack2', 'pack2', 2, 9995)],
    { buyUrl: 'https://wagbreeze.store/products/dog-cooling-vest',
      sourceUrl: 'https://wagbreeze.store/products/dog-cooling-vest' }),
  product(WB, 'rec-mat', 'Pet Cooling Mat', [opt('mat-single', 'single', 1, 6495)],
    { observedAt: OLD }),
  product(WB, 'rec-mat-xl', 'XL Pet Cooling Mat',
    [opt('mat-xl', 'single', 1, 6495, 'AUD', 'XL')]),
  product(WB, 'rec-litter-mat', 'Cat Litter Mat', [opt('litter-single', 'single', 1, 3495)]),
  product(WB, 'rec-feeder', 'Snuffle Mat Puzzle Feeder',
    [opt('feeder-single', 'single', 1, 7495)]),
  product(WB, 'rec-bandana-aedt', 'Cooling Bandana 2-Pack Christmas Sale ends AEDT',
    [opt('bandana-aedt-pack2', 'pack2', 2, 3995)], { observedAt: OLD }),
  product(WB, 'rec-bandana', 'Cooling Bandana 2-Pack',
    [opt('bandana-pack2', 'pack2', 2, 2495)],
    { buyUrl: 'https://wagbreeze.store/products/cooling-bandana-2-pack',
      sourceUrl: 'https://wagbreeze.store/products/cooling-bandana-2-pack' }),
  product(WB, 'rec-car-hammock', 'Dog Car Hammock',
    [opt('car-hammock-single', 'single', 1, 7995)]),
  product(WB, 'rec-cat-hammock', 'Cat Window Hammock',
    [opt('cat-hammock-single', 'single', 1, 4495)],
    { buyUrl: 'https://wagbreeze.store/products/cat-window-hammock',
      sourceUrl: 'https://wagbreeze.store/products/cat-window-hammock' }),
  product(WB, 'rec-splash', 'Dog Splash Sprinkler Pad',
    [opt('splash-single', 'single', 1, 4995)]),
  // Live cheapest tie A$24.95 (hunt 18:53 + 19:53, 2027-01-02:
  // paw cleaner, hair roller, bandana — bandana duplicate
  // listing deduplicated by the executor). URLs unverified.
  product(WB, 'rec-paw-cleaner', 'Dog Paw Cleaner',
    [opt('paw-cleaner-single', 'single', 1, 2495)]),
  product(WB, 'rec-hair-roller', 'Pet Hair Roller',
    [opt('hair-roller-single', 'single', 1, 2495)]),
  // Policy of record (kb.md). No ABN record: none held.
  policy(WB, 'pol-shipping', 'shipping',
    'Free shipping Australia-wide. Dispatch 1-3 business days.',
    { freeShipping: true, shippingScope: 'Australia-wide', dispatchDays: [1, 3] }),
  policy(WB, 'pol-returns', 'returns',
    'Wrong-size exchange within 30 days. Faulty or damaged: refund or replacement with photo proof.',
    { exchangeWindowDays: 30, returnWindowDays: 30 }),
  // Same kb.md policy of record, topic-split as the extractor
  // mints per-topic records (exchange / refund facets bind here).
  policy(WB, 'pol-exchange', 'exchange',
    'Wrong-size exchange within 30 days.',
    { exchangeWindowDays: 30 }),
  policy(WB, 'pol-refund', 'refund',
    'Faulty or damaged: refund or replacement with photo proof.', {}),
  policy(WB, 'pol-sale', 'sale', 'Summer Sale is on — free shipping Australia-wide.',
    { sale: { name: 'Summer Sale', startsAt: null, endsAt: null, timezone: null, autoExtend: true } }),
];

// ── BurFlow homepage (kb.md ladder + visitor feature records) ─
const HP = 'burflow-1e3aad';
const plan = (id, title, cents) => ({
  ...base(HP, id, title), kind: 'plan', planId: title.toLowerCase(),
  options: [{ optionId: `${id}-m`, period: 'monthly', priceCents: cents, currency: 'USD', caveat: null }],
  features: ['AI sales agent', 'Dashboard'], trialDays: null,
  seatsIncluded: null, perSeat: false,
});
const homepage = [
  plan('plan-free', 'Free', 0), plan('plan-starter', 'Starter', 2900),
  plan('plan-pro', 'Pro', 4900), plan('plan-advanced', 'Advanced', 9900),
  { ...base(HP, 'feat-visitor', 'Visitor signals'), kind: 'feature',
    featureId: 'visitor signals',
    statement: 'Visitor signals in the dashboard include visitor counts, page journeys, dwell time, add-to-cart actions and purchases (bought), in aggregate only.' },
  { ...base(HP, 'feat-analytics', 'Analytics dashboard'), kind: 'feature',
    featureId: 'analytics dashboard',
    statement: 'Analytics dashboard: time on page, entry pages, exit pages and top journeys. Visitor behaviour is aggregate only, with no per-visitor records or replay.' },
  booking(HP, 'book-demo', 'Book a demo', 'demo', ['name', 'contact']),
  // Per-business-type capability feature records (2027-01-02
  // hunt: cross-type capability question). Sources:
  // capability-config.ts vertical table (clinic booking
  // 'appointment', restaurant 'table', ecommerce/pet
  // productQuote+buyLink) + IntegrationArticle.tsx ("take a
  // demo/appointment/table request in chat ... for your team
  // to confirm"). Same not-yet-entered-live caveat as the
  // visitor feature records above.
  { ...base(HP, 'feat-booking-types', 'Booking by business type'),
    kind: 'feature', featureId: 'booking by business type',
    statement: 'For booking businesses such as a dentist or clinic, BurFlow can take an appointment request in chat for the team to confirm; for a restaurant it can take a table reservation request. Booking behaviour follows the business type.' },
  { ...base(HP, 'feat-commerce-types', 'Commerce by business type'),
    kind: 'feature', featureId: 'commerce by business type',
    statement: 'For an online store, BurFlow can help sell products in chat, quoting listed prices and sharing buy links. Commerce behaviour follows the business type.' },
  // Language count (2027-01-02 hunt): canonical "26 languages +
  // Roman Urdu". Source: widget i18n LOCALES (26 locales, no
  // Hindi) + chat-ui language selector adds Roman Urdu
  // (ur-latn) = 27 selector options. Same not-yet-entered-live
  // caveat as the feature records above.
  { ...base(HP, 'feat-languages', 'Languages'),
    kind: 'feature', featureId: 'languages',
    statement: 'BurFlow supports 26 languages plus Roman Urdu — 27 options in the language selector, Roman Urdu included.' },
  // Multi-business one account (2027-01-02 hunt). Source:
  // landing TrustSection "Multi-tenant workspaces: Manage
  // multiple workspaces with role-based access for your team"
  // + per-business-type behaviour records above. No business-
  // count cap or per-account price is listed, so none is
  // stated. Same not-yet-entered-live caveat.
  { ...base(HP, 'feat-multi-workspace', 'Multiple workspaces'),
    kind: 'feature', featureId: 'multiple workspaces',
    statement: 'One account can manage multiple workspaces with role-based access for your team, one workspace per business. Each workspace follows its business type, so a restaurant and a clothing shop each get their own agent behaviour under the one account.' },
];

// ── Fixture tenants (snapshot rows + named test-fixture augments)
function snapshotProducts(tenantId) {
  const s = snapshots.get(tenantId);
  if (!s) return [];
  const byProduct = new Map();
  for (const r of s.tables.tenant_catalogue) {
    const key = r.product_id;
    if (!byProduct.has(key)) byProduct.set(key, []);
    byProduct.get(key).push(r);
  }
  const out = [];
  for (const [key, rows] of byProduct) {
    const first = rows[0];
    const isService = rows.every((r) => r.form === 'service' || r.form === 'menu');
    if (isService) {
      out.push(service(tenantId, `svc-${key}`, first.title, first.price_cents, first.currency));
    } else {
      out.push(product(tenantId, `rec-${key}`, first.title,
        rows.filter((r) => r.status === 'active').map((r) => opt(
          r.id, r.form, r.form.startsWith('pack') ? Number(r.form.slice(4)) : 1,
          r.price_cents, r.currency, r.variant)),
        { buyUrl: first.source_url, sourceUrl: first.source_url }));
    }
  }
  return out;
}

const CONSULTANT = 'fixture-demo-consultant';
const consultant = [
  ...snapshotProducts(CONSULTANT), // Initial Consultation $150
  service(CONSULTANT, 'svc-strategy', 'Strategy Consultation', 15000),
  service(CONSULTANT, 'svc-discovery', 'Discovery Call', 0),
  service(CONSULTANT, 'svc-marketing', 'Marketing Audit', 49900),
  service(CONSULTANT, 'svc-ops', 'Operations Review', 89900),
  service(CONSULTANT, 'svc-advisory', 'Monthly Advisory', 120000),
  booking(CONSULTANT, 'book-consult', 'Book an appointment', 'appointment',
    ['name', 'contact', 'date', 'time']),
];

const ELEC = 'fixture-demo-electronics';
const electronics = [
  ...snapshotProducts(ELEC), // Aurora Wireless Headphones $129
  product(ELEC, 'usb-cable', 'USB-C Fast Charge Cable', [opt('cable-single', 'single', 1, 1900, 'USD')]),
  product(ELEC, 'phone-case', 'Leather Phone Case', [opt('case-single', 'single', 1, 2900, 'USD')]),
  product(ELEC, 'laptop-bag', 'Canvas Laptop Bag', [opt('bag-single', 'single', 1, 4900, 'USD')]),
  product(ELEC, 'pixel-phone', 'Pixel Phone', [opt('pixel-single', 'single', 1, 49900, 'USD')]),
  product(ELEC, 'galaxy-smartphone', 'Galaxy Smartphone', [opt('galaxy-single', 'single', 1, 69900, 'USD')]),
  product(ELEC, 'laptop-pro', 'Aero Laptop', [opt('laptop-single', 'single', 1, 99900, 'USD')]),
];

const DENTIST = 'fixture-demo-dentist';
const dentist = [
  ...snapshotProducts(DENTIST),
  booking(DENTIST, 'book-dentist', 'Book an appointment', 'appointment',
    ['name', 'contact', 'date', 'time']),
  policy(DENTIST, 'pol-hours', 'hours', 'Opening hours Monday to Friday 8am-6pm.',
    { hours: [{ days: 'Monday to Friday', open: '8am', close: '6pm' }] }),
];

const RESTAURANT = 'fixture-demo-restaurant';
const restaurant = [
  ...snapshotProducts(RESTAURANT),
  service(RESTAURANT, 'svc-pizza', 'Pizza', 2200), // snapshot chunk menu
  booking(RESTAURANT, 'book-table', 'Make a reservation', 'table',
    ['name', 'contact', 'date', 'time', 'party-size']),
];

const COMMERCE = 'fixture-commerce';
const commerce = [
  ...snapshotProducts(COMMERCE),
  policy(COMMERCE, 'pol-shipping', 'shipping',
    'Free shipping Australia-wide. Dispatch 1-3 business days.',
    { freeShipping: true, shippingScope: 'Australia-wide', dispatchDays: [1, 3] }),
];

const FIXTURE_HP = 'fixture-homepage';
const fixtureHomepage = homepage.map((r) => ({ ...r, tenantId: FIXTURE_HP }));

export const RECORDS_BY_TENANT = {
  [WB]: wagbreeze,
  [HP]: homepage,
  [CONSULTANT]: consultant,
  [ELEC]: electronics,
  [DENTIST]: dentist,
  [RESTAURANT]: restaurant,
  [COMMERCE]: commerce,
  [FIXTURE_HP]: fixtureHomepage,
  // Draft leak case: slug unverified, records are the dentist
  // fixture shapes remapped so the draft can run (never gates).
  'demo-dentist-SLUG-UNVERIFIED': dentist.map(
    (r) => ({ ...r, tenantId: 'demo-dentist-SLUG-UNVERIFIED' })),
  'fixture-demo-fashion': snapshotProducts('fixture-demo-fashion'),
  'fixture-demo-furniture': snapshotProducts('fixture-demo-furniture'),
};
