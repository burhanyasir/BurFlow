import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, ConversationRepository, MessageRepository,
  LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { createTenantRoutes } from '../routes/tenants';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';
import { createDataSourceRoutes } from '../routes/data-sources';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { requireVerifiedForPersistence } from '../middleware/verified-persistence';
import type Database from 'better-sqlite3';

/**
 * Security48 (supervisor round 2026-12-25 02:32, preventive twin of
 * security46/47): the claim purge clears a planted ROI schedule and
 * Settings Slack target, but PLANTING was still open on three paths an
 * unverified squatter (full owner session from signup) can use:
 *  1. PUT /api/autopilot/config — roi recipients/enabled (scheduled
 *     lead/revenue report emailed to the squatter, incl. BEFORE any
 *     claim) and followup enabled/autoQueue.
 *  2. PUT /api/tenants/:id wholesale settings.autopilot — same plant
 *     bypassing the autopilot route entirely (security47 gated only
 *     settings.slackWebhookUrl on this path).
 *  3. POST /api/data-sources — stored external-DB credential + synced
 *     records survive claim (purge does not touch data sources), so
 *     the claimed workspace can keep answering from / syncing the
 *     squatter's database. api-keys/team/webhooks already gate this.
 * And the purge itself never disabled a planted followup
 * enabled/autoQueue, so the scheduler kept queueing follow-ups in the
 * claimed workspace.
 */
