/**
 * Lag jan1 — async-pool twins for the two per-turn catalogue
 * reads (chat catalogue gate + typed shadow supply).
 *
 * Live shape this replaces: both readers ran on the sync
 * Atomics.wait bridge every turn (shadow ON since 1 Jan), so one
 * cold/stalled Neon round-trip froze the event loop for every
 * visitor (lag spikes 6.2-11.7s in hunts). The twins share the
 * exact SQL builder + mapper with the sync readers; these tests
 * pin async == sync, tenant isolation, filters and the
 * no-DDL fail-open contract. Fixture data only.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import { AsyncSqliteDatabase } from '../db/async-sqlite';
import {
  getCatalogueRows,
  getCatalogueRowsAsync,
  syncCatalogueFromTexts,
} from '../catalogue/catalogue-store';
import {
  getTypedRecords,
  getTypedRecordsAsync,
  getTypedRows,
  getTypedRowsAsync,
  writeTypedRecords,
} from '../catalogue/typed-store';
import {
  TypedRecordInput,
  typedIdentityId,
} from '../catalogue/typed-records';

const TENANT = 'fixture-tenant-lag';
const OTHER = 'fixture-tenant-other';
const OBSERVED = '2027-01-01T00:00:00.000Z';

const VEST = [
  'Product: Dog Cooling Vest',
  'URL: https://fixture.example/products/dog-cooling-vest',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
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

describe('lag jan1: async catalogue/typed readers', () => {
  let db: ReturnType<typeof createDatabase>;
  let asyncDb: AsyncSqliteDatabase;
  beforeEach(() => {
    db = createDatabase(':memory:');
    asyncDb = new AsyncSqliteDatabase(db);
    syncCatalogueFromTexts(db, TENANT, [{ text: VEST }], { currencyHint: 'AUD' });
    syncCatalogueFromTexts(db, OTHER, [{ text: VEST }], { currencyHint: 'AUD' });
    writeTypedRecords(db, TENANT, [plan]);
  });

  it('getCatalogueRowsAsync equals sync, tenant-isolated, plan rows excluded', async () => {
    const sync = getCatalogueRows(db, TENANT, { limit: 1000 });
    const asyncRows = await getCatalogueRowsAsync(asyncDb, TENANT, { limit: 1000 });
    expect(asyncRows).toEqual(sync);
    expect(asyncRows.length).toBeGreaterThan(0);
    expect(asyncRows.every((r) => r.tenantId === TENANT)).toBe(true);
    expect(asyncRows.map((r) => r.priceCents)).toContain(5995);
    // Legacy surface only: the plan row never enters the quote path.
    expect(asyncRows.some((r) => r.title === 'Pro')).toBe(false);
  });

  it('getCatalogueRowsAsync honours productId/status/limit like sync', async () => {
    const productId = getCatalogueRows(db, TENANT)[0].productId;
    await expect(
      getCatalogueRowsAsync(asyncDb, TENANT, { productId, status: 'active', limit: 1 }),
    ).resolves.toEqual(
      getCatalogueRows(db, TENANT, { productId, status: 'active', limit: 1 }),
    );
    await expect(getCatalogueRowsAsync(asyncDb, 'fixture-tenant-none'))
      .resolves.toEqual([]);
  });

  it('getTypedRowsAsync / getTypedRecordsAsync equal sync incl. kind filter', async () => {
    await expect(getTypedRowsAsync(asyncDb, TENANT, { limit: 2000 }))
      .resolves.toEqual(getTypedRows(db, TENANT, { limit: 2000 }));
    await expect(getTypedRecordsAsync(asyncDb, TENANT, { limit: 2000 }))
      .resolves.toEqual(getTypedRecords(db, TENANT, { limit: 2000 }));
    const plans = await getTypedRecordsAsync(asyncDb, TENANT, { kind: 'plan' });
    expect(plans).toHaveLength(1);
    expect(plans[0].title).toBe('Pro');
    await expect(getTypedRecordsAsync(asyncDb, OTHER, { kind: 'plan' }))
      .resolves.toEqual([]);
  });

  it('async readers reject a blank tenant id like sync', async () => {
    await expect(getCatalogueRowsAsync(asyncDb, '')).rejects.toThrow();
    await expect(getTypedRecordsAsync(asyncDb, '')).rejects.toThrow();
  });

  it('async readers do no DDL: missing table throws (caller fail-open)', async () => {
    const empty = createDatabase(':memory:');
    const emptyAsync = new AsyncSqliteDatabase(empty);
    await expect(getCatalogueRowsAsync(emptyAsync, TENANT)).rejects.toThrow();
    await expect(getTypedRecordsAsync(emptyAsync, TENANT)).rejects.toThrow();
    // Sync reader still ensures schema (unchanged fallback path).
    expect(getCatalogueRows(empty, TENANT)).toEqual([]);
  });
});
