import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security139 (hunt 2053, 2026-12-29): residual of security49/138.
 * security49 gated NEW unverified customDomain claims on the agency
 * routes, and security138 purged planted embed origins on claim — but
 * purgePrehijackPersistence never cleared tenants.custom_domain. A
 * domain planted while the account was unverified (pre-gate legacy
 * rows, or by a verified accomplice admin the squatter seated — the
 * purge removes those members but left their domain claim) therefore
 * survived the mailbox owner's claim: the claimed workspace kept
 * presenting a squatter-chosen domain in agency/owner surfaces, and
 * the globally-unique claim kept blocking the domain's legitimate
 * agency owner with 409 'customDomain is already in use' until the
 * claiming owner happened to notice and clear it by hand. At purge
 * time the account is by definition still unverified, so no stored
 * customDomain on its owned tenants has verified-owner provenance.
 * Fix: clear customDomain on every owned tenant (agency children
 * included) in the purge, preserving white-label branding content
 * for owner review; a legit owner re-claims in one branding save
 * after verifying (same re-arm trade-off as security51/138).
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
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
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;
}, 120_000);

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('security139 pre-hijack customDomain plant', () => {
  it('claim purge clears planted custom domains on owned tenants and frees the unique claim; branding and other tenants untouched', async () => {
    const squatter = makeUser('victim-domain@company.com');
    const other = makeUser('other-domain@company.com');
    // Planted while unverified: parent via branding, child at create.
    tenantRepo.updateBranding(squatter.tenant.id, {
      customDomain: 'victim-brand.example.com',
      whiteLabelBranding: { companyName: 'Victim Co', primaryColor: '#123456' },
    });
    const child = tenantRepo.create({
      name: 'Client Co', ownerId: squatter.user.id,
      parentTenantId: squatter.tenant.id, customDomain: 'client-brand.example.com',
    } as any);
    tenantRepo.updateBranding(other.tenant.id, {
      customDomain: 'other-brand.example.com',
    });
    expect(tenantRepo.findByCustomDomain('victim-brand.example.com')?.id)
      .toBe(squatter.tenant.id);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    expect(tenantRepo.findById(squatter.tenant.id)?.customDomain || null).toBeNull();
    expect(tenantRepo.findById(child.id)?.customDomain || null).toBeNull();
    // The unique claim is freed for the domain's legitimate owner.
    expect(tenantRepo.findByCustomDomain('victim-brand.example.com')).toBeNull();
    expect(tenantRepo.findByCustomDomain('client-brand.example.com')).toBeNull();
    // Branding content stays for owner review.
    expect(tenantRepo.findById(squatter.tenant.id)?.whiteLabelBranding)
      .toMatchObject({ companyName: 'Victim Co', primaryColor: '#123456' });
    // Another owner's domain is not the purge's business.
    expect(tenantRepo.findById(other.tenant.id)?.customDomain)
      .toBe('other-brand.example.com');
    expect(result.customDomainsCleared).toBe(2);
  }, 120_000);

  it('tenant without a custom domain is a no-op', async () => {
    const clean = makeUser('victim-nodomain@company.com');
    tenantRepo.updateBranding(clean.tenant.id, {
      whiteLabelBranding: { companyName: 'Clean Co' },
    });

    const result: any = await purgePrehijackPersistence(deps, clean.user.id, clean.user.email);

    expect(tenantRepo.findById(clean.tenant.id)?.customDomain || null).toBeNull();
    expect(tenantRepo.findById(clean.tenant.id)?.whiteLabelBranding)
      .toMatchObject({ companyName: 'Clean Co' });
    expect(result.customDomainsCleared).toBe(0);
  }, 120_000);
});
