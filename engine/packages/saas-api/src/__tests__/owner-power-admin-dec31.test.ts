import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository, TeamMemberRepository, WidgetConfigRepository,
  AuditLogRepository,
} from '@conversation-engine/saas-core';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { createQuotaGuard } from '../middleware/quota-guard';

/**
 * Owner power admin (dashAB dec31): kill-switch, read-only
 * impersonate snapshot, rescan, quota override, announcement,
 * feature flags, platform audit log, PII-free CSV export.
 * Every route is ownerOnly; every mutation is audit-logged.
 */

const TEST_DB = join(__dirname, '__test_owner_power_admin_dec31__.db');
const JWT_SECRET = 'owner-power-admin-dec31-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;
let customerToken: string;
let tenantId: string;
let tenantName: string;

function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; text: string; headers: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = null; }
          resolve({ status: res.statusCode, body: parsed, text: data, headers: res.headers });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(async () => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);

  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const analyticsRepo = new AnalyticsRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const leadRepo = new LeadRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);
  const teamMemberRepo = new TeamMemberRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  const auditRepo = new AuditLogRepository(db);
  const signupEventRepo = { list: () => ({ items: [], total: 0 }), getTotalCount: () => 0, getTodayCount: () => 0 };

  app = express();
  app.use(express.json());
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo,
    apiKeyRepo, analyticsRepo, subRepo, messageRepo, leadRepo, handoffReqRepo,
    teamMemberRepo, JWT_SECRET, signupEventRepo, db, db, widgetConfigRepo, null,
    { auditRepo },
  ));
  // Quota guard probe: proves the override is enforced, not just stored.
  app.post('/probe/chat', (req: any, _res: any, next: any) => { req.tenantId = tenantId; next(); },
    createQuotaGuard({
      getCurrentMonthConversations: () => 5,
      getSubscription: () => subRepo.findByTenant(tenantId),
    }),
    (_req: any, res: any) => res.json({ ok: true }));

  const ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const customer = userRepo.create({ email: 'customer@test.com', password: 'password123', name: 'Customer' });
  customerToken = jwt.sign(
    { sub: customer.id, email: 'customer@test.com', name: 'Customer', role: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const tenant = tenantRepo.create({ name: 'Power Test Co', ownerId: customer.id });
  tenantId = tenant.id;
  tenantName = tenant.name;
  subRepo.init(tenantId, 'free' as any);
});

