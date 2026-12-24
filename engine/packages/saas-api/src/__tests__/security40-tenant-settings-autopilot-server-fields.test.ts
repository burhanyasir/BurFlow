/**
 * Security40: two remaining write surfaces stored client JSON without
 * the bounds every sibling surface already has.
 *
 * 1. PUT /api/tenants/:id `settings` was only checked to be an object
 *    (validateOptionalObject): an admin could park up to the authed
 *    body limit of arbitrary nested JSON — including
 *    __proto__/constructor/prototype keys — in tenants.settings, which
 *    is parsed and echoed on tenant/settings reads and spread-merged
 *    by saveAutopilotConfig / the settings page round-trip forever.
 *    The real producers (SettingsPage section saves, onboarding) send
 *    the whole current settings object: branding + business +
 *    autopilot, a few KB. The shared bounded-JSON guard (security35/36)
 *    at a generous 64KB cannot break them. Present-but-invalid = 400,
 *    stored settings untouched; absent/null leaves settings untouched.
 *
 * 2. PUT /api/autopilot/config let the client write the server-owned
 *    ROI schedule state (roi.lastRunAt / nextRunAt / lastStatus):
 *    sanitizeAutopilotConfig copied any string verbatim, unbounded.
 *    An admin could store a body-limit-sized string echoed by every
 *    GET /config, set nextRunAt in the past to fire a report email
 *    immediately outside the cadence, or set lastStatus='sending'
 *    with a fresh lastRunAt to block sends. The dashboard only
 *    round-trips the whole config it read; it never edits these
 *    fields, so the server now always keeps its own values on PUT,
 *    and the read sanitizer drops non-date/oversized stored values
 *    (pre-fix rows) instead of echoing them forever.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createTenantRoutes } from '../routes/tenants';
import { createCopilotAutopilotRoutes, getAutopilotConfig, saveAutopilotConfig } from '../routes/copilot-autopilot';
import { sanitizeAutopilotConfig, DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let deps: any;
let TENANT = '';
let OWNER = '';

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({
    email: 'owner@sec40.example', password: 'password123', name: 'Sec40 Owner',
  });
  OWNER = owner.id;
  TENANT = tenantRepo.create({
    name: 'Sec40 Co', ownerId: owner.id, notificationEmail: owner.email,
  }).id;
  deps = {
    tenantRepo,
    conversationRepo: new ConversationRepository(db),
    messageRepo: new MessageRepository(db),
    leadRepo: new LeadRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  };
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = TENANT;
    req.user = { sub: OWNER, role: 'owner', name: 'Sec40 Owner', tenantId: TENANT };
    next();
  });
  a.use('/api/tenants', createTenantRoutes(tenantRepo, userRepo, 'sec40-secret'));
  a.use('/api/autopilot', createCopilotAutopilotRoutes(deps));
  app = a;
});

describe('security40 tenant settings bounds', () => {
  it('normal settings round-trip still saves', async () => {
    const res = await request('PUT', `/api/tenants/${TENANT}`, {
      settings: { branding: { companyName: 'Sec40 Co' }, business: { industry: 'retail' } },
    });
    expect(res.status).toBe(200);
    expect((tenantRepo.findById(TENANT) as any).settings.branding.companyName).toBe('Sec40 Co');
  });

  it('oversized settings are 400 and stored settings untouched', async () => {
    const res = await request('PUT', `/api/tenants/${TENANT}`, {
      settings: { blob: 'x'.repeat(200_000) },
    });
    expect(res.status).toBe(400);
    expect((tenantRepo.findById(TENANT) as any).settings.branding.companyName).toBe('Sec40 Co');
  });

  it('dangerous keys are 400 and nothing is written', async () => {
    const res = await request('PUT', `/api/tenants/${TENANT}`, {
      settings: JSON.parse('{"__proto__":{"polluted":true}}'),
    });
    expect(res.status).toBe(400);
    expect(({} as any).polluted).toBeUndefined();
    expect((tenantRepo.findById(TENANT) as any).settings.branding.companyName).toBe('Sec40 Co');
  });

  it('deeply nested settings are 400', async () => {
    let nested: any = { leaf: 1 };
    for (let i = 0; i < 10; i++) nested = { a: nested };
    const res = await request('PUT', `/api/tenants/${TENANT}`, { settings: nested });
    expect(res.status).toBe(400);
  });
});

describe('security40 autopilot server-owned schedule fields', () => {
  it('PUT cannot move nextRunAt into the past or forge sending state', async () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const seeded = {
      ...DEFAULT_AUTOPILOT_CONFIG,
      roi: {
        ...DEFAULT_AUTOPILOT_CONFIG.roi, enabled: true,
        recipients: ['owner@sec40.example'], nextRunAt: future,
        lastRunAt: null, lastStatus: null,
      },
    };
    saveAutopilotConfig(deps, TENANT, seeded as any);

    const res = await request('PUT', '/api/autopilot/config', {
      roi: {
        enabled: true, recipients: ['owner@sec40.example'],
        cadence: seeded.roi.cadence, hourUtc: seeded.roi.hourUtc,
        weekday: seeded.roi.weekday, dayOfMonth: seeded.roi.dayOfMonth,
        periodDays: seeded.roi.periodDays,
        nextRunAt: '2020-01-01T00:00:00.000Z',
        lastRunAt: new Date().toISOString(), lastStatus: 'sending',
      },
    });
    expect(res.status).toBe(200);
    const stored = getAutopilotConfig(deps, TENANT);
    expect(stored.roi.nextRunAt).toBe(future);
    expect(stored.roi.lastStatus).toBeNull();
    expect(stored.roi.lastRunAt).toBeNull();
  });

  it('PUT cannot park an unbounded string in lastRunAt', async () => {
    const res = await request('PUT', '/api/autopilot/config', {
      roi: { enabled: false, recipients: [], lastRunAt: 'x'.repeat(100_000) },
    });
    expect(res.status).toBe(200);
    const stored = getAutopilotConfig(deps, TENANT);
    expect((stored.roi.lastRunAt || '').length).toBeLessThan(100);
  });

  it('read sanitizer drops non-date / oversized stored schedule values', () => {
    const config = sanitizeAutopilotConfig({
      roi: { lastRunAt: 'x'.repeat(5000), nextRunAt: 'not-a-date', lastStatus: 'y'.repeat(5000) },
    });
    expect(config.roi.lastRunAt).toBeNull();
    expect(config.roi.nextRunAt).toBeNull();
    expect((config.roi.lastStatus || '').length).toBeLessThanOrEqual(200);
  });

  it('read sanitizer keeps real stored schedule values', () => {
    const when = '2026-12-25T08:00:00.000Z';
    const config = sanitizeAutopilotConfig({
      roi: { lastRunAt: when, nextRunAt: when, lastStatus: 'sent' },
    });
    expect(config.roi.lastRunAt).toBe(when);
    expect(config.roi.nextRunAt).toBe(when);
    expect(config.roi.lastStatus).toBe('sent');
  });
});
