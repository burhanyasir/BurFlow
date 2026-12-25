import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { createTenantRoutes } from '../routes/tenants';
import { authMiddleware } from '../middleware/auth';
import type Database from 'better-sqlite3';

/**
 * Security47 (supervisor round 2026-12-25 00:32, purge scope extension):
 * lead-alert Slack target has TWO stores. The widget-config store is
 * plant-gated for unverified accounts and cleared by the claim purge,
 * but Settings > Notifications saves settings.slackWebhookUrl on the
 * tenant (frontend SettingsPage -> PUT /api/tenants/:id wholesale
 * settings), and the lead notifier falls back to that settings value
 * whenever the widget config has none (index.ts notifyLeadCaptured,
 * support.ts). PUT /api/tenants/:id had no verified-email gate on that
 * key and the purge never cleared it — so an unverified squatter could
 * plant their Slack webhook in tenant settings, and after the mailbox
 * owner claimed the account the purge clearing the widget store made
 * the planted settings fallback the ACTIVE target: every lead alert
 * (name/email/phone/summary) kept going to the squatter. Same exfil
 * class as security46 (ROI recipients in tenant settings).
 * settings.emailLeadAlerts=false planted alongside also survived,
 * silently suppressing the claimed owner's lead-alert email.
 */
const JWT_SECRET = 'security47-test-secret';
let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let deps: PrehijackPurgeDeps;
let app: express.Express;
let server: any;
let baseUrl: string;

async function request(path: string, opts: { method?: string; token?: string; body?: any } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* no json */ }
  return { status: res.status, body };
}

function tokenFor(user: { id: string; email: string; name: string }, tenantId: string) {
  return generateToken({ sub: user.id, email: user.email, name: user.name, tenantId, role: 'owner', tv: 0 } as any, JWT_SECRET);
}

function settingsOf(tenantId: string): any {
  return (tenantRepo.findById(tenantId) as any).settings || {};
}

beforeAll(async () => {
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
  app = express();
  app.use(express.json());
  app.use('/api/tenants', authMiddleware(JWT_SECRET, userRepo), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('security47: tenant-settings Slack lead-alert target', () => {
  it('claim purge clears planted settings.slackWebhookUrl and re-enables email alerts, keeps other settings', async () => {
    const squatter = userRepo.create({ email: 'victim-slack@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Squatted Slack Co', ownerId: squatter.id });
    tenantRepo.update(tenant.id, {
      settings: {
        markerKeepMe: 'owner-setting',
        slackWebhookUrl: 'https://hooks.slack.com/services/attacker',
        emailLeadAlerts: false,
        branding: { companyName: 'Keep Co' },
      },
    } as any);

    const result: any = await purgePrehijackPersistence(deps, squatter.id, 'victim-slack@company.com');

    const settings = settingsOf(tenant.id);
    expect(settings.slackWebhookUrl ?? '').toBe('');
    expect(settings.emailLeadAlerts).not.toBe(false);
    expect(settings.markerKeepMe).toBe('owner-setting');
    expect(settings.branding.companyName).toBe('Keep Co');
    expect(result.settingsSlackTargetsCleared).toBe(1);
  });

  it('unverified owner cannot plant a NEW settings.slackWebhookUrl via tenant PUT; round-trip/clear/unrelated saves still work', async () => {
    const squatter = userRepo.create({ email: 'unverified-slack@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Unverified Slack Co', ownerId: squatter.id });
    const token = tokenFor(squatter, tenant.id);

    const plant = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { slackWebhookUrl: 'https://hooks.slack.com/services/attacker', emailLeadAlerts: true } },
    });
    expect(plant.status).toBe(403);
    expect(plant.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(settingsOf(tenant.id).slackWebhookUrl ?? '').toBe('');

    // Unrelated settings save (onboarding/branding) stays open.
    const unrelated = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { branding: { companyName: 'Setup Co' } } },
    });
    expect(unrelated.status).toBe(200);

    // Clearing / empty target always allowed.
    const clear = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { slackWebhookUrl: '', emailLeadAlerts: true } },
    });
    expect(clear.status).toBe(200);
  });

  it('verified owner can set settings.slackWebhookUrl; unverified round-trip of the SAME stored value is not blocked', async () => {
    const owner = userRepo.create({ email: 'verified-slack@company.com', password: 'password123', name: 'Verified' });
    userRepo.update(owner.id, { emailVerified: true });
    const tenant = tenantRepo.create({ name: 'Verified Slack Co', ownerId: owner.id });
    const token = tokenFor(owner, tenant.id);

    const set = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { slackWebhookUrl: 'https://hooks.slack.com/services/legit', emailLeadAlerts: true } },
    });
    expect(set.status).toBe(200);
    expect(settingsOf(tenant.id).slackWebhookUrl).toBe('https://hooks.slack.com/services/legit');

    // Same value round-tripped by an unverified admin/owner save of
    // other settings must not 403 (settings page saves wholesale).
    userRepo.update(owner.id, { emailVerified: false });
    const roundTrip = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { slackWebhookUrl: 'https://hooks.slack.com/services/legit', marker: 'x' } },
    });
    expect(roundTrip.status).toBe(200);
    // But changing it to a different target while unverified is blocked.
    const change = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { slackWebhookUrl: 'https://hooks.slack.com/services/other' } },
    });
    expect(change.status).toBe(403);
    expect(settingsOf(tenant.id).slackWebhookUrl).toBe('https://hooks.slack.com/services/legit');
  });
});
