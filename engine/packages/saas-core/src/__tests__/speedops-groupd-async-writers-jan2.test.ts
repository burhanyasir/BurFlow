/**
 * Speed/ops group D jan2 — async batched catalogue/typed writers.
 *
 * Live class: scan-time syncCatalogueFromTexts +
 * syncTypedRecordsFromTexts ran per-row upsert + per-row status
 * UPDATE on the Atomics.wait bridge inside the API process, so a
 * rescan during traffic froze every visitor (lag recentMax 5.8s
 * 1 Jan). The async twins must be semantically identical to sync
 * (stale/conflict/owner-approval/cross-tenant rollback/empty
 * no-op/mode-off no-op) while writing multi-row batches on the
 * pool. Fixture data only.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import { AsyncSqliteDatabase } from '../db/async-sqlite';
import {
  ensureCatalogueSchema,
  getCatalogueRows,
  syncCatalogueFromTexts,
  syncCatalogueFromTextsAsync,
  writeCatalogueScanAsync,
} from '../catalogue/catalogue-store';
import {
  getTypedRecords,
  writeTypedRecords,
  writeTypedRecordsAsync,
} from '../catalogue/typed-store';
import { syncTypedRecordsFromTextsAsync } from '../catalogue/typed-extract-store';
import {
  TypedRecordInput,
  typedIdentityId,
} from '../catalogue/typed-records';

const TENANT = 'fixture-tenant-groupd';
const OTHER = 'fixture-tenant-groupd-other';
const OBSERVED = '2027-01-02T00:00:00.000Z';

const VEST = [
  'Product: Dog Cooling Vest',
  'URL: https://fixture.example/products/dog-cooling-vest',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');

const VEST_NEW_PRICE = VEST.replace('AUD 59.95', 'AUD 64.95');

const PRICING = [
  'Plan: Starter',
  'Monthly price: USD 29',
  'Annual price: USD 290/year (billed annually)',
  'Trial: 14 days',
].join('\n');

const plan: TypedRecordInput = {
  tenantId: TENANT,
  kind: 'plan',
  title: 'Pro',
  sourceUrl: 'https://fixture.example/pricing',
  sourceHash: 'fixture-hash',
  sourceKind: 'page-text',
  observedAt: OBSERVED,
  validUntil: null,
  confidence: 0.9,
  ownerApproved: false,
  planId: typedIdentityId('plan', 'Pro'),
  options: [
    { optionId: 'm', period: 'monthly', priceCents: 4900, currency: 'USD', caveat: null },
    { optionId: 'a', period: 'annual', priceCents: 49000, currency: 'USD', caveat: null },
  ],
  features: ['Unlimited chats'],
  trialDays: 14,
  seatsIncluded: 3,
  perSeat: false,
};

const stripTimes = (rows: any[]) => rows.map(
  ({ observedAt, ...rest }) => rest);

describe('group D jan2: async catalogue writer', () => {
  let db: ReturnType<typeof createDatabase>;
  let asyncDb: AsyncSqliteDatabase;
  beforeEach(() => {
    db = createDatabase(':memory:');
    asyncDb = new AsyncSqliteDatabase(db);
    ensureCatalogueSchema(db);
  });

  it('async write equals sync write (rows, tenant isolation)', async () => {
    const syncDb = createDatabase(':memory:');
    syncCatalogueFromTexts(syncDb, TENANT, [{ text: VEST }], { currencyHint: 'AUD' });
    const result = await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, [{ text: VEST }], { currencyHint: 'AUD' });
    expect(result.written).toBeGreaterThan(0);
    expect(stripTimes(getCatalogueRows(db, TENANT, { limit: 1000 })))
      .toEqual(stripTimes(getCatalogueRows(syncDb, TENANT, { limit: 1000 })));
    expect(getCatalogueRows(db, OTHER, { limit: 1000 })).toEqual([]);
  });

  it('rescan stales unobserved rows and recomputes conflicts like sync', async () => {
    await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, [{ text: VEST }], { currencyHint: 'AUD' });
    // Same product, new single price + pack dropped from the scan.
    const singleOnly = [
      'Product: Dog Cooling Vest',
      'URL: https://fixture.example/products/dog-cooling-vest',
      'Variant: XS / Single | Price: AUD 64.95 | Availability: In stock',
    ].join('\n');
    const result = await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, [{ text: singleOnly }], { currencyHint: 'AUD' });
    expect(result.staleMarked).toBeGreaterThan(0);
    const rows = getCatalogueRows(db, TENANT, { limit: 1000 });
    expect(rows.some((r) => r.status === 'stale')).toBe(true);
    expect(rows.filter((r) => r.status === 'active')
      .map((r) => r.priceCents)).toContain(6495);
  });

  it('empty parse writes nothing and stales nothing', async () => {
    await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, [{ text: VEST }], { currencyHint: 'AUD' });
    const before = getCatalogueRows(db, TENANT, { limit: 1000 });
    const result = await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, [{ text: 'no records here' }]);
    expect(result).toMatchObject({ written: 0, parsed: 0, staleMarked: 0 });
    expect(getCatalogueRows(db, TENANT, { limit: 1000 })).toEqual(before);
  });

  it('cross-tenant row id rolls the whole batch back', async () => {
    await syncCatalogueFromTextsAsync(
      asyncDb, OTHER, [{ text: VEST }], { currencyHint: 'AUD' });
    const foreign = getCatalogueRows(db, OTHER, { limit: 1000 });
    expect(foreign.length).toBeGreaterThan(0);
    // Reuse the other tenant's row id under this tenant.
    const forged = {
      id: foreign[0].id,
      tenantId: TENANT,
      productId: foreign[0].productId,
      title: 'Forged',
      form: foreign[0].form,
      variant: foreign[0].variant,
      priceCents: 1,
      currency: 'AUD',
      compareAtCents: null,
      sourceUrl: null,
      sourceHash: 'forged',
      observedAt: OBSERVED,
      validUntil: null,
      approvedByOwner: false,
    } as any;
    await expect(writeCatalogueScanAsync(asyncDb, TENANT, [forged]))
      .rejects.toThrow(/another tenant/);
    expect(getCatalogueRows(db, TENANT, { limit: 1000 })).toEqual([]);
    expect(getCatalogueRows(db, OTHER, { limit: 1000 })
      .map((r) => r.title)).not.toContain('Forged');
  });

  it('writes more than one chunk (>40 rows) in one batch', async () => {
    const sources = Array.from({ length: 60 }, (_, i) => ({
      text: [
        `Product: Fixture Item ${i}`,
        `URL: https://fixture.example/products/item-${i}`,
        `Variant: Single | Price: AUD ${(10 + i).toFixed(2)} | Availability: In stock`,
      ].join('\n'),
    }));
    const result = await syncCatalogueFromTextsAsync(
      asyncDb, TENANT, sources, { currencyHint: 'AUD' });
    expect(result.written).toBe(60);
    expect(getCatalogueRows(db, TENANT, { limit: 1000 })
      .filter((r) => r.status === 'active')).toHaveLength(60);
  });
});

describe('group D jan2: async typed writer', () => {
  let db: ReturnType<typeof createDatabase>;
  let asyncDb: AsyncSqliteDatabase;
  beforeEach(() => {
    db = createDatabase(':memory:');
    asyncDb = new AsyncSqliteDatabase(db);
    ensureCatalogueSchema(db);
  });

  it('writeTypedRecordsAsync equals sync records', async () => {
    const syncDb = createDatabase(':memory:');
    writeTypedRecords(syncDb, TENANT, [plan]);
    const result = await writeTypedRecordsAsync(asyncDb, TENANT, [plan]);
    expect(result.written).toBe(2);
    expect(stripTimes(getTypedRecords(db, TENANT) as any[]))
      .toEqual(stripTimes(getTypedRecords(syncDb, TENANT) as any[]));
  });

  it('syncTypedRecordsFromTextsAsync: off is a strict no-op, shadow writes', async () => {
    const off = await syncTypedRecordsFromTextsAsync(
      asyncDb, TENANT, [{ text: PRICING }],
      { mode: 'off', currencyHint: 'USD' } as any);
    expect(off).toMatchObject({ mode: 'off', written: 0, extracted: 0 });
    expect(getTypedRecords(db, TENANT)).toEqual([]);

    const shadow = await syncTypedRecordsFromTextsAsync(
      asyncDb, TENANT, [{ text: PRICING, sourceUrl: 'https://fixture.example/pricing' }],
      { mode: 'shadow', currencyHint: 'USD' } as any);
    expect(shadow.mode).toBe('shadow');
    expect(shadow.written).toBeGreaterThan(0);
    const records = getTypedRecords(db, TENANT);
    expect(records.some((r) => r.kind === 'plan')).toBe(true);
    expect(getTypedRecords(db, OTHER)).toEqual([]);
  });

  it('invalid record rejects before any write', async () => {
    const bad = { ...plan, tenantId: OTHER } as TypedRecordInput;
    await expect(writeTypedRecordsAsync(asyncDb, TENANT, [bad]))
      .rejects.toThrow(/tenant mismatch/);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });
});
