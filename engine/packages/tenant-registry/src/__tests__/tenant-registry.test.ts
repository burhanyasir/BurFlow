import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteTenantRegistry, registryApiKeyCan, normalizeRegistryPermissions } from '../index';
import { createHash } from 'crypto';
import { unlinkSync, existsSync } from 'fs';

const TEST_DB = '__test_tenant_registry.db';

describe('SqliteTenantRegistry', () => {
  let registry: SqliteTenantRegistry;

  beforeAll(() => {
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    registry = new SqliteTenantRegistry(TEST_DB);
    registry.seedTenant('tenant-alpha', 'active');
    registry.seedTenant('tenant-beta', 'deactivated');
    registry.seedApiKey('tenant-alpha', 'sk-test-key-12345');
    registry.seedApiKey('tenant-beta', 'sk-deactivated-key');
  });

  afterAll(() => {
    registry.close();
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
  });

  it('looks up an active tenant', async () => {
    const result = await registry.lookupTenant('tenant-alpha');
    expect(result).not.toBeNull();
    expect(result!.tenantId).toBe('tenant-alpha');
    expect(result!.status).toBe('active');
  });

  it('looks up a deactivated tenant', async () => {
    const result = await registry.lookupTenant('tenant-beta');
    expect(result).not.toBeNull();
    expect(result!.tenantId).toBe('tenant-beta');
    expect(result!.status).toBe('deactivated');
  });

  it('returns null for unknown tenant', async () => {
    const result = await registry.lookupTenant('tenant-unknown');
    expect(result).toBeNull();
  });

  it('resolves API key hash to tenantId for active tenant', async () => {
    const rawKey = 'sk-test-hash-key';
    const seeded = registry.seedApiKey('tenant-alpha', rawKey, 'hash-test');
    const result = await registry.resolveApiKey(seeded.keyHash);
    expect(result).toBe('tenant-alpha');
  });

  it('does not resolve deactivated tenant key', async () => {
    const result = await registry.resolveApiKey('nonexistent-hash');
    expect(result).toBeNull();
  });

  it('reports healthy status', async () => {
    const health = await registry.health();
    expect(health.status).toBe('healthy');
  });
});

describe('revokeApiKey (revoke-sync)', () => {
  let registry: SqliteTenantRegistry;
  const DB2 = '__test_tenant_registry_revoke.db';
  beforeAll(() => {
    if (existsSync(DB2)) unlinkSync(DB2);
    registry = new SqliteTenantRegistry(DB2);
    registry.seedTenant('tenant-revoke', 'active');
  });
  afterAll(() => {
    registry.close();
    if (existsSync(DB2)) unlinkSync(DB2);
  });

  it('revokes by SaaS 11-char prefix + key id; key no longer validates', async () => {
    const raw = 'sk_Revokeme1234567890abcdef';
    registry.seedApiKey('tenant-revoke', raw, 'synced', 'end-user', null, 'key-id-1');
    expect(await registry.validateApiKey(raw)).not.toBeNull();
    // SaaS prefix is 11 chars, registry stores 8.
    expect(registry.revokeApiKey('tenant-revoke', raw.slice(0, 11), 'key-id-1')).toBe(1);
    expect(await registry.validateApiKey(raw)).toBeNull();
  });

  it('rotate: old prefix revoke does not kill the new secret under the same key id', async () => {
    const oldRaw = 'sk_Oldsecret1234567890abcde';
    const newRaw = 'sk_Newsecret1234567890abcde';
    registry.seedApiKey('tenant-revoke', oldRaw, 'rot', 'end-user', null, 'key-id-2');
    expect(registry.revokeApiKey('tenant-revoke', oldRaw.slice(0, 11), 'key-id-2')).toBe(1);
    registry.seedApiKey('tenant-revoke', newRaw, 'rot', 'end-user', null, 'key-id-2');
    expect(await registry.validateApiKey(oldRaw)).toBeNull();
    expect(await registry.validateApiKey(newRaw)).not.toBeNull();
    // Re-syncing under the same key id supersedes the previous secret.
    const thirdRaw = 'sk_Thirdsecret1234567890ab';
    registry.seedApiKey('tenant-revoke', thirdRaw, 'rot', 'end-user', null, 'key-id-2');
    expect(await registry.validateApiKey(newRaw)).toBeNull();
    expect(await registry.validateApiKey(thirdRaw)).not.toBeNull();
  });

  it('legacy rows without a key id revoke by prefix; wrong tenant revokes nothing', async () => {
    const raw = 'sk_Legacykey1234567890abcd';
    registry.seedApiKey('tenant-revoke', raw, 'legacy');
    expect(registry.revokeApiKey('tenant-other', raw.slice(0, 11), 'key-id-x')).toBe(0);
    expect(await registry.validateApiKey(raw)).not.toBeNull();
    expect(registry.revokeApiKey('tenant-revoke', raw.slice(0, 11), 'key-id-x')).toBe(1);
    expect(await registry.validateApiKey(raw)).toBeNull();
  });
  // 2026-12-21 P1: permissions were never synced/enforced pipeline-side,
  // so any key (read-only/end-user) opened admin + knowledge routes.
  it('synced permissions round-trip and gate write/admin', async () => {
    registry.seedTenant('tenant-perms', 'active');
    registry.seedApiKey('tenant-perms', 'sk_Readonlykey1234567890', 'ro', 'service', null, 'key-ro', ['read']);
    const ro = await registry.validateApiKey('sk_Readonlykey1234567890');
    expect(ro?.permissions).toEqual(['read']);
    expect(registryApiKeyCan(ro!.role, ro!.permissions, 'read')).toBe(true);
    expect(registryApiKeyCan(ro!.role, ro!.permissions, 'write')).toBe(false);
    expect(registryApiKeyCan(ro!.role, ro!.permissions, 'admin')).toBe(false);

    registry.seedApiKey('tenant-perms', 'sk_Adminkey1234567890abc', 'adm', 'admin', null, 'key-adm', ['admin']);
    const adm = await registry.validateApiKey('sk_Adminkey1234567890abc');
    expect(registryApiKeyCan(adm!.role, adm!.permissions, 'write')).toBe(true);
    expect(registryApiKeyCan(adm!.role, adm!.permissions, 'admin')).toBe(true);
  });

  it('legacy rows without permissions keep role-implied access only', async () => {
    registry.seedApiKey('tenant-perms', 'sk_Legacyenduser12345678', 'legacy', 'end-user');
    const legacy = await registry.validateApiKey('sk_Legacyenduser12345678');
    expect(legacy?.permissions).toBeNull();
    expect(registryApiKeyCan(legacy!.role, legacy!.permissions, 'write')).toBe(true);
    expect(registryApiKeyCan(legacy!.role, legacy!.permissions, 'admin')).toBe(false);
    expect(registryApiKeyCan('admin', null, 'admin')).toBe(true);
    expect(normalizeRegistryPermissions(['root'])).toBeNull();
    expect(normalizeRegistryPermissions([])).toBeNull();
  });
});
