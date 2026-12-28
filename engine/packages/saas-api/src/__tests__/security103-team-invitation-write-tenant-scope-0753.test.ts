/**
 * Security103 (hunt-0753): team_members / invitations id-keyed writes
 * tenant-scoped — next id-keyed repo-write class after security102
 * (same optional-tenantId pattern as security92/95/98/99/100/101/102).
 *
 * TeamMemberRepository.remove and InvitationRepository.cancel were
 * already tenant-scoped, but updateRole and accept were id-only:
 * updateRole flipped any member's role by id and handed back
 * findById(id), so a caller in tenant A's context could promote an
 * accomplice seated in tenant B to admin (or demote B's admin) and
 * read B's member row back; accept flipped any invitation to
 * 'accepted' by id, killing B's pending invite. Prod routes resolved
 * the row first (role route tenant check, accept derives tenant from
 * the invitation row), but the repository queries did not scope the
 * row's own tenant_id.
 *
 * Fix pattern: optional tenantId on both repo methods (unscoped
 * legacy callers exact-unchanged), every prod caller passes its
 * tenant. Tenant B rows must stay exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  TeamMemberRepository, InvitationRepository,
} from '@conversation-engine/saas-core';

let db: any;
let teamRepo: TeamMemberRepository;
let invitationRepo: InvitationRepository;
let tenantAId = '';
let tenantBId = '';
let memberAId = '';
let memberBId = '';
let memberLegacyId = '';
let inviteAId = '';
let inviteBId = '';
let inviteLegacyId = '';

const memberRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, user_id, email, name, role, invited_by,
          joined_at, created_at, updated_at
   FROM team_members WHERE id = ?`,
).get(id);

const inviteRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, email, role, token, invited_by,
          invited_by_name, status, expires_at, created_at, updated_at
   FROM invitations WHERE id = ?`,
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `owner-${label}@security103.test`, password: 'password123', name: label,
    });
    return { tenantId: tenantRepo.create({ name: `Sec103 ${label}`, ownerId: owner.id }).id, ownerId: owner.id };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;

  const mkMember = (tenantId: string, label: string, invitedBy: string) => {
    const user = userRepo.create({
      email: `member-${label}@security103.test`, password: 'password123', name: label,
    });
    return teamRepo.add(tenantId, user.id, user.email, user.name, 'viewer', invitedBy).id;
  };
  memberAId = mkMember(tenantAId, 'a', a.ownerId);
  memberBId = mkMember(tenantBId, 'b', b.ownerId);
  memberLegacyId = mkMember(tenantAId, 'legacy', a.ownerId);

  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  inviteAId = invitationRepo.create(
    tenantAId, 'invitee-a@security103.test', 'viewer', a.ownerId, 'a',
    'sec103-token-a', expiresAt,
  ).id;
  inviteBId = invitationRepo.create(
    tenantBId, 'invitee-b@security103.test', 'admin', b.ownerId, 'b',
    'sec103-token-b', expiresAt,
  ).id;
  inviteLegacyId = invitationRepo.create(
    tenantAId, 'invitee-legacy@security103.test', 'viewer', a.ownerId, 'a',
    'sec103-token-legacy', expiresAt,
  ).id;
});

describe('security103 team/invitation id-keyed writes tenant-scoped', () => {
  it('cross-tenant updateRole cannot promote tenant B member or read it back', () => {
    const before = memberRow(memberBId);
    const result = (teamRepo as any).updateRole(memberBId, 'admin', tenantAId);
    expect(result).toBeNull();
    expect(memberRow(memberBId)).toEqual(before);
    expect(memberRow(memberBId).role).toBe('viewer');
  });

  it('legit same-tenant updateRole still promotes tenant A member', () => {
    const updated = (teamRepo as any).updateRole(memberAId, 'admin', tenantAId);
    expect(updated).not.toBeNull();
    expect(updated.id).toBe(memberAId);
    expect(updated.tenantId).toBe(tenantAId);
    expect(updated.role).toBe('admin');
    expect(memberRow(memberAId).role).toBe('admin');
  });

  it('cross-tenant accept cannot flip tenant B invitation', () => {
    const before = inviteRow(inviteBId);
    const result = (invitationRepo as any).accept(inviteBId, tenantAId);
    expect(result).toBe(false);
    expect(inviteRow(inviteBId)).toEqual(before);
    expect(inviteRow(inviteBId).status).toBe('pending');
  });

  it('legit same-tenant accept still accepts tenant A invitation', () => {
    const result = (invitationRepo as any).accept(inviteAId, tenantAId);
    expect(result).toBe(true);
    expect(inviteRow(inviteAId).status).toBe('accepted');
  });

  it('legacy unscoped updateRole/accept callers unchanged', () => {
    const updated = teamRepo.updateRole(memberLegacyId, 'support_agent');
    expect(updated?.role).toBe('support_agent');
    invitationRepo.accept(inviteLegacyId);
    expect(inviteRow(inviteLegacyId).status).toBe('accepted');
  });
});
