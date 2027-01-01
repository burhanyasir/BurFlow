/**
 * Typed records Phase 1 slice A (2027-01-01) — schema/store.
 *
 * Spec §2/§5 Phase 1: five record kinds (product/service/plan/
 * policy/booking-option) on the tenant_catalogue table family,
 * additive kind/confidence/source_kind/payload columns,
 * ownerApproved alias, options-regrouping reader, and
 * conflict/approve/dismiss for all kinds reusing the catalogue
 * pattern. Flag BURFLOW_TYPED_PLAN_MODE defaults off; no
 * chat-path behaviour change (legacy catalogue reads exclude
 * typed kinds). Fixture data only — no live tenant facts.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { createRequire } from 'module';
// node:sqlite via createRequire (same pattern as
// catalogue-live-wiring-dec30): Vite predates the builtin.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import type { SqlDatabase } from '../db/types';
import {
  getCatalogueRows,
  syncCatalogueFromTexts,
} from '../catalogue/catalogue-store';
import {
  PlanRecord,
  PolicyRecord,
  ProductRecord,
  ServiceRecord,
  TypedRecordInput,
  canGroundClaim,
  confidenceForSourceShape,
  effectiveConfidence,
  flattenTypedRecord,
  markTypedConflicts,
  regroupTypedRows,
  typedIdentityId,
} from '../catalogue/typed-records';
import {
  approveTypedRecord,
  dismissTypedRecord,
  getTypedRecords,
  getTypedRows,
  listTypedConflicts,
  writeTypedRecords,
} from '../catalogue/typed-store';
import {
  parseTypedPlanMode,
  resolveTypedPlanMode,
} from '../catalogue/typed-plan-mode';

function memoryDb(): SqlDatabase {
  const raw = new DatabaseSync(':memory:');
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: () => void) => () => {
      raw.exec('BEGIN');
      try { fn(); raw.exec('COMMIT'); }
      catch (err) { raw.exec('ROLLBACK'); throw err; }
    },
  } as unknown as SqlDatabase;
}

const TENANT = 'fixture-tenant-a';
const OBSERVED = '2027-01-01T00:00:00.000Z';

function envelope(kind: TypedRecordInput['kind'], title: string) {
  return {
    tenantId: TENANT,
    kind,
    title,
    sourceUrl: 'https://fixture.example/page',
    sourceHash: 'fixture-hash',
    sourceKind: 'page-text' as const,
    observedAt: OBSERVED,
    validUntil: null,
    confidence: 0.9,
    ownerApproved: false,
  };
}

const plan = (monthly: number, annual: number): TypedRecordInput => ({
  ...envelope('plan', 'Pro'),
  kind: 'plan',
  planId: typedIdentityId('plan', 'Pro'),
  options: [
    { optionId: 'm', period: 'monthly', priceCents: monthly, currency: 'USD', caveat: null },
    { optionId: 'a', period: 'annual', priceCents: annual, currency: 'USD', caveat: 'billed annually' },
  ],
  features: ['Unlimited chats'],
  trialDays: 14,
  seatsIncluded: 3,
  perSeat: false,
});

const shippingPolicy = (statement: string, free: boolean): TypedRecordInput => ({
  ...envelope('policy', 'Shipping policy'),
  kind: 'policy',
  topic: 'shipping',
  freeShipping: free,
  shippingCents: free ? null : 995,
  currency: free ? null : 'AUD',
  shippingScope: 'Australia-wide',
  dispatchDays: [1, 3],
  deliveryDays: null,
  returnWindowDays: null,
  exchangeWindowDays: null,
  conditions: [],
  sale: null,
  hours: null,
  contact: null,
  statement,
  confidence: confidenceForSourceShape('policy-structured-line'),
});

describe('typed plan flag (spec §5.6)', () => {
  it('defaults off, invalid resolves off, override beats env', () => {
    expect(resolveTypedPlanMode({ env: {} })).toBe('off');
    expect(resolveTypedPlanMode({ env: { BURFLOW_TYPED_PLAN_MODE: 'banana' } })).toBe('off');
    expect(resolveTypedPlanMode({ env: { BURFLOW_TYPED_PLAN_MODE: 'shadow' } })).toBe('shadow');
    expect(resolveTypedPlanMode({
      env: { BURFLOW_TYPED_PLAN_MODE: 'live' },
      tenantOverride: 'off',
    })).toBe('off');
    expect(parseTypedPlanMode(' LIVE ')).toBe('live');
    expect(parseTypedPlanMode(null)).toBeNull();
  });
});

describe('confidence + grounding floor (spec §2.8)', () => {
  it('source-shape table and floor gate claims', () => {
    expect(confidenceForSourceShape('owner-entry')).toBe(1.0);
    expect(confidenceForSourceShape('description-only-price')).toBe(0.4);
    const base = {
      status: 'active' as const, validUntil: null,
      confidence: 0.6, ownerApproved: false,
    };
    expect(canGroundClaim(base)).toBe(false); // below 0.8 floor
    expect(canGroundClaim({ ...base, confidence: 0.9 })).toBe(true);
    expect(canGroundClaim({ ...base, confidence: 0.9, status: 'conflict' })).toBe(false);
    expect(canGroundClaim(
      { ...base, confidence: 0.9, validUntil: '2026-01-01T00:00:00.000Z' },
      OBSERVED)).toBe(false);
    // Owner approval grounds at 1.0, extracted value kept for audit.
    expect(effectiveConfidence(base)).toBe(0.6);
    expect(effectiveConfidence({ ...base, ownerApproved: true })).toBe(1.0);
    expect(canGroundClaim({ ...base, ownerApproved: true })).toBe(true);
  });
});

describe('typed store: write + regrouping reader, all kinds', () => {
  let db: SqlDatabase;
  beforeEach(() => { db = memoryDb(); });

  it('plan monthly+annual regroup on one record with trial/features', () => {
    const result = writeTypedRecords(db, TENANT, [plan(4900, 49000)]);
    expect(result).toMatchObject({ written: 2, records: 1, staleMarked: 0 });
    const records = getTypedRecords(db, TENANT, { kind: 'plan' });
    expect(records).toHaveLength(1);
    const pro = records[0] as PlanRecord;
    expect(pro.title).toBe('Pro');
    expect(pro.options.map((o) => [o.period, o.priceCents])).toEqual([
      ['monthly', 4900], ['annual', 49000],
    ]);
    expect(pro.options[1].caveat).toBe('billed annually');
    expect(pro.trialDays).toBe(14);
    expect(pro.features).toEqual(['Unlimited chats']);
    expect(pro.ownerApproved).toBe(false);
    expect(pro.confidence).toBe(0.9);
    expect(pro.sourceKind).toBe('page-text');
    expect(pro.status).toBe('active');
  });

  it('policy slots round-trip; null slots stay not-stated', () => {
    writeTypedRecords(db, TENANT, [
      shippingPolicy('Free shipping Australia-wide.', true),
    ]);
    const [policy] = getTypedRecords(db, TENANT, { kind: 'policy' }) as PolicyRecord[];
    expect(policy.topic).toBe('shipping');
    expect(policy.freeShipping).toBe(true);
    expect(policy.shippingCents).toBeNull();
    expect(policy.dispatchDays).toEqual([1, 3]);
    expect(policy.deliveryDays).toBeNull();
    expect(policy.statement).toBe('Free shipping Australia-wide.');
    expect(policy.confidence).toBe(0.85);
  });

  it('service quote-only + from options; booking-option request-only', () => {
    writeTypedRecords(db, TENANT, [
      {
        ...envelope('service', 'Initial consultation'),
        kind: 'service',
        serviceId: typedIdentityId('service', 'Initial consultation'),
        options: [
          { optionId: 'x', label: 'Initial consultation', priceCents: 8000, currency: 'AUD', priceBasis: 'from' },
          { optionId: 'y', label: 'Complex case review', priceCents: null, currency: null, priceBasis: 'quote-only' },
        ],
        durationMinutes: 45,
        bookingOptionId: null,
        description: null,
      },
      {
        ...envelope('booking-option', 'Book an appointment'),
        kind: 'booking-option',
        bookingKind: 'appointment',
        serviceId: typedIdentityId('service', 'Initial consultation'),
        fields: ['name', 'contact', 'date', 'time'],
        qualification: 'New or returning patient?',
        slotPolicy: { minLeadHours: 4, maxAdvanceDays: 60, capacityPerSlot: 1 },
        feeCents: null,
        currency: null,
        confirmation: 'request-only',
      },
    ]);
    const [service] = getTypedRecords(db, TENANT, { kind: 'service' }) as ServiceRecord[];
    expect(service.options.map((o) => [o.label, o.priceCents, o.priceBasis])).toEqual([
      ['Complex case review', null, 'quote-only'],
      ['Initial consultation', 8000, 'from'],
    ]);
    expect(service.durationMinutes).toBe(45);
    const [booking] = getTypedRecords(db, TENANT, { kind: 'booking-option' });
    expect(booking.kind).toBe('booking-option');
    if (booking.kind === 'booking-option') {
      expect(booking.bookingKind).toBe('appointment');
      expect(booking.fields).toEqual(['name', 'contact', 'date', 'time']);
      expect(booking.feeCents).toBeNull();
      expect(booking.confirmation).toBe('request-only');
    }
  });

  it('product options regroup with units/variant/compare-at', () => {
    writeTypedRecords(db, TENANT, [{
      ...envelope('product', 'Dog Cooling Vest'),
      kind: 'product',
      productId: typedIdentityId('product', 'Dog Cooling Vest'),
      sourceKind: 'shopify-feed',
      confidence: 0.95,
      options: [
        { optionId: 's', form: 'single', units: 1, variant: 'XS', priceCents: 5995, currency: 'AUD', compareAtCents: 8495, availability: 'in-stock' },
        { optionId: 'p', form: 'pack2', units: 2, variant: 'XS', priceCents: 9995, currency: 'AUD', compareAtCents: null, availability: 'in-stock' },
      ],
      compareAtCents: 8495,
      availability: 'in-stock',
      imageUrl: 'https://fixture.example/vest.png',
      buyUrl: 'https://fixture.example/products/vest',
      description: 'Cooling vest.',
    }]);
    const [product] = getTypedRecords(db, TENANT, { kind: 'product' }) as ProductRecord[];
    expect(product.options.map((o) => [o.form, o.units, o.priceCents])).toEqual([
      ['single', 1, 5995], ['pack2', 2, 9995],
    ]);
    expect(product.imageUrl).toContain('vest.png');
    expect(product.sourceKind).toBe('shopify-feed');
  });

  it('legacy catalogue rows read unchanged; typed kinds stay out of legacy reads', () => {
    syncCatalogueFromTexts(db, TENANT, [{
      url: 'https://fixture.example/products/vest',
      text: 'Product: Dog Cooling Vest\n'
        + 'Variant: XS / Single | Price: AUD 59.95\n'
        + 'Variant: XS / 2-Pack | Price: AUD 99.95\n'
        + 'Service: Grooming\nPrice: AUD 45.00',
    }], { currencyHint: 'AUD' });
    writeTypedRecords(db, TENANT, [plan(4900, 49000)]);

    // Legacy quote surface: product+service only, plan excluded.
    const legacy = getCatalogueRows(db, TENANT);
    expect(legacy.map((r) => r.form).sort()).toEqual(['pack2', 'service', 'single']);
    expect(legacy.every((r) => r.ownerApproved === r.approvedByOwner)).toBe(true);

    // Typed reader regroups legacy rows with labelled defaults.
    const products = getTypedRecords(db, TENANT, { kind: 'product' }) as ProductRecord[];
    expect(products).toHaveLength(1);
    expect(products[0].options).toHaveLength(2);
    expect(products[0].confidence).toBe(0.9);
    expect(products[0].sourceKind).toBe('page-text');
    const services = getTypedRecords(db, TENANT, { kind: 'service' }) as ServiceRecord[];
    expect(services).toHaveLength(1);
    expect(services[0].options[0].priceCents).toBe(4500);
  });

  it('empty batch writes nothing and stales nothing', () => {
    writeTypedRecords(db, TENANT, [plan(4900, 49000)]);
    expect(writeTypedRecords(db, TENANT, []))
      .toMatchObject({ written: 0, staleMarked: 0 });
    expect(getTypedRecords(db, TENANT, { kind: 'plan' })).toHaveLength(1);
  });

  it('rescan stale-marks unobserved rows, preserves owner approval', () => {
    writeTypedRecords(db, TENANT, [plan(4900, 49000)]);
    const monthly = getTypedRows(db, TENANT, { kind: 'plan' })
      .find((r) => r.form === 'monthly')!;
    approveTypedRecord(db, TENANT, monthly.id);
    // Rescan with a changed monthly price: approved row survives,
    // new price conflicts against it; annual re-observed as-is.
    const result = writeTypedRecords(db, TENANT, [plan(5900, 49000)]);
    expect(result.staleMarked).toBe(0);
    const rows = getTypedRows(db, TENANT, { kind: 'plan' });
    const approved = rows.find((r) => r.id === monthly.id)!;
    expect(approved.ownerApproved).toBe(true);
    expect(approved.status).toBe('active');
    const fresh = rows.find((r) => r.form === 'monthly' && r.id !== monthly.id)!;
    expect(fresh.status).toBe('conflict');
    // One approved value resolves the owner queue.
    expect(listTypedConflicts(db, TENANT)).toEqual([]);
  });

  it('validation rejects bad money/confidence; cross-tenant write throws', () => {
    expect(() => writeTypedRecords(db, TENANT, [plan(49.5, 49000)]))
      .toThrow(/priceCents/);
    const badCurrency = plan(4900, 49000);
    (badCurrency as PlanRecord).options[0].currency = 'WAS';
    expect(() => writeTypedRecords(db, TENANT, [badCurrency]))
      .toThrow(/ISO 4217/);
    expect(() => writeTypedRecords(db, TENANT, [
      { ...plan(4900, 49000), confidence: 1.5 },
    ])).toThrow(/confidence/);
    expect(() => writeTypedRecords(db, 'fixture-tenant-b', [plan(4900, 49000)]))
      .toThrow(/tenant mismatch/);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });
});

describe('conflict / approve / dismiss — all kinds', () => {
  let db: SqlDatabase;
  beforeEach(() => { db = memoryDb(); });

  it('conflicting plan ladders conflict; approve resolves; dismiss stales', () => {
    // One scan batch, two pages listing different ladders for
    // the same plan (a later rescan would stale-mark instead —
    // catalogue semantics; conflicts are within-scan/approved).
    writeTypedRecords(db, TENANT, [
      plan(4900, 49000),
      { ...plan(7900, 49000), sourceUrl: 'https://fixture.example/pricing-old' },
    ]);
    const queue = listTypedConflicts(db, TENANT);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ kind: 'plan', form: 'monthly', currency: 'USD' });
    expect(queue[0].rows.map((r) => r.priceCents).sort()).toEqual([4900, 7900]);
    const [record] = getTypedRecords(db, TENANT, { kind: 'plan' });
    expect(record.status).toBe('conflict');
    expect(canGroundClaim(record)).toBe(false);

    const winner = queue[0].rows.find((r) => r.priceCents === 4900)!;
    const approved = approveTypedRecord(db, TENANT, winner.id)!;
    expect(approved.ownerApproved).toBe(true);
    expect(approved.status).toBe('active');
    expect(listTypedConflicts(db, TENANT)).toEqual([]);

    const loser = queue[0].rows.find((r) => r.priceCents === 7900)!;
    expect(dismissTypedRecord(db, TENANT, loser.id)?.status).toBe('stale');
    const [after] = getTypedRecords(db, TENANT, { kind: 'plan' }) as PlanRecord[];
    expect(after.status).toBe('active');
    expect(after.options.find((o) => o.period === 'monthly')?.priceCents).toBe(4900);
  });

  it('differing policy statements for one topic conflict (unpriced)', () => {
    writeTypedRecords(db, TENANT, [
      shippingPolicy('Free shipping Australia-wide.', true),
      {
        ...shippingPolicy('Shipping is A$9.95 Australia-wide.', false),
        sourceUrl: 'https://fixture.example/shipping-old',
      },
    ]);
    const queue = listTypedConflicts(db, TENANT);
    expect(queue).toHaveLength(1);
    expect(queue[0].kind).toBe('policy');
    const [policy] = getTypedRecords(db, TENANT, { kind: 'policy' });
    expect(policy.status).toBe('conflict');
  });

  it('tenant isolation: foreign approve/dismiss null, reads empty', () => {
    writeTypedRecords(db, TENANT, [plan(4900, 49000)]);
    const row = getTypedRows(db, TENANT, { kind: 'plan' })[0];
    expect(approveTypedRecord(db, 'fixture-tenant-b', row.id)).toBeNull();
    expect(dismissTypedRecord(db, 'fixture-tenant-b', row.id)).toBeNull();
    expect(getTypedRecords(db, 'fixture-tenant-b')).toEqual([]);
    expect(listTypedConflicts(db, 'fixture-tenant-b')).toEqual([]);
    // Original untouched.
    expect(getTypedRows(db, TENANT, { kind: 'plan' })[0].ownerApproved).toBe(false);
  });
});

describe('legacy SQLite schema upgrade', () => {
  it('pre-typed table rebuilds, rows + approval preserved', () => {
    const db = memoryDb();
    db.exec(`
      CREATE TABLE tenant_catalogue (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL, title TEXT NOT NULL,
        form TEXT NOT NULL CHECK (
          form IN ('single', 'service', 'menu')
          OR (form LIKE 'pack%' AND CAST(substr(form, 5) AS INTEGER) >= 2)),
        variant TEXT,
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        currency TEXT NOT NULL,
        compare_at_cents INTEGER,
        source_url TEXT, source_hash TEXT NOT NULL,
        observed_at TEXT NOT NULL, valid_until TEXT,
        approved_by_owner INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'conflict', 'stale')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO tenant_catalogue VALUES (
        'legacy1', '${TENANT}', 'dog cooling vest', 'Dog Cooling Vest',
        'single', 'XS', 5995, 'AUD', 8495, 'https://fixture.example/vest',
        'hash', '${OBSERVED}', NULL, 1, 'active', '${OBSERVED}', '${OBSERVED}');
      INSERT INTO tenant_catalogue VALUES (
        'legacy2', '${TENANT}', 'grooming', 'Grooming',
        'service', NULL, 4500, 'AUD', NULL, NULL,
        'hash', '${OBSERVED}', NULL, 0, 'active', '${OBSERVED}', '${OBSERVED}');
    `);
    const products = getTypedRecords(db, TENANT, { kind: 'product' }) as ProductRecord[];
    expect(products).toHaveLength(1);
    expect(products[0].options[0].priceCents).toBe(5995);
    expect(products[0].ownerApproved).toBe(true);
    const services = getTypedRecords(db, TENANT, { kind: 'service' }) as ServiceRecord[];
    expect(services).toHaveLength(1);
    expect(services[0].options[0].priceCents).toBe(4500);
    // Typed writes work on the upgraded table.
    writeTypedRecords(db, TENANT, [plan(4900, 49000)]);
    expect(getTypedRecords(db, TENANT, { kind: 'plan' })).toHaveLength(1);
  });
});

describe('pure flatten/regroup/conflict', () => {
  it('round-trips and size variants at different prices do not conflict', () => {
    const record: TypedRecordInput = {
      ...envelope('product', 'Vest'),
      kind: 'product',
      productId: 'vest',
      options: [
        { optionId: 'a', form: 'single', units: 1, variant: 'XS', priceCents: 5995, currency: 'AUD', compareAtCents: null, availability: 'unknown' },
        { optionId: 'b', form: 'single', units: 1, variant: 'XL', priceCents: 6495, currency: 'AUD', compareAtCents: null, availability: 'unknown' },
      ],
      compareAtCents: null, availability: 'unknown',
      imageUrl: null, buyUrl: null, description: null,
    };
    const rows = flattenTypedRecord(record);
    expect(markTypedConflicts(rows).conflicts).toEqual([]);
    const [regrouped] = regroupTypedRows(rows) as ProductRecord[];
    expect(regrouped.options.map((o) => o.variant)).toEqual(['XL', 'XS']) // variant-alphabetical;
    // Deterministic ids: same fact re-observed, same row id.
    expect(flattenTypedRecord(record).map((r) => r.id))
      .toEqual(rows.map((r) => r.id));
  });
});
