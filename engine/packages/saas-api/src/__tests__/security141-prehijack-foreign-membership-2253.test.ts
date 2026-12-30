import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security141 (hunt 2253, 2026-12-29): pre-hijack foreign membership.
 * The claim purge only walks tenants the claimed account OWNS
 * (findByOwner). A team seat the squatter held in someone else's
 * workspace survived the claim: pre-gate invite accepts, an
 * accomplice seating the squatter, or ownership transferred away to
 * an accomplice (transfer demotes the previous owner to admin, so
 * the tenant leaves findByOwner and every planted vector in it —
 * plus the squatter's admin seat — escapes the purge entirely).
 * The claiming mailbox owner then inherits that seat: admin access
 * to a third party's leads/conversations they were never invited
 * to, and login tenant resolution (findByMember fallback) can land
 * them in the accomplice's workspace when they own none.
 * Provenance: invitation accept requires a verified email and the
 * team router is behind the verified-persistence gate, so no
 * current legit path seats an unverified account in a foreign
 * workspace. Fix: on claim, remove the claimed user's memberships
 * in tenants they do not own (own-tenant row and other members
 * untouched); that workspace's owner can re-invite the mailbox
 * owner, and accept works once verified.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let teamRepo: TeamMemberRepository;
let deps: PrehijackPurgeDeps;

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant };
}

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: teamRepo,
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;
}, 120_000);

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('security141 pre-hijack foreign membership', () => {
  it('claim purge removes squatter seats in foreign tenants; own row and others untouched', async () => {
    const squatter = makeUser('victim-seat@company.com');
    const accomplice = makeUser('accomplice-seat@evil.example');
    userRepo.update(accomplice.user.id, { emailVerified: true });
    // Own-tenant owner row (signup shape) must survive.
    teamRepo.add(squatter.tenant.id, squatter.user.id, squatter.user.email, 'Victim', 'owner', squatter.user.id);
    // Planted seat in the accomplice's workspace (pre-gate accept /
    // accomplice-seated while the account was unverified).
    teamRepo.add(accomplice.tenant.id, squatter.user.id, squatter.user.email, 'Victim', 'admin', accomplice.user.id);
    // Ownership transferred away: tenant leaves findByOwner and the
    // squatter is demoted to admin in it.
    const transferred = tenantRepo.create({ name: 'Transferred Co', ownerId: squatter.user.id });
    teamRepo.add(transferred.id, accomplice.user.id, accomplice.user.email, 'Accomplice', 'admin', squatter.user.id);
    teamRepo.transferOwnership(transferred.id, accomplice.user.id, accomplice.user.email, 'Accomplice');
    expect(tenantRepo.findById(transferred.id)?.ownerId).toBe(accomplice.user.id);
    expect(teamRepo.findByTenantAndUser(transferred.id, squatter.user.id)?.role).toBe('admin');

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    // Both foreign seats gone.
    expect(teamRepo.findByTenantAndUser(accomplice.tenant.id, squatter.user.id)).toBeNull();
    expect(teamRepo.findByTenantAndUser(transferred.id, squatter.user.id)).toBeNull();
    // Own workspace + own owner row intact.
    expect(tenantRepo.findById(squatter.tenant.id)?.ownerId).toBe(squatter.user.id);
    expect(teamRepo.findByTenantAndUser(squatter.tenant.id, squatter.user.id)?.role).toBe('owner');
    // The foreign owners keep their own seats/workspaces.
    expect(teamRepo.findByTenantAndUser(transferred.id, accomplice.user.id)?.role).toBe('owner');
    expect(result.foreignMembershipsRemoved).toBe(2);
  }, 120_000);

  it('no foreign membership is a no-op', async () => {
    const clean = makeUser('victim-noseat@company.com');
    teamRepo.add(clean.tenant.id, clean.user.id, clean.user.email, 'Clean', 'owner', clean.user.id);

    const result: any = await purgePrehijackPersistence(deps, clean.user.id, clean.user.email);

    expect(teamRepo.findByTenantAndUser(clean.tenant.id, clean.user.id)?.role).toBe('owner');
    expect(result.foreignMembershipsRemoved).toBe(0);
  }, 120_000);
});
