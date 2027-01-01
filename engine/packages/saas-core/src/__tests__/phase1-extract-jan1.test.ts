/**
 * Phase 1 slice B — scan-time Plan/Policy/BookingOption extractors
 * (spec phase0-freeze-typed-spec-2027-01-01 §2.4-2.8, §5).
 * Fixtures are labelled shapes, not live tenant data. Hard shapes:
 * duplicate/conflicting ladders, annual monthly-equivalent,
 * conditional free shipping, named sale with no end date,
 * description-only pack price, fragment titles, bare-$ currency.
 */
import { describe, it, expect } from 'vitest';
import {
  canGroundClaim,
  CONFIDENCE,
  effectiveConfidence,
  extractTypedRecords,
  fragmentReason,
  QUOTE_CONFIDENCE_FLOOR,
} from '../catalogue/typed-extractors';

const OPTS = {
  tenantId: 'fixture-tenant',
  currencyHint: 'USD',
  sourceUrl: 'https://example.test/pricing',
  observedAt: '2027-01-01T00:00:00.000Z',
  referenceDate: new Date('2027-01-01T00:00:00.000Z'),
};

describe('plan extraction (§2.4)', () => {
  it('monthly + annual + caveat on ONE record, trial/seats/features listed only', () => {
    const r = extractTypedRecords([
      'Plan: Starter',
      'Monthly price: USD 29',
      'Annual price: USD 290/year (billed annually)',
      'Features: AI sales agent; Visitor tracking',
      '- Lead capture',
      'Trial: 14 days',
      'Seats included: 5',
    ].join('\n'), OPTS);
    expect(r.plans).toHaveLength(1);
    const plan = r.plans[0];
    expect(plan.planId).toBe('starter');
    expect(plan.options).toEqual([
      expect.objectContaining({ period: 'monthly', priceCents: 2900, currency: 'USD' }),
      expect.objectContaining({
        period: 'annual', priceCents: 29000, caveat: 'billed annually',
      }),
    ]);
    expect(plan.features).toContain('Visitor tracking');
    expect(plan.features).toContain('Lead capture');
    expect(plan.trialDays).toBe(14);
    expect(plan.seatsIncluded).toBe(5);
    expect(plan.perSeat).toBe(false);
    expect(plan.confidence).toBe(CONFIDENCE.labelledExplicitCurrency);
    expect(canGroundClaim(plan)).toBe(true);
  });

  it('free plan $0 mints a 0-cent option; unlisted trial stays null', () => {
    const r = extractTypedRecords('Plan: Free\nMonthly price: USD 0', OPTS);
    expect(r.plans[0].options[0].priceCents).toBe(0);
    expect(r.plans[0].trialDays).toBeNull();
  });

  it('bare $ resolves via hint at hint confidence; no hint = skip + queue', () => {
    const hinted = extractTypedRecords('Plan: Pro\nPrice: $49/month', OPTS);
    expect(hinted.plans[0].options[0]).toMatchObject({ priceCents: 4900, currency: 'USD' });
    expect(hinted.plans[0].confidence).toBe(CONFIDENCE.labelledCurrencyHint);
    const bare = extractTypedRecords('Plan: Pro\nPrice: $49/month',
      { ...OPTS, currencyHint: undefined });
    expect(bare.plans).toHaveLength(0);
    expect(bare.skipped.byReason['plan-price-unresolved-currency']).toBe(1);
    expect(bare.ownerReviewQueue[0].reason).toBe('unresolved-currency');
  });

  it('conflicting duplicate ladders conflict, never a silent winner', () => {
    const r = extractTypedRecords([
      'Plan: Growth\nMonthly price: USD 79',
      'Plan: Growth\nMonthly price: USD 29',
    ].join('\n\n'), OPTS);
    expect(r.plans).toHaveLength(2);
    expect(r.plans.every((p) => p.status === 'conflict')).toBe(true);
    expect(r.conflicts).toEqual([
      expect.objectContaining({ kind: 'plan', slot: 'monthly', values: ['2900', '7900'] }),
    ]);
    expect(r.plans.every((p) => !canGroundClaim(p))).toBe(true);
  });

  it('monthly on one page + annual on another merges into one plan', () => {
    const r = extractTypedRecords([
      'Plan: Pro\nMonthly price: USD 49',
      'Plan: Pro\nAnnual price: USD 490/year',
    ].join('\n\n'), OPTS);
    expect(r.plans).toHaveLength(1);
    expect(r.plans[0].options.map((o) => o.period).sort())
      .toEqual(['annual', 'monthly']);
    expect(r.conflicts).toHaveLength(0);
  });

  it('annual monthly-equivalent is queued, never minted as annual total', () => {
    const r = extractTypedRecords(
      'Plan: Pro\nAnnual price: USD 24/month billed annually', OPTS);
    expect(r.plans).toHaveLength(0);
    expect(r.ownerReviewQueue[0].reason).toBe('annual-monthly-equivalent');
  });

  it('range and period-less prices are skipped + counted', () => {
    const r = extractTypedRecords([
      'Plan: Team\nMonthly price: USD 29 - USD 49',
      'Plan: Solo\nPrice: USD 19',
    ].join('\n\n'), OPTS);
    expect(r.plans).toHaveLength(0);
    expect(r.skipped.byReason['plan-price-range']).toBe(1);
    expect(r.skipped.byReason['plan-price-no-period']).toBe(1);
  });

  it('structured pricing line + per-seat; shipping line is not a plan', () => {
    const r = extractTypedRecords([
      'Advanced plan: USD 99/month per seat',
      'Shipping: USD 9/month',
    ].join('\n'), OPTS);
    expect(r.plans).toHaveLength(1);
    expect(r.plans[0]).toMatchObject({ planId: 'advanced', perSeat: true });
    expect(r.plans[0].confidence).toBe(CONFIDENCE.structuredLine);
  });

  it('description-only plan price: 0.4 record below floor + owner queue', () => {
    const r = extractTypedRecords([
      'Plan: Starter',
      'Description: Starter is USD 29/month for small stores.',
    ].join('\n'), OPTS);
    expect(r.plans).toHaveLength(1);
    expect(r.plans[0].confidence).toBe(CONFIDENCE.descriptionOnlyPrice);
    expect(r.plans[0].confidence).toBeLessThan(QUOTE_CONFIDENCE_FLOOR);
    expect(canGroundClaim(r.plans[0])).toBe(false);
    expect(r.ownerReviewQueue).toEqual([
      expect.objectContaining({
        reason: 'description-only-price', priceCents: 2900, currency: 'USD',
      }),
    ]);
  });
});