afterAll(() => {
  try { db?.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
});

describe('ownerOnly gate on power routes', () => {
  it('non-owner token gets 403 on kill-switch, impersonate, export, audit-log', async () => {
    for (const [method, path, body] of [
      ['POST', `/api/owner/tenants/${tenantId}/kill-switch`, { on: true, confirm: true }],
      ['POST', `/api/owner/tenants/${tenantId}/impersonate`, {}],
      ['POST', `/api/owner/tenants/${tenantId}/quota-override`, { chatLimit: 10 }],
      ['POST', '/api/owner/announcement', { title: 'Hi there', body: 'Hello all', audience: 'all' }],
      ['POST', '/api/owner/feature-flags', { tenantId, flagKey: 'x', enabled: true }],
      ['GET', '/api/owner/tenants/export.csv', undefined],
      ['GET', '/api/owner/audit-log', undefined],
      ['GET', '/api/owner/feature-flags', undefined],
      ['GET', '/api/owner/announcement', undefined],
    ] as const) {
      const res = await request(method, path, body, customerToken);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it('no token gets 401', async () => {
    const res = await request('GET', '/api/owner/audit-log');
    expect(res.status).toBe(401);
  });
});

describe('kill-switch', () => {
  it('requires confirm:true (400 without, widget stays unpaused)', async () => {
    const res = await request('POST', `/api/owner/tenants/${tenantId}/kill-switch`, { on: true }, ownerToken);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CONFIRM_REQUIRED');
    const row = db.prepare('SELECT widget_paused FROM widget_configs WHERE tenant_id = ?').get(tenantId);
    expect(row?.widget_paused ?? 0).toBe(0);
  });

  it('flips widget_paused (the real mint/chat gate) and audit-logs it', async () => {
    const on = await request('POST', `/api/owner/tenants/${tenantId}/kill-switch`, { on: true, confirm: true }, ownerToken);
    expect(on.status).toBe(200);
    expect(on.body.widgetPaused).toBe(true);
    expect(on.body.auditLogged).toBe(true);
    const row = db.prepare('SELECT widget_paused FROM widget_configs WHERE tenant_id = ?').get(tenantId);
    expect(row.widget_paused).toBe(1);

    const off = await request('POST', `/api/owner/tenants/${tenantId}/kill-switch`, { on: false, confirm: true }, ownerToken);
    expect(off.status).toBe(200);
    const row2 = db.prepare('SELECT widget_paused FROM widget_configs WHERE tenant_id = ?').get(tenantId);
    expect(row2.widget_paused).toBe(0);

    const log = await request('GET', `/api/owner/audit-log?action=owner.kill_switch_on&tenantId=${tenantId}`, undefined, ownerToken);
    expect(log.status).toBe(200);
    expect(log.body.total).toBe(1);
    expect(log.body.entries[0].actor).toBe(OWNER_EMAIL);
    expect(log.body.entries[0].tenantName).toBe(tenantName);
    expect(log.body.entries[0].after).toEqual({ widgetPaused: true });
    // Tenant-scoped mirror row exists in the tenant audit view too.
    const mirror = db.prepare(
      "SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ? AND event_type = 'owner.kill_switch_on'",
    ).get(tenantId);
    expect(mirror.c).toBe(1);
  });
});

describe('impersonate snapshot', () => {
  it('returns a read-only snapshot and mints no token/session', async () => {
    const res = await request('POST', `/api/owner/tenants/${tenantId}/impersonate`, {}, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body.snapshot.tenantId).toBe(tenantId);
    expect(res.body.snapshot.plan).toBeDefined();
    expect(res.body.snapshot.leadsCount).toBe(0);
    const raw = JSON.stringify(res.body).toLowerCase();
    expect(raw).not.toContain('token');
    expect(raw).not.toContain('session');
    expect(raw).not.toContain('customer@test.com');
    const log = await request('GET', '/api/owner/audit-log?action=owner.impersonate_snapshot', undefined, ownerToken);
    expect(log.body.total).toBeGreaterThanOrEqual(1);
  });
});

describe('quota override', () => {
  it('persists, is enforced by the quota guard, and clears with null', async () => {
    const set = await request('POST', `/api/owner/tenants/${tenantId}/quota-override`, { chatLimit: 5 }, ownerToken);
    expect(set.status).toBe(200);
    expect(set.body.chatLimitOverride).toBe(5);
    expect(set.body.effectiveChatLimit).toBe(5);
    expect(set.body.auditLogged).toBe(true);

    // Usage probe reports 5 used: at the override cap the guard 429s
    // even though the free-plan limit is higher.
    const blocked = await request('POST', '/probe/chat', {}, ownerToken);
    expect(blocked.status).toBe(429);

    const clear = await request('POST', `/api/owner/tenants/${tenantId}/quota-override`, { chatLimit: null }, ownerToken);
    expect(clear.status).toBe(200);
    expect(clear.body.chatLimitOverride).toBeNull();
    const allowed = await request('POST', '/probe/chat', {}, ownerToken);
    expect(allowed.status).toBe(200);
  });

  it('rejects invalid chatLimit', async () => {
    const res = await request('POST', `/api/owner/tenants/${tenantId}/quota-override`, { chatLimit: -1 }, ownerToken);
    expect(res.status).toBe(400);
  });
});

describe('rescan honesty', () => {
  it('501 with reason when no scanner is wired (never fake success)', async () => {
    const res = await request('POST', `/api/owner/tenants/${tenantId}/rescan`, {}, ownerToken);
    expect(res.status).toBe(501);
    expect(res.body.code).toBe('RESCAN_NOT_WIRED');
    expect(res.body.auditLogged).toBe(true);
  });
});

describe('announcement + feature flags', () => {
  it('posts and lists an announcement, audit-logged', async () => {
    const post = await request('POST', '/api/owner/announcement',
      { title: 'Maintenance window', body: 'Sunday 2am PKT', audience: 'all' }, ownerToken);
    expect(post.status).toBe(201);
    expect(post.body.announcement.audience).toBe('all');
    const list = await request('GET', '/api/owner/announcement?audience=all', undefined, ownerToken);
    expect(list.body.total).toBeGreaterThanOrEqual(1);
    expect(list.body.announcements[0].title).toBe('Maintenance window');
    const bad = await request('POST', '/api/owner/announcement',
      { title: 'Hi there', body: 'Hello', audience: 'no-such-tenant' }, ownerToken);
    expect(bad.status).toBe(400);
  });

  it('global flags are read-only; per-tenant override persists + audits', async () => {
    const list = await request('GET', '/api/owner/feature-flags', undefined, ownerToken);
    expect(list.status).toBe(200);
    expect(list.body.globalFlags.length).toBeGreaterThan(0);
    expect(list.body.globalFlags.every((f: any) => f.readOnly === true)).toBe(true);

    const noTenant = await request('POST', '/api/owner/feature-flags',
      { flagKey: 'BURFLOW_KNOWLEDGE_QUALITY', enabled: true }, ownerToken);
    expect(noTenant.status).toBe(400);

    const set = await request('POST', '/api/owner/feature-flags',
      { tenantId, flagKey: 'knowledge_quality', enabled: true }, ownerToken);
    expect(set.status).toBe(200);
    expect(set.body.auditLogged).toBe(true);
    const after = await request('GET', `/api/owner/feature-flags?tenantId=${tenantId}`, undefined, ownerToken);
    expect(after.body.tenantOverrides).toEqual([
      expect.objectContaining({ tenantId, flagKey: 'knowledge_quality', enabled: true }),
    ]);
  });
});

describe('tenants export + list signals', () => {
  it('CSV has no email/PII column and the export is audit-logged', async () => {
    const res = await request('GET', '/api/owner/tenants/export.csv', undefined, ownerToken);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const [header, ...lines] = res.text.trim().split('\n');
    expect(header).toBe('id,name,plan,status,usage,quota,created');
    expect(header.toLowerCase()).not.toContain('email');
    expect(res.text).not.toContain('@');
    expect(lines.some((l) => l.includes(tenantId))).toBe(true);
    const log = await request('GET', '/api/owner/audit-log?action=owner.tenants_exported', undefined, ownerToken);
    expect(log.body.total).toBeGreaterThanOrEqual(1);
  });

  it('tenant list carries real-or-null health signals', async () => {
    const res = await request('GET', '/api/owner/tenants', undefined, ownerToken);
    expect(res.status).toBe(200);
    const row = res.body.tenants.find((t: any) => t.id === tenantId);
    expect(row).toBeDefined();
    expect(row).toHaveProperty('conflictsCount');
    expect(row).toHaveProperty('boughtCount');
    expect(row).toHaveProperty('knowledgeQuality');
    expect(row.healthStatus).toBe('ok');
    expect(row.widgetPaused).toBe(false);
  });
});
