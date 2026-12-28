/**
 * Security105 (hunt-1053): id-keyed writes tenant isolation audit —
 * SubprocessorRepository.update was the one tenant-scoped UPDATE whose
 * return value was not scoped. The UPDATE itself carried
 * `WHERE id = ? AND tenant_id = ?`, but the method then returned
 * `findById(id)` unscoped and never checked `changes`, so
 * PUT /api/trust/subprocessors/:id from tenant A's context with
 * tenant B's subprocessor id mutated nothing yet answered 200 with
 * B's full record (name/purpose/location/dataProcessed/status/
 * tenantId) instead of the route's 404 — cross-tenant IDOR
 * disclosure + existence oracle via a write endpoint. Same class
 * security102 fixed for WebhookRepository.update's requery;
 * IncidentRepository.updateStatus / HandoffRequestRepository.resolve
 * already check changes (and tenant) before returning the row.
 *
 * Fix: scoped requery (`WHERE id = ? AND tenant_id = ?`), null on
 * wrong-tenant / missing id so the route 404s. Own-tenant update,
 * cross-tenant delete (already scoped) and own delete unchanged.
 * Tenant B row must stay exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  SubprocessorRepository,
} from '@conversation-engine/saas-core';

let db: any;
let subRepo: SubprocessorRepository;
let tenantAId = '';
let tenantBId = '';
let subAId = '';
let subBId = '';

const subRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, name, purpose, location, data_processed,
          status, created_at, updated_at
   FROM subprocessors WHERE id = ?`,
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  subRepo = new SubprocessorRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security105.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec105 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  subAId = subRepo.create(
    tenantAId, 'A Processor', 'hosting', 'EU', 'conversations',
  ).id;
  subBId = subRepo.create(
    tenantBId, 'B Secret Processor', 'analytics', 'US', 'leads',
  ).id;
});

describe('security105 subprocessor id-keyed write tenant scope', () => {
  it('cross-tenant update returns null (route 404), not tenant B record', () => {
    const before = subRow(subBId);
    const result = subRepo.update(subBId, tenantAId, {
      name: 'Hijacked', purpose: 'pwned', status: 'retired',
    });
    expect(result).toBeNull();
    expect(subRow(subBId)).toEqual(before);
  });

  it('cross-tenant update with empty patch also returns null, B untouched', () => {
    const before = subRow(subBId);
    expect(subRepo.update(subBId, tenantAId, {})).toBeNull();
    expect(subRow(subBId)).toEqual(before);
  });

  it('missing id returns null', () => {
    expect(subRepo.update(
      '00000000-0000-4000-8000-000000000105', tenantAId, { name: 'Nope' },
    )).toBeNull();
  });

  it('own-tenant update still applies and returns the updated record', () => {
    const updated = subRepo.update(subAId, tenantAId, {
      name: 'A Processor v2', status: 'retired',
    });
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe(subAId);
    expect(updated!.tenantId).toBe(tenantAId);
    expect(updated!.name).toBe('A Processor v2');
    expect(updated!.status).toBe('retired');
    expect(subRow(subAId).name).toBe('A Processor v2');
  });

  it('cross-tenant delete stays refused, own delete works', () => {
    expect(subRepo.delete(subBId, tenantAId)).toBe(false);
    expect(subRow(subBId)).toBeTruthy();
    expect(subRepo.delete(subAId, tenantAId)).toBe(true);
    expect(subRow(subAId)).toBeUndefined();
  });
});
