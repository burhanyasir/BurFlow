/**
 * Security112 (hunt-1753): enhanced API-key id-keyed read tenant
 * scope. EnhancedApiKeyRepository.findById was id-only (security110
 * scoped the knowledge-suggestion read; the API-key read was the
 * next residual on the hunt-1653 list). The only tenant-known prod
 * callers — api-keys GET /:id, PUT /:id/rotate (pre-rotation prefix
 * capture), DELETE /:id, GET /:id/usage — compared key.tenantId
 * AFTER loading the foreign row, whose mapRow carries keyHash and
 * salt, so another tenant's credential material entered the request
 * before the 404. rotate/revoke writes were already tenant-scoped
 * in SQL. Defense-in-depth, same as 108-110: the repository must
 * refuse a cross-tenant id in SQL when the caller knows the tenant.
 *
 * Fix: optional tenantId on findById scopes the SQL
 * (WHERE id = ? AND tenant_id = ?); the four api-keys route reads
 * and the create/rotate requeries pass it. Unscoped legacy
 * internal/test calls keep exact behaviour. Tenant B row
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  EnhancedApiKeyRepository,
} from '@conversation-engine/saas-core';

let db: any;
let repo: EnhancedApiKeyRepository;
let tenantAId = '';
let tenantBId = '';
let keyAId = '';
let keyBId = '';

const keyRow = (id: string) => db.prepare(
  'SELECT * FROM tenant_api_keys WHERE id = ?',
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  repo = new EnhancedApiKeyRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security112.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec112 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  keyAId = repo.create(tenantAId, 'A private key', 'admin', 'user-a').record.id;
  keyBId = repo.create(tenantBId, 'B private key', 'admin', 'user-b').record.id;
});

describe('security112 api-key read tenant scope', () => {
  it('scoped findById refuses another tenant key (cross-tenant leak proof)', () => {
    expect((repo as any).findById(keyBId, tenantAId)).toBeNull();
  });

  it('scoped findById returns own key exact', () => {
    const own = (repo as any).findById(keyAId, tenantAId);
    expect(own?.tenantId).toBe(tenantAId);
    expect(own?.label).toBe('A private key');
    expect(own?.role).toBe('admin');
    expect(own?.keyPrefix).toBe(keyRow(keyAId).key_prefix);
  });

  it('unscoped legacy findById unchanged', () => {
    expect(repo.findById(keyBId)?.tenantId).toBe(tenantBId);
    expect(repo.findById(keyBId)?.label).toBe('B private key');
  });

  it('missing id scoped + unscoped both null, B row exact-untouched', () => {
    const before = keyRow(keyBId);
    expect((repo as any).findById('00000000-0000-4000-8000-000000000000', tenantAId)).toBeNull();
    expect(repo.findById('00000000-0000-4000-8000-000000000000')).toBeNull();
    // Scoped cross-tenant attempt must not mutate B either.
    expect((repo as any).findById(keyBId, tenantAId)).toBeNull();
    expect(keyRow(keyBId)).toEqual(before);
  });

  it('create/rotate requeries + rotate/revoke tenant scope still exact', () => {
    const created = repo.create(tenantAId, 'A second key', 'operator', 'user-a');
    expect(created.record.tenantId).toBe(tenantAId);
    expect(created.record.label).toBe('A second key');
    // Cross-tenant rotate/revoke refuse, B untouched.
    const beforeB = keyRow(keyBId);
    expect(repo.rotate(keyBId, tenantAId)).toBeNull();
    expect(repo.revoke(keyBId, tenantAId)).toBe(false);
    expect(keyRow(keyBId)).toEqual(beforeB);
    // Own rotate succeeds and requery returns the rotated record.
    const rotated = repo.rotate(created.record.id, tenantAId);
    expect(rotated?.record.tenantId).toBe(tenantAId);
    expect(rotated?.record.keyPrefix).not.toBe(created.record.keyPrefix);
    expect(repo.revoke(created.record.id, tenantAId)).toBe(true);
  });
});