describe('policy extraction (§2.5)', () => {
  it('labelled shipping/returns slots; unstated slots stay null', () => {
    const r = extractTypedRecords([
      'Shipping policy: Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
      'Returns policy: Returns within 30 days with proof of purchase.',
    ].join('\n'), { ...OPTS, currencyHint: 'AUD' });
    const shipping = r.policies.find((p) => p.topic === 'shipping');
    expect(shipping).toMatchObject({
      freeShipping: true, shippingScope: 'Australia-wide',
      dispatchDays: [1, 3], deliveryDays: null, returnWindowDays: null,
    });
    expect(shipping?.confidence).toBe(CONFIDENCE.policyStructuredLine);
    const returns = r.policies.find((p) => p.topic === 'returns');
    expect(returns?.returnWindowDays).toBe(30);
    expect(returns?.freeShipping).toBeNull();
  });

  it('conditional free shipping is a condition, never freeShipping:true', () => {
    const r = extractTypedRecords(
      'Shipping policy: Free shipping on orders over AUD 100.',
      { ...OPTS, currencyHint: 'AUD' });
    expect(r.policies[0].freeShipping).toBeNull();
    expect(r.policies[0].conditions.join(' ')).toMatch(/over AUD 100/);
  });

  it('shipping fee denominates; within-N dispatch is [0,N] not [N,N]', () => {
    const r = extractTypedRecords(
      'Policy: Shipping\nShipping is AUD 9.95. Dispatched within 2 business days. Delivery in 5-7 business days.',
      { ...OPTS, currencyHint: 'AUD' });
    expect(r.policies[0]).toMatchObject({
      freeShipping: false, shippingCents: 995, currency: 'AUD',
      dispatchDays: [0, 2], deliveryDays: [5, 7],
    });
  });

  it('structured SaleRecord -> policy.sale with timezone + validUntil', () => {
    const r = extractTypedRecords([
      'Sale policy: Christmas Sale ends 31 Dec 2026 11:59pm AEDT.',
      'Sale ends at: 2026-12-31T23:59:00+11:00',
      'Sale timezone: Australia/Sydney',
    ].join('\n'), OPTS);
    const sale = r.policies.find((p) => p.topic === 'sale');
    expect(sale?.sale).toMatchObject({
      name: 'Christmas Sale', timezone: 'Australia/Sydney', autoExtend: false,
    });
    expect(sale?.sale?.endsAt).toBe('2026-12-31T12:59:00.000Z');
    expect(sale?.validUntil).toBe(sale?.sale?.endsAt);
    expect(sale?.confidence).toBe(CONFIDENCE.policyStructuredLine);
  });

  it('named sale with no published end: endsAt null, no deadline minted', () => {
    const r = extractTypedRecords(
      'Summer Sale is on — free shipping Australia-wide.',
      { ...OPTS, currencyHint: 'AUD' });
    const sale = r.policies.find((p) => p.topic === 'sale');
    expect(sale?.sale).toMatchObject({ name: 'Summer Sale', endsAt: null });
    expect(sale?.freeShipping).toBe(true);
    expect(sale?.validUntil).toBeNull();
  });

  it('prose policy slots are 0.6 and cannot ground a claim', () => {
    const r = extractTypedRecords(
      'We offer free shipping on every order. Returns within 14 days are accepted.',
      OPTS);
    expect(r.policies.length).toBeGreaterThanOrEqual(1);
    expect(r.policies.every((p) => p.confidence === CONFIDENCE.policyProse)).toBe(true);
    expect(r.policies.every((p) => !canGroundClaim(p))).toBe(true);
  });

  it('disagreeing return windows conflict; owner entry resolves at 1.0', () => {
    const r = extractTypedRecords([
      'Returns policy: Returns within 30 days.',
      'Returns policy: Returns within 14 days.',
    ].join('\n'), OPTS);
    expect(r.policies).toHaveLength(2);
    expect(r.policies.every((p) => p.status === 'conflict')).toBe(true);
    expect(r.conflicts[0]).toMatchObject({ kind: 'policy', slot: 'returnWindowDays' });

    const owner = extractTypedRecords(
      'Returns policy: Returns within 30 days.',
      { ...OPTS, sourceKind: 'owner-entry' });
    expect(owner.policies[0].ownerApproved).toBe(true);
    expect(effectiveConfidence(owner.policies[0])).toBe(1.0);
  });

  it('business block: contact + hours slots from JSON-LD grammar', () => {
    const r = extractTypedRecords([
      'Business: Bright Smiles Dental',
      'Phone: +61 2 5550 1234',
      'Email: hello@example.test',
      'Opening hours: Mon-Fri 9:00-17:00; Sat 10:00-14:00',
    ].join('\n'), { ...OPTS, sourceKind: 'json-ld' });
    const contact = r.policies.find((p) => p.topic === 'contact');
    expect(contact?.contact).toMatchObject({
      email: 'hello@example.test', phone: '+61 2 5550 1234',
    });
    expect(contact?.confidence).toBe(CONFIDENCE.feedOrJsonLd);
    const hours = r.policies.find((p) => p.topic === 'hours');
    expect(hours?.hours).toEqual([
      { days: 'Mon-Fri', open: '9:00', close: '17:00' },
      { days: 'Sat', open: '10:00', close: '14:00' },
    ]);
  });
});

