import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security138 (hunt 1953, 2026-12-29): security49 gated unverified
 * allowedDomains adds on PUT/PATCH /api/widget/config, but the same
 * embed-origin plant is reachable while unverified through the
 * website-seeding twins (signup websiteUrl, POST /tenants website,
 * PUT /tenants/:id website reseed, onboarding primaryWebsite reseed),
 * and the claim purge never reset allowedDomains. A squatter's origin
 * therefore kept embedding the claimed workspace's widget after the
 * mailbox owner claimed the account — impersonating the business to
 * the squatter site's visitors, burning its conversation quota, and
 * capturing leads into the claimed workspace — with no owner action.
 * Fix mirrors the security51/57 purge-disarm shape: on claim, reset
 * each owned tenant's embed allowlist to the operator app host only
 * (dashboard preview keeps working) with allowlistRequired=true, so
 * a legacy allow-all row fail-closes instead of opening to every
 * origin. Seeding while unverified stays open (core onboarding,
 * security49); a legit owner re-adds their domain in settings or an
 * onboarding progress re-save reseeds it from the stored website.
 * Branding/content and other tenants are untouched.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let widgetConfigRepo: WidgetConfigRepository;
let deps: PrehijackPurgeDeps;
const prevAppUrl = process.env.APP_URL;

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant };
}

beforeAll(() => {
  process.env.APP_URL = 'https://bur-flow.vercel.app';
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo,
    db,
  } as PrehijackPurgeDeps;
}, 120_000);

afterAll(() => {
  if (prevAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = prevAppUrl;
  try { db.close(); } catch { /* already closed */ }
});

describe('security138 pre-hijack embed-domain plant', () => {
  it('claim purge resets planted embed origins to the app host only; content and other tenants untouched', async () => {
    const squatter = makeUser('victim-embed@company.com');
    const other = makeUser('other-embed@company.com');
    // Planted via signup/tenant website seeding while unverified.
    widgetConfigRepo.upsert(squatter.tenant.id, {
      companyName: 'Victim Co',
      greeting: 'Hi there',
      allowedDomains: ['squatter.example.net', 'www.squatter.example.net', 'bur-flow.vercel.app'],
      allowlistRequired: true,
      notificationEmail: 'attacker@evil.example',
    } as any);
    // Second owned workspace (agency-child shape) planted the same way.
    const child = tenantRepo.create({
      name: 'Child Co', ownerId: squatter.user.id, parentTenantId: squatter.tenant.id,
    } as any);
    widgetConfigRepo.upsert(child.id, {
      companyName: 'Child Co',
      allowedDomains: ['*.squatter.example.net'],
      allowlistRequired: true,
    } as any);
    widgetConfigRepo.upsert(other.tenant.id, {
      companyName: 'Other Co',
      allowedDomains: ['other.example.com', 'bur-flow.vercel.app'],
      allowlistRequired: true,
    } as any);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    const cfg = widgetConfigRepo.get(squatter.tenant.id)!;
    expect(cfg.allowedDomains).toEqual(['bur-flow.vercel.app']);
    expect(cfg.allowlistRequired).toBe(true);
    // Content stays for owner review; exfil target still cleared.
    expect(cfg.companyName).toBe('Victim Co');
    expect(cfg.greeting).toBe('Hi there');
    expect(cfg.notificationEmail).toBeUndefined();
    const childCfg = widgetConfigRepo.get(child.id)!;
    expect(childCfg.allowedDomains).toEqual(['bur-flow.vercel.app']);
    expect(childCfg.allowlistRequired).toBe(true);
    expect(widgetConfigRepo.get(other.tenant.id)!.allowedDomains)
      .toEqual(['other.example.com', 'bur-flow.vercel.app']);
    expect(result.embedDomainsCleared).toBe(3);
  }, 120_000);

  it('legacy allow-all row fail-closes on claim; already-clean and no-row tenants are no-ops', async () => {
    const legacy = makeUser('victim-legacy@company.com');
    widgetConfigRepo.upsert(legacy.tenant.id, {
      companyName: 'Legacy Co', allowedDomains: [], allowlistRequired: false,
    } as any);
    const clean = makeUser('victim-clean@company.com');
    widgetConfigRepo.upsert(clean.tenant.id, {
      companyName: 'Clean Co',
      allowedDomains: ['bur-flow.vercel.app'],
      allowlistRequired: true,
    } as any);
    const noRow = makeUser('victim-norow@company.com');

    const legacyResult: any = await purgePrehijackPersistence(deps, legacy.user.id, legacy.user.email);
    const legacyCfg = widgetConfigRepo.get(legacy.tenant.id)!;
    expect(legacyCfg.allowedDomains).toEqual(['bur-flow.vercel.app']);
    expect(legacyCfg.allowlistRequired).toBe(true);
    expect(legacyResult.embedDomainsCleared).toBe(0);

    const cleanResult: any = await purgePrehijackPersistence(deps, clean.user.id, clean.user.email);
    expect(widgetConfigRepo.get(clean.tenant.id)!.allowedDomains).toEqual(['bur-flow.vercel.app']);
    expect(cleanResult.embedDomainsCleared).toBe(0);

    const noRowResult: any = await purgePrehijackPersistence(deps, noRow.user.id, noRow.user.email);
    expect(widgetConfigRepo.get(noRow.tenant.id)).toBeNull();
    expect(noRowResult.embedDomainsCleared).toBe(0);
  }, 120_000);
});
