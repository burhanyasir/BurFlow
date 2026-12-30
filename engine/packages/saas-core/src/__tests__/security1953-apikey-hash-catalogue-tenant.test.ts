/**
 * Hunt-1953 SECOPS (2026-12-30), from hunt-1853 H2 (guard) + M1:
 *
 * H2 guard: verifyApiKey called bcrypt.compareSync with no
 * isValidBcryptHash guard (comparePassword has one), so a malformed
 * stored hash threw instead of returning false — a 500 on the
 * API-key auth path instead of a clean 401.
 *
 * M1: catalogue upsert ON CONFLICT(id) DO UPDATE had no tenant
 * predicate, so a write carrying another tenant's row id overwrote
 * that tenant's title/valid_until (expire a competitor's sale row).
 * Tenant isolation must not rest on id secrecy. Fix: tenant
 * predicate on the conflict update + no-row-updated is an error
 * (whole batch rolls back), never a silent cross-tenant write.
 */
import { describe, it, expect } from 'vitest';
import { generateApiKey, verifyApiKey } from '../auth';
import { createDatabase } from '../db/database';
import { getCatalogueRows, writeCatalogueScan } from '../catalogue/catalogue-store';
import type { ParsedCatalogueRow } from '../catalogue/catalogue';

describe('hunt1953 H2 guard: verifyApiKey never throws on malformed hash', () => {
  it('malformed stored hashes return false', () => {
    for (const bad of [
      '', 'not-a-hash', '!no-password!abc',
      '$2b$99$' + 'A'.repeat(53), // out-of-range cost: bcryptjs throws
      '$2b$12$short',
      '$2b$12$' + '!'.repeat(53), // junk body
      null as any, undefined as any,
    ]) {
      expect(() => verifyApiKey('sk_whatever', bad)).not.toThrow();
      expect(verifyApiKey('sk_whatever', bad)).toBe(false);
    }
  });

  it('valid key still verifies, wrong key still fails', () => {
    const { raw, hash } = generateApiKey();
    expect(verifyApiKey(raw, hash)).toBe(true);
    expect(verifyApiKey(raw + 'x', hash)).toBe(false);
  });
});

function row(over: Partial<ParsedCatalogueRow>): ParsedCatalogueRow {
  return {
    id: 'row-shared-id',
    tenantId: 'tenant-a',
    productId: 'dog cooling vest',
    title: 'Dog Cooling Vest',
    form: 'single',
    units: 1,
    variant: 'XS',
    priceCents: 5995,
    currency: 'AUD',
    compareAtCents: 8495,
    sourceUrl: 'https://example.test/vest',
    sourceHash: 'hash-a',
    observedAt: '2026-12-30T00:00:00.000Z',
    validUntil: '2026-12-31T00:00:00.000Z',
    approvedByOwner: false,
    ...over,
  };
}

describe('hunt1953 M1: catalogue upsert tenant predicate on conflict', () => {
  it('cross-tenant id reuse cannot overwrite the victim row', () => {
    const db = createDatabase(':memory:');
    writeCatalogueScan(db, 'tenant-a', [row({})]);
    // Tenant B reuses tenant A's row id with poisoned fields.
    expect(() => writeCatalogueScan(db, 'tenant-b', [row({
      tenantId: 'tenant-b',
      title: 'Poisoned Title',
      sourceHash: 'hash-b',
      validUntil: '2020-01-01T00:00:00.000Z',
    })])).toThrow();
    const aRows = getCatalogueRows(db, 'tenant-a', {});
    expect(aRows).toHaveLength(1);
    expect(aRows[0].title).toBe('Dog Cooling Vest');
    expect(aRows[0].validUntil).toBe('2026-12-31T00:00:00.000Z');
    expect(getCatalogueRows(db, 'tenant-b', {})).toHaveLength(0);
    db.close();
  });

  it('same-tenant rescan still refreshes its own row', () => {
    const db = createDatabase(':memory:');
    writeCatalogueScan(db, 'tenant-a', [row({})]);
    const result = writeCatalogueScan(db, 'tenant-a', [row({
      title: 'Dog Cooling Vest v2',
      sourceHash: 'hash-a2',
      validUntil: '2027-01-31T00:00:00.000Z',
    })]);
    expect(result.written).toBe(1);
    const rows = getCatalogueRows(db, 'tenant-a', {});
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('Dog Cooling Vest v2');
    expect(rows[0].validUntil).toBe('2027-01-31T00:00:00.000Z');
    db.close();
  });
});