describe('booking option extraction (§2.6)', () => {
  it('labelled booking: fields, qualification, fee, slot policy, request-only', () => {
    const r = extractTypedRecords([
      'Booking: Book a demo',
      'Fields: name, contact, date, time',
      'Qualification: How many visitors does your store get?',
      'Fee: USD 20',
      'Min lead hours: 24',
      'Capacity per slot: 2',
    ].join('\n'), OPTS);
    expect(r.bookingOptions).toHaveLength(1);
    expect(r.bookingOptions[0]).toMatchObject({
      bookingKind: 'demo',
      fields: ['name', 'contact', 'date', 'time'],
      qualification: 'How many visitors does your store get?',
      feeCents: 2000, currency: 'USD',
      slotPolicy: { minLeadHours: 24, maxAdvanceDays: null, capacityPerSlot: 2 },
      confirmation: 'request-only',
    });
  });

  it('CTA lines mint options with default fields; table gets party-size', () => {
    const r = extractTypedRecords('Book a demo\nReserve a table', OPTS);
    expect(r.bookingOptions.map((b) => b.bookingKind).sort())
      .toEqual(['demo', 'table']);
    const table = r.bookingOptions.find((b) => b.bookingKind === 'table');
    expect(table?.fields).toContain('party-size');
    expect(table?.feeCents).toBeNull();
    expect(table?.slotPolicy).toBeNull();
  });

  it('"Book now" with no kind noun is skipped, kind never invented', () => {
    const r = extractTypedRecords('Book now', OPTS);
    expect(r.bookingOptions).toHaveLength(0);
    expect(r.skipped.byReason['booking-kind-unknown']).toBe(1);
  });

  it('service-specific appointment links serviceId', () => {
    const r = extractTypedRecords([
      'Booking option: Appointment',
      'Service booked: Teeth Cleaning',
    ].join('\n'), OPTS);
    expect(r.bookingOptions[0]).toMatchObject({
      bookingKind: 'appointment', serviceId: 'teeth cleaning',
    });
  });
});

