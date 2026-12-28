/**
 * Security104 (sup-0832): tenant_api_keys usage writes tenant-scoped —
 * next id-keyed repo-write class after security103 (same optional
 * tenantId pattern as security98-103).
 *
 * ApiKeyRepository.revoke was already tenant-scoped, but the usage
 * writes were id-only: updateLastUsed / updateLastUsedAsync flipped
 * any key's last_used_at by id, and EnhancedApiKeyRepository
 * .incrementRequests bumped any key's total_requests + last_used_at
 * by id. A caller in tenant A's context holding/guessing tenant B's
 * key id could poison B's usage/audit trail (fake activity on a
 * dormant or leaked key, inflate B's request counts). Prod auth
 * callers resolved the record first (record.tenantId), but the
 * repository queries did not scope the row's own tenant_id.
 *
 * Fix pattern: optional tenantId on all three repo methods (unscoped
 * legacy callers exact-unchanged), every prod caller passes its
 * tenant. Tenant B rows must stay exact-untouched (full-row equality).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  ApiKeyRepository, EnhancedApiKeyRepository,
} from '@conversation-engine/saas-core';

let db: any;
let apiKeyRepo: ApiKeyRepository;
let enhancedRepo: EnhancedApiKeyRepository;
let tenantAId = '';
let tenantBId = '';
let keyAId = '';
let keyBId = '';
let keyLegacyId = '';

const SENTINEL_USED = '2020-01-01T00:00:00.000Z';

const keyRow = (id: string) => db.prepare(
  'SELECT * FROM tenant_api_keys WHERE id = ?',
).get(id);

const asyncDb: any = {
  dialect: 'sqlite',
  query: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
  get: async (sql: string, params: unknown[] = []) => db.prepare(sql).get(...params),
  run: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params),
  exec: async (sql: string) => { db.exec(sql); },
};

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);
  enhancedRepo = new EnhancedApiKeyRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `owner-${label}@security104.test`, password: 'password123', name: label,
    });
    return { tenantId: tenantRepo.create({ name: `Sec104 ${label}`, ownerId: owner.id }).id, ownerId: owner.id };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;

  // Enhanced create mints the additive total_requests/updated_at columns.
  keyAId = enhancedRepo.create(tenantAId, 'key-a', 'service', a.ownerId).record.id;
  keyBId = enhancedRepo.create(tenantBId, 'key-b', 'service', b.ownerId).record.id;
  keyLegacyId = enhancedRepo.create(tenantAId, 'key-legacy', 'service', a.ownerId).record.id;

  for (const id of [keyAId, keyBId, keyLegacyId]) {
    db.prepare('UPDATE tenant_api_keys SET last_used_at = ?, total_requests = 7, updated_at = ? WHERE id = ?')
      .run(SENTINEL_USED, SENTINEL_USED, id);
  }
});

describe('security104 api-key usage writes tenant-scoped', () => {
  it('cross-tenant updateLastUsed cannot touch tenant B key', () => {
    const before = keyRow(keyBId);
    (apiKeyRepo as any).updateLastUsed(keyBId, tenantAId);
    expect(keyRow(keyBId)).toEqual(before);
    expect(keyRow(keyBId).last_used_at).toBe(SENTINEL_USED);
  });

  it('cross-tenant updateLastUsedAsync cannot touch tenant B key', async () => {
    const before = keyRow(keyBId);
    await (apiKeyRepo as any).updateLastUsedAsync(asyncDb, keyBId, tenantAId);
    expect(keyRow(keyBId)).toEqual(before);
    expect(keyRow(keyBId).last_used_at).toBe(SENTINEL_USED);
  });

  it('cross-tenant incrementRequests cannot inflate tenant B key', () => {
    const before = keyRow(keyBId);
    (enhancedRepo as any).incrementRequests(keyBId, tenantAId);
    expect(keyRow(keyBId)).toEqual(before);
    expect(keyRow(keyBId).total_requests).toBe(7);
    expect(keyRow(keyBId).last_used_at).toBe(SENTINEL_USED);
  });

  it('legit same-tenant usage writes still land on tenant A key', async () => {
    (apiKeyRepo as any).updateLastUsed(keyAId, tenantAId);
    expect(keyRow(keyAId).last_used_at).not.toBe(SENTINEL_USED);

    db.prepare('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?').run(SENTINEL_USED, keyAId);
    await (apiKeyRepo as any).updateLastUsedAsync(asyncDb, keyAId, tenantAId);
    expect(keyRow(keyAId).last_used_at).not.toBe(SENTINEL_USED);

    (enhancedRepo as any).incrementRequests(keyAId, tenantAId);
    expect(keyRow(keyAId).total_requests).toBe(8);
  });

  it('legacy unscoped usage-write callers unchanged', async () => {
    apiKeyRepo.updateLastUsed(keyLegacyId);
    expect(keyRow(keyLegacyId).last_used_at).not.toBe(SENTINEL_USED);

    db.prepare('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?').run(SENTINEL_USED, keyLegacyId);
    await apiKeyRepo.updateLastUsedAsync(asyncDb, keyLegacyId);
    expect(keyRow(keyLegacyId).last_used_at).not.toBe(SENTINEL_USED);

    enhancedRepo.incrementRequests(keyLegacyId);
    expect(keyRow(keyLegacyId).total_requests).toBe(8);
  });
});
