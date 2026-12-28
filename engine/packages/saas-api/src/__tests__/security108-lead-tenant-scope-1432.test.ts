/**
 * Security108 (sup-1432): lead id-keyed tenant scope.
 * LeadRepository.update/updateAsync were id-only UPDATEs and
 * findById/findByIdAsync id-only reads. Prod callers were guarded
 * (routes compared lead.tenantId after loading the foreign row;
 * upsertBySession resolved the row by tenant+session first), so
 * this is defense-in-depth: the repository itself must refuse a
 * cross-tenant id when the caller knows the tenant, instead of
 * relying on every present/future caller remembering the check.
 * A missed check on update() would overwrite another tenant's
 * lead PII/metadata (name/email/phone/notes/booking blob).
 *
 * Fix: optional tenantId on findById/findByIdAsync/update/
 * updateAsync scopes the SQL (WHERE id = ? AND tenant_id = ?);
 * every tenant-known prod caller passes it (admin followups,
 * copilot loadLead/fresh, leads findLeadById/booking/fresh,
 * upsertBySession sync+async, updateLead sync+async requeries,
 * mergeLeadMetadata requeries). Unscoped calls keep legacy
 * behaviour for internal create-requery/test use. Tenant B rows
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';

let db: any;
let leadRepo: LeadRepository;
let tenantAId = '';
let tenantBId = '';
let leadAId = '';
let leadBId = '';

const leadRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, session_id, conversation_id, email, phone, name,
          company, qualification_status, lead_score, buying_intent, source,
          metadata, notes, created_at, updated_at
   FROM leads WHERE id = ?`,
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security108.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec108 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  const mkLead = (tenantId: string, label: string) => leadRepo.create({
    tenantId, sessionId: `sess-${label}`,
    email: `${label}@example.test`, phone: `+61-400-000-00${label === 'a' ? '1' : '2'}`,
    name: `Lead ${label.toUpperCase()}`, company: `${label.toUpperCase()} Co`,
    qualificationStatus: 'unqualified' as any, leadScore: 10,
    buyingIntent: 'low' as any, source: 'chat' as any,
    metadata: { note: `${label}-private` },
  }).id;
  leadAId = mkLead(tenantAId, 'a');
  leadBId = mkLead(tenantBId, 'b');
});

describe('security108 lead tenant scope', () => {
  it('scoped findById refuses another tenant lead, own + unscoped unchanged', () => {
    expect((leadRepo as any).findById(leadBId, tenantAId)).toBeNull();
    expect((leadRepo as any).findById(leadAId, tenantAId)?.email)
      .toBe('a@example.test');
    // Legacy unscoped internal read unchanged.
    expect(leadRepo.findById(leadBId)?.tenantId).toBe(tenantBId);
  });

  it('scoped update refuses another tenant lead (B row exact-untouched)', () => {
    const beforeB = leadRow(leadBId);
    const result = (leadRepo as any).update(leadBId, {
      name: 'Hijacked', email: 'attacker@example.test',
      phone: '+61-999', notes: 'pwned',
      metadata: { note: 'overwritten' },
    }, tenantAId);
    expect(result).toBeNull();
    expect(leadRow(leadBId)).toEqual(beforeB);
  });

  it('scoped update on own lead applies exactly', () => {
    const beforeB = leadRow(leadBId);
    const updated = (leadRepo as any).update(leadAId, {
      name: 'Lead A Renamed', leadScore: 42,
    }, tenantAId);
    expect(updated?.name).toBe('Lead A Renamed');
    expect(updated?.leadScore).toBe(42);
    expect(updated?.email).toBe('a@example.test');
    expect(leadRow(leadBId)).toEqual(beforeB);
  });

  it('upsertBySession same-session update still works and stays in-tenant', () => {
    const beforeB = leadRow(leadBId);
    const outcome = leadRepo.upsertBySession({
      tenantId: tenantAId, sessionId: 'sess-a',
      email: 'a@example.test', name: 'Lead A Upserted',
      qualificationStatus: 'unqualified' as any, leadScore: 55,
      buyingIntent: 'medium' as any, source: 'chat' as any,
      metadata: { note: 'a-private' },
    } as any);
    expect(outcome.isNew).toBe(false);
    expect(outcome.lead.id).toBe(leadAId);
    expect(outcome.lead.name).toBe('Lead A Upserted');
    expect(leadRow(leadBId)).toEqual(beforeB);
  });
});