describe('fragments + description-only anchors (§2.7, §2.1)', () => {
  it('fragment shapes classify', () => {
    expect(fragmentReason('— Wet, muddy paws')).toBe('fragment-dash-first');
    expect(fragmentReason('Our Services')).toBe('fragment-heading-only');
    expect(fragmentReason('Cooling Vest for…')).toBe('fragment-truncated');
    expect(fragmentReason('What details should I include?')).toBe('fragment-faq-tool');
    expect(fragmentReason('Lead Leak Calculator | BurFlow')).toBe('fragment-faq-tool');
    expect(fragmentReason('Dog Cooling Vest')).toBeNull();
  });

  it('priceless fragment merges into same-source superset; others drop counted', () => {
    const r = extractTypedRecords([
      'Product: Dog Cooling Vest',
      'Price: AUD 59.95',
      '',
      'Product: — Cooling Vest',
      'Description: Keeps dogs cool on hot walks.',
      '',
      'Service: Our Services',
      'Description: Everything we do.',
      '',
      'Product: — Wet, muddy paws',
      'Price: AUD 10.00',
    ].join('\n'), { ...OPTS, currencyHint: 'AUD' });
    expect(r.fragments.merged).toBe(1);
    expect(r.fragments.dropped).toBe(2);
    expect(r.fragments.byReason['fragment-heading-only']).toBe(1);
    expect(r.fragments.byReason['fragment-dash-first']).toBe(1);
  });

  it('description-only pack price queues at 0.4 (6e274d4f shape)', () => {
    const r = extractTypedRecords([
      'Product: Cooling Bandana 2-Pack',
      'Description: The 2-pack is AUD 49.90, great for two dogs.',
    ].join('\n'), { ...OPTS, currencyHint: 'AUD' });
    expect(r.ownerReviewQueue).toEqual([
      expect.objectContaining({
        reason: 'description-only-price', kind: 'product',
        title: 'Cooling Bandana 2-Pack', priceCents: 4990, currency: 'AUD',
        confidence: CONFIDENCE.descriptionOnlyPrice,
      }),
    ]);
  });

  it('compare-at figure in description does not queue as the price', () => {
    const r = extractTypedRecords([
      'Product: Dog Cooling Vest',
      'Description: Was AUD 84.95, now on sale.',
    ].join('\n'), { ...OPTS, currencyHint: 'AUD' });
    expect(r.ownerReviewQueue).toHaveLength(0);
  });

  it('same fact re-observed dedupes by id; ids are tenant-bound', () => {
    const text = 'Plan: Starter\nMonthly price: USD 29';
    const a = extractTypedRecords(`${text}\n\n${text}`, OPTS);
    expect(a.plans).toHaveLength(1);
    const b = extractTypedRecords(text, { ...OPTS, tenantId: 'other-tenant' });
    expect(b.plans[0].id).not.toBe(a.plans[0].id);
    expect(b.plans[0].tenantId).toBe('other-tenant');
  });
});