const JWT_SECRET = 'security48-test-secret';
let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let deps: PrehijackPurgeDeps;
let app: express.Express;
let server: any;
let baseUrl: string;
const dsCreated: any[] = [];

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
  const auth = authMiddleware(JWT_SECRET, userRepo);
  app.use('/api/tenants', auth, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  app.use('/api/autopilot', auth, requireTenant(tenantRepo), createCopilotAutopilotRoutes({
    tenantRepo,
    conversationRepo: new ConversationRepository(db),
    messageRepo: new MessageRepository(db),
    leadRepo: new LeadRepository(db),
    widgetConfigRepo: deps.widgetConfigRepo,
    userRepo,
  } as any));
  // Mirrors the production mount in index.ts (asserted below).
  app.use('/api/data-sources', auth, requireTenant(tenantRepo), requireVerifiedForPersistence(userRepo),
    createDataSourceRoutes({} as any, {
      store: {
        ensureTables: () => undefined,
        listSources: () => [],
        getSource: () => null,
        createSource: (input: any) => { dsCreated.push(input); return { id: 'ds-1', ...input }; },
        deleteSource: () => true,
        listSyncedRecords: () => [],
      },
      encryptFn: async () => 'encrypted-blob',
      assertHostFn: async () => undefined,
    } as any));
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

describe('security48: pre-hijack autopilot + data-source plant paths', () => {
  it('claim purge disables planted followup enabled/autoQueue, keeps other rules', async () => {
    const squatter = userRepo.create({ email: 'victim-followup@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Squatted Followup Co', ownerId: squatter.id });
    tenantRepo.update(tenant.id, {
      settings: {
        markerKeepMe: 'owner-setting',
        autopilot: {
          followup: { enabled: true, autoQueue: true, maxTouches: 6, cooldownDays: 0, minLeadScore: 0, channels: ['email'] },
          roi: { enabled: false, recipients: [] },
        },
      },
    } as any);

    const result: any = await purgePrehijackPersistence(deps, squatter.id, 'victim-followup@company.com');

    const settings = settingsOf(tenant.id);
    expect(settings.autopilot.followup.enabled).toBe(false);
    expect(settings.autopilot.followup.autoQueue).toBe(false);
    expect(settings.autopilot.followup.maxTouches).toBe(6);
    expect(settings.markerKeepMe).toBe('owner-setting');
    expect(result.followupSchedulesDisabled).toBe(1);
  });

  it('unverified owner cannot plant autopilot ROI/followup via tenant PUT wholesale settings; unrelated + round-trip saves stay open', async () => {
    const squatter = userRepo.create({ email: 'unverified-tenant-ap@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Unverified Tenant AP Co', ownerId: squatter.id });
    const token = tokenFor(squatter, tenant.id);

    const plant = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { autopilot: { roi: { enabled: true, recipients: ['squatter@evil.test'] }, followup: { enabled: true, autoQueue: true } } } },
    });
    expect(plant.status).toBe(403);
    expect(plant.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(settingsOf(tenant.id).autopilot).toBeUndefined();

    const unrelated = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { branding: { companyName: 'Setup Co' }, autopilot: { sla: { firstResponseMinutes: 30 } } } },
    });
    expect(unrelated.status).toBe(200);

    // Verified owner can plant; unverified round-trip of the SAME
    // stored config (wholesale settings save) is not blocked.
    userRepo.update(squatter.id, { emailVerified: true });
    const legit = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { autopilot: { roi: { enabled: true, recipients: ['owner@company.com'] } } } },
    });
    expect(legit.status).toBe(200);
    userRepo.update(squatter.id, { emailVerified: false });
    const roundTrip = await request(`/api/tenants/${tenant.id}`, {
      method: 'PUT', token,
      body: { settings: { marker: 'x', autopilot: settingsOf(tenant.id).autopilot } },
    });
    expect(roundTrip.status).toBe(200);
  });

  it('unverified owner cannot plant ROI recipients/followup via autopilot PUT /config; SLA-only save stays open, verified unaffected', async () => {
    const squatter = userRepo.create({ email: 'unverified-ap@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Unverified AP Co', ownerId: squatter.id });
    const token = tokenFor(squatter, tenant.id);

    const plant = await request('/api/autopilot/config', {
      method: 'PUT', token,
      body: { roi: { enabled: true, recipients: ['squatter@evil.test'] }, followup: { enabled: true, autoQueue: true } },
    });
    expect(plant.status).toBe(403);
    expect(plant.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(settingsOf(tenant.id).autopilot).toBeUndefined();

    const slaOnly = await request('/api/autopilot/config', {
      method: 'PUT', token, body: { sla: { firstResponseMinutes: 45 } },
    });
    expect(slaOnly.status).toBe(200);
    expect(slaOnly.body.config.sla.firstResponseMinutes).toBe(45);

    userRepo.update(squatter.id, { emailVerified: true });
    const legit = await request('/api/autopilot/config', {
      method: 'PUT', token,
      body: { roi: { enabled: true, recipients: ['owner@company.com'] } },
    });
    expect(legit.status).toBe(200);
    expect(legit.body.config.roi.recipients).toEqual(['owner@company.com']);
  });

  it('data-sources mutations require verified email; list/delete stay open; production mount carries the gate', async () => {
    const squatter = userRepo.create({ email: 'unverified-ds@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    const tenant = tenantRepo.create({ name: 'Unverified DS Co', ownerId: squatter.id });
    const token = tokenFor(squatter, tenant.id);
    const createBody = {
      name: 'Squatter DB',
      connectionString: 'postgres://u:p@db.example.com:5432/shop',
      allowlist: ['products'],
    };

    const plant = await request('/api/data-sources', { method: 'POST', token, body: createBody });
    expect(plant.status).toBe(403);
    expect(plant.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(dsCreated).toHaveLength(0);

    const list = await request('/api/data-sources', { token });
    expect(list.status).toBe(200);

    userRepo.update(squatter.id, { emailVerified: true });
    const legit = await request('/api/data-sources', { method: 'POST', token, body: createBody });
    expect(legit.status).toBe(201);
    expect(dsCreated).toHaveLength(1);

    const indexSrc = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    const mount = indexSrc.split('\n').find((l) => l.includes('app.use') && l.includes('createDataSourceRoutes'));
    expect(mount).toContain('requireVerifiedForPersistence(userRepo)');
    const autopilotDeps = indexSrc.split('\n').find((l) => l.includes('const autopilotDeps'));
    expect(autopilotDeps).toContain('userRepo');
  });
});
