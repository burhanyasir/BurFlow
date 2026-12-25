import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import type Database from 'better-sqlite3';

/**
 * Security46 (supervisor round 2026-12-24 22:32, purge scope extension):
 * the pre-hijack purge clears widget notification targets, but the
 * autopilot ROI report schedule lives in tenant settings
 * (settings.autopilot.roi) and PUT /api/autopilot/config is not behind
 * requireVerifiedForPersistence — so an unverified squatter can enable
 * scheduled ROI report emails to their own inbox, and after the mailbox
 * owner claims the account (Google / reset / verify-email, all of which
 * run this purge) the reports keep going to the squatter indefinitely.
 * Same exfil class as the notification targets already purged.
 */
let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let deps: PrehijackPurgeDeps;

function plantRoiSchedule(tenantId: string) {
  const tenant = tenantRepo.findById(tenantId)!;
  const settings: any = { ...(tenant as any).settings };
  settings.markerKeepMe = 'owner-setting';
  settings.autopilot = {
    sla: { firstResponseMinutes: 15, resolutionMinutes: 240 },
    followup: { enabled: true, autoQueue: false, maxTouches: 3, cooldownDays: 2, minLeadScore: 30, channels: ['email'] },
    roi: {
      enabled: true, cadence: 'weekly', hourUtc: 8, weekday: 1, dayOfMonth: 1,
      recipients: ['attacker@evil.example'], periodDays: 7,
      avgDealValue: null, closeRatePct: null, monthlyCost: null, currency: 'USD',
      lastRunAt: null, nextRunAt: new Date(Date.now() + 86400000).toISOString(), lastStatus: null,
    },
  };
  tenantRepo.update(tenantId, { settings } as any);
}

function roiOf(tenantId: string) {
  return ((tenantRepo.findById(tenantId) as any).settings || {}).autopilot?.roi;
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
  };
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security46: pre-hijack purge clears planted ROI report recipients', () => {
  it('claim purge empties recipients, disables the schedule, keeps other settings', async () => {
    const squatter = userRepo.create({ email: 'victim-roi@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Squatted ROI Co', ownerId: squatter.id });
    plantRoiSchedule(tenant.id);
    expect(roiOf(tenant.id).recipients).toEqual(['attacker@evil.example']);
    expect(roiOf(tenant.id).enabled).toBe(true);

    await purgePrehijackPersistence(deps, squatter.id, 'victim-roi@company.com');

    const roi = roiOf(tenant.id);
    expect(roi.recipients).toEqual([]);
    expect(roi.enabled).toBe(false);
    expect(roi.nextRunAt).toBeNull();
    // Unrelated settings and the rest of the autopilot config survive:
    // the purge removes the exfil target, not the workspace setup.
    const settings: any = (tenantRepo.findById(tenant.id) as any).settings;
    expect(settings.markerKeepMe).toBe('owner-setting');
    // security48: an armed followup schedule is also disarmed on claim
    // (scheduler kept queueing in the claimed workspace); rules survive.
    expect(settings.autopilot.followup.enabled).toBe(false);
    expect(settings.autopilot.followup.maxTouches).toBe(3);
    expect(settings.autopilot.sla.firstResponseMinutes).toBe(15);
  });

  it('agency child workspace owned by the squatter account is cleared too', async () => {
    const squatter = userRepo.create({ email: 'victim-agency@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const agency = tenantRepo.create({ name: 'Squatted Agency', ownerId: squatter.id });
    const child = tenantRepo.create({ name: 'Client WS', ownerId: squatter.id, parentTenantId: agency.id } as any);
    plantRoiSchedule(child.id);

    await purgePrehijackPersistence(deps, squatter.id, 'victim-agency@company.com');

    expect(roiOf(child.id).recipients).toEqual([]);
    expect(roiOf(child.id).enabled).toBe(false);
  });

  it('tenant without an autopilot config purges cleanly and gains no recipients', async () => {
    const squatter = userRepo.create({ email: 'victim-plain@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Plain Co', ownerId: squatter.id });

    const result = await purgePrehijackPersistence(deps, squatter.id, 'victim-plain@company.com');

    expect(result.tenants).toBe(1);
    expect(roiOf(tenant.id)?.recipients ?? []).toEqual([]);
  });
});