describe('hard shapes II', () => {
  it('published weekly auto-extend -> autoExtend true, validUntil open', () => {
    const r = extractTypedRecords([
      'Sale policy: Summer Sale current period ends 7 Jan 2027 11:59pm AEDT, extended week to week.',
      'Sale ends at: 2027-01-07T23:59:00+11:00',
      'Sale timezone: Australia/Sydney',
      'Sale auto-extends: weekly',
    ].join('\n'), OPTS);
    const sale = r.policies.find((p) => p.topic === 'sale');
    expect(sale?.sale?.autoExtend).toBe(true);
    expect(sale?.validUntil).toBeNull();
  });

  it('two different sale ends conflict; expired sale cannot ground', () => {
    const r = extractTypedRecords([
      'Sale policy: Summer Sale ends 7 Jan 2027.',
      'Sale ends at: 2027-01-07T23:59:00+11:00',
      '',
      'Sale policy: Summer Sale ends 14 Jan 2027.',
      'Sale ends at: 2027-01-14T23:59:00+11:00',
    ].join('\n'), OPTS);
    expect(r.conflicts.some((c) => c.slot === 'sale.endsAt')).toBe(true);
    const expired = extractTypedRecords([
      'Sale policy: Christmas Sale ends 31 Dec 2026.',
      'Sale ends at: 2026-12-31T23:59:00+11:00',
    ].join('\n'), OPTS);
    expect(canGroundClaim(expired.policies[0], '2027-01-01T00:00:00.000Z')).toBe(false);
  });

  it('exchange window + warranty statement-only policy', () => {
    const r = extractTypedRecords([
      'Exchange policy: Wrong-size exchange within 30 days.',
      'Warranty policy: 2-year warranty on manufacturing faults.',
    ].join('\n'), OPTS);
    expect(r.policies.find((p) => p.topic === 'exchange')?.exchangeWindowDays).toBe(30);
    const warranty = r.policies.find((p) => p.topic === 'warranty');
    expect(warranty?.statement).toMatch(/2-year warranty/);
    expect(warranty?.returnWindowDays).toBeNull();
  });

  it('two owner-approved ladders disagreeing: both active, conflict reported', () => {
    const r = extractTypedRecords([
      'Plan: Pro\nMonthly price: USD 49',
      'Plan: Pro\nMonthly price: USD 59',
    ].join('\n\n'), { ...OPTS, sourceKind: 'owner-entry' });
    expect(r.plans).toHaveLength(2);
    expect(r.plans.every((p) => p.status === 'active')).toBe(true);
    expect(r.conflicts).toHaveLength(1);
    expect(r.plans[0].confidence).toBe(CONFIDENCE.ownerEntry);
  });

  it('json-ld plan confidence 0.95; booking fee conflict', () => {
    const plan = extractTypedRecords('Plan: Pro\nMonthly price: USD 49',
      { ...OPTS, sourceKind: 'json-ld' });
    expect(plan.plans[0].confidence).toBe(CONFIDENCE.feedOrJsonLd);
    const r = extractTypedRecords([
      'Booking: Book a demo\nFee: USD 20',
      'Booking: Book a demo\nFee: USD 30',
    ].join('\n\n'), OPTS);
    expect(r.bookingOptions).toHaveLength(2);
    expect(r.bookingOptions.every((b) => b.status === 'conflict')).toBe(true);
    expect(r.conflicts[0]).toMatchObject({ kind: 'booking-option', slot: 'fee' });
  });

  it('handle + contact page slots; subset duplicate title is not a fragment', () => {
    const r = extractTypedRecords([
      'Business: WagBreeze',
      'Instagram: @wagbreeze.au',
      'Contact page: https://example.test/contact',
      '',
      'Product: Dog Cooling Vest',
      'Price: AUD 59.95',
      '',
      'Product: Cooling Vest',
      'Price: AUD 59.95',
    ].join('\n'), { ...OPTS, currencyHint: 'AUD' });
    expect(r.policies[0].contact).toMatchObject({
      handle: '@wagbreeze.au',
      contactPageUrl: 'https://example.test/contact',
    });
    expect(r.fragments).toMatchObject({ merged: 0, dropped: 0 });
  });
});
