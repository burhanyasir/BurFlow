import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, OnboardingProgressRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security140 (hunt 2153, 2026-12-29): residual of security138.
 * security138 purged planted embed origins on claim, resetting the
 * allowlist to app-host-only — which is exactly the onboarding
 * reseed condition. The stored website seeds that feed that reseed
 * were left behind: onboarding_progress.primary_website (any later
 * PUT /onboarding/progress, even with an empty/absent website,
 * reseeds the allowlist from the stored value) and
 * settings.business.website (tenant GET returns it, the wizard's
 * restoreWorkspace prefills it, and saveWorkspace PUT /tenants/:id
 * seeds the allowlist from it). A squatter-planted site therefore
 * re-armed itself as an allowed embed origin the first time the
 * claiming owner innocuously saved onboarding progress, undoing
 * the security138 purge; the boot reindex also reads
 * primary_website and would crawl the planted site into an empty
 * KB. At purge time the account is still unverified, so no stored
 * website on owned tenants has verified-owner provenance.
 * Fix: clear both stored website seeds in the purge (industry and
 * other settings/onboarding state stay for owner review); a legit
 * owner re-enters their website once in the wizard.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let onboardingRepo: OnboardingProgressRepository;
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
  onboardingRepo = new OnboardingProgressRepository(db);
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

describe('security140 pre-hijack stored website seed', () => {
  it('claim purge clears both stored website seeds on owned tenants; industry/other tenant untouched', async () => {
    const squatter = makeUser('victim-seed@company.com');
    const other = makeUser('other-seed@company.com');
    // Planted while unverified via the onboarding + tenant saves.
    onboardingRepo.update(squatter.tenant.id, {
      primaryWebsite: 'https://squatter.example.com',
      businessType: 'retail',
    });
    tenantRepo.update(squatter.tenant.id, {
      settings: { business: { website: 'https://squatter.example.com', industry: 'Retail' } } as any,
    });
    const child = tenantRepo.create({
      name: 'Client Co', ownerId: squatter.user.id, parentTenantId: squatter.tenant.id,
    } as any);
    onboardingRepo.update(child.id, { primaryWebsite: 'https://client-squat.example.com' });
    onboardingRepo.update(other.tenant.id, { primaryWebsite: 'https://other.example.com' });
    tenantRepo.update(other.tenant.id, {
      settings: { business: { website: 'https://other.example.com', industry: 'Food' } } as any,
    });

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    expect(onboardingRepo.get(squatter.tenant.id)?.primaryWebsite || null).toBeNull();
    expect(onboardingRepo.get(child.id)?.primaryWebsite || null).toBeNull();
    const settings = tenantRepo.findById(squatter.tenant.id)?.settings as any;
    expect(settings?.business?.website || null).toBeNull();
    // Non-seed state stays for owner review.
    expect(settings?.business?.industry).toBe('Retail');
    expect(onboardingRepo.get(squatter.tenant.id)?.businessType).toBe('retail');
    // Another owner's seeds are not the purge's business.
    expect(onboardingRepo.get(other.tenant.id)?.primaryWebsite).toBe('https://other.example.com');
    expect((tenantRepo.findById(other.tenant.id)?.settings as any)?.business?.website)
      .toBe('https://other.example.com');
    // 2 onboarding seeds (parent + child) + 1 settings seed.
    expect(result.websiteSeedsCleared).toBe(3);
  }, 120_000);

  it('tenant without stored website seeds is a no-op', async () => {
    const clean = makeUser('victim-noseed@company.com');
    onboardingRepo.update(clean.tenant.id, { businessType: 'food' });
    tenantRepo.update(clean.tenant.id, {
      settings: { business: { industry: 'Food' } } as any,
    });

    const result: any = await purgePrehijackPersistence(deps, clean.user.id, clean.user.email);

    expect(onboardingRepo.get(clean.tenant.id)?.primaryWebsite || null).toBeNull();
    expect((tenantRepo.findById(clean.tenant.id)?.settings as any)?.business?.industry).toBe('Food');
    expect(result.websiteSeedsCleared).toBe(0);
  }, 120_000);
});
