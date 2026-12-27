import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, TeamMemberRepository,
  WidgetConfigRepository, LeadRepository, AuditLogRepository,
} from '@conversation-engine/saas-core';
import { guardPublicWidgetRoutes, invalidateWidgetAuthCache } from '../middleware/auth';
import { createAgencyRoutes } from '../routes/agency';
import { createLeadRoutes } from '../routes/leads';
import { createAuditRoutes } from '../routes/audit';

// Security P1 batch 4 (2026-12-21): (1) public-widget guard exact-path
// matching bypassed by trailing-slash/case/HEAD variants Express still
// routes; (2) agency admin creating a client workspace became its sole
// owner, locking out the agency owner; (3) lead webhook metadata could
// forge/clear consent + opt-out and plant autopilot/follow-up state;
// (4) audit CSV export lacked spreadsheet formula-injection escaping.

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let teamRepo: TeamMemberRepository;
let widgetConfigRepo: WidgetConfigRepository;
let leadRepo: LeadRepository;
let auditRepo: AuditLogRepository;
let server: http.Server;
let port: number;

function request(method: string, path: string, body?: any, headers: Record<string, string> = {}): Promise<{ status: number; body: any; raw: string }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method, agent: false,
        headers: {
          'Content-Type': 'application/json', Connection: 'close', ...headers,
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed: any = {};
          try { parsed = JSON.parse(raw || '{}'); } catch { /* csv etc */ }
          resolve({ status: res.statusCode || 0, body: parsed, raw });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function listen(app: express.Express) {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });
}

beforeEach(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  teamRepo = new TeamMemberRepository(db);
  widgetConfigRepo = new WidgetConfigRepository(db);
  leadRepo = new LeadRepository(db);
  auditRepo = new AuditLogRepository(db);
  invalidateWidgetAuthCache();
});
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('public widget guard path normalization', () => {
  async function setupWidgetApp() {
    const owner = userRepo.create({ email: 'w@test.com', password: 'password123', name: 'W' });
    const active = tenantRepo.create({ name: 'Active Co', ownerId: owner.id });
    const suspended = tenantRepo.create({ name: 'Suspended Co', ownerId: owner.id });
    db.prepare("UPDATE tenants SET subscription_status = 'cancelled' WHERE id = ?").run(suspended.id);
    const app = express();
    app.use(express.json());
    const stub = express.Router();
    stub.get('/public-token', (_req, res) => res.json({ ok: true }));
    stub.get('/config/:tenantId', (_req, res) => res.json({ ok: true }));
    stub.get('/context', (_req, res) => res.json({ ok: true }));
    stub.post('/verify', (_req, res) => res.json({ ok: true }));
    app.use('/api/widget', guardPublicWidgetRoutes(tenantRepo, widgetConfigRepo), stub);
    await listen(app);
    return { active, suspended };
  }

  it('suspended tenant is refused on exact, trailing-slash, uppercase and HEAD variants', async () => {
    const { suspended } = await setupWidgetApp();
    for (const path of [
      `/api/widget/public-token?tenantId=${suspended.slug}`,
      `/api/widget/public-token/?tenantId=${suspended.slug}`,
      `/api/widget/PUBLIC-TOKEN?tenantId=${suspended.slug}`,
      `/api/widget/config/${suspended.slug}`,
      `/api/widget/config/${suspended.slug}/`,
      `/api/widget/CONFIG/${suspended.slug}`,
    ]) {
      const r = await request('GET', path);
      // Enumeration uniformity (security9): unauthenticated slug probing
      // of a suspended tenant is indistinguishable from a nonexistent
      // tenant — 404 'Tenant not found' on every path variant, never a
      // confirming 403. The refusal itself (no stub 200) is the guard
      // property this suite exists to pin.
      expect(r.status, path).toBe(404);
      expect(r.body, path).toEqual({ error: 'Tenant not found' });
    }
    const head = await request('HEAD', `/api/widget/public-token?tenantId=${suspended.slug}`);
    expect(head.status).toBe(404);
    const missing = await request('GET', '/api/widget/public-token?tenantId=no-such-store');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Tenant not found' });
  });

  it('active tenant still passes exact and trailing-slash variants (control)', async () => {
    const { active } = await setupWidgetApp();
    for (const path of [
      `/api/widget/public-token?tenantId=${active.slug}`,
      `/api/widget/public-token/?tenantId=${active.slug}`,
      `/api/widget/config/${active.slug}/`,
    ]) {
      const r = await request('GET', path);
      expect(r.status, path).toBe(200);
    }
  });
});

describe('agency client workspace ownership', () => {
  function stubAuth(userId: string, tenantId: string, role: string) {
    return (req: any, _res: any, next: any) => {
      req.user = { sub: userId, email: `${userId}@test.com`, name: 'Stub', role, tenantId };
      req.tenantId = tenantId;
      next();
    };
  }

  it('admin-created client workspace is owned by the agency owner; creator is admin, not owner', async () => {
    const owner = userRepo.create({ email: 'owner@test.com', password: 'password123', name: 'Owner' });
    const admin = userRepo.create({ email: 'admin@test.com', password: 'password123', name: 'Admin' });
    const agency = tenantRepo.create({ name: 'Agency', ownerId: owner.id });
    teamRepo.add(agency.id, admin.id, admin.email, 'Admin', 'admin', owner.id);

    const app = express();
    app.use(express.json());
    app.use('/api/agency', stubAuth(admin.id, agency.id, 'admin'),
      createAgencyRoutes({ tenantRepo, jwtSecret: 'test-secret', teamRepo } as any));
    await listen(app);

    const r = await request('POST', '/api/agency/workspaces', { name: 'Client Co' });
    expect(r.status).toBe(201);
    const childId = r.body.workspace.id;
    const child = tenantRepo.findById(childId)!;
    expect(child.ownerId).toBe(owner.id);
    expect(tenantRepo.roleForUser(childId, owner.id)).toBe('owner');
    expect(tenantRepo.roleForUser(childId, admin.id)).toBe('admin');
  });

  it('owner-created client workspace stays owned by the owner (control)', async () => {
    const owner = userRepo.create({ email: 'owner2@test.com', password: 'password123', name: 'Owner' });
    const agency = tenantRepo.create({ name: 'Agency2', ownerId: owner.id });
    const app = express();
    app.use(express.json());
    app.use('/api/agency', stubAuth(owner.id, agency.id, 'owner'),
      createAgencyRoutes({ tenantRepo, jwtSecret: 'test-secret', teamRepo } as any));
    await listen(app);
    const r = await request('POST', '/api/agency/workspaces', { name: 'Client2' });
    expect(r.status).toBe(201);
    expect(tenantRepo.findById(r.body.workspace.id)!.ownerId).toBe(owner.id);
    expect(tenantRepo.roleForUser(r.body.workspace.id, owner.id)).toBe('owner');
  });
});

describe('lead webhook metadata cannot forge consent/opt-out/autopilot', () => {
  async function setupLeadsApp(tenantId: string) {
    const app = express();
    app.use(express.json());
    app.use('/api/leads', (req: any, _res: any, next: any) => {
      req.user = { sub: 'support-1', role: 'support_agent', tenantId };
      req.tenantId = tenantId;
      next();
    }, createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
    await listen(app);
  }

  it('support_agent webhook cannot clear opt-out, grant consent, or plant autopilot/followUp', async () => {
    const owner = userRepo.create({ email: 'l@test.com', password: 'password123', name: 'L' });
    const tenant = tenantRepo.create({ name: 'Lead Co', ownerId: owner.id });
    leadRepo.upsertBySession({
      tenantId: tenant.id, sessionId: 'sess-optout', email: 'visitor@test.com',
      qualificationStatus: 'unqualified', leadScore: 0, buyingIntent: 'low', source: 'chat',
      metadata: { optOut: true, consent: false },
    });
    await setupLeadsApp(tenant.id);

    const r = await request('POST', '/api/leads/webhook', {
      sessionId: 'sess-optout', email: 'visitor@test.com',
      metadata: {
        optOut: false, consent: true, marketingConsent: true,
        consentSource: 'forged', consentAt: new Date().toISOString(), consentScope: 'all',
        autopilot: { status: 'queued', channel: 'email', draft: 'buy now', subject: 'hi' },
        followUp: { status: 'completed' },
        campaign: 'spring',
      },
    });
    expect(r.status).toBeLessThan(300);
    const lead = leadRepo.findBySession(tenant.id, 'sess-optout')!;
    const meta: any = lead.metadata;
    expect(meta.optOut).toBe(true);
    expect(meta.consent).toBe(false);
    expect(meta.marketingConsent).toBeUndefined();
    expect(meta.consentSource).toBeUndefined();
    expect(meta.autopilot).toBeUndefined();
    expect(meta.followUp).toBeUndefined();
    expect(meta.campaign).toBe('spring'); // ordinary metadata still flows (control)
  });

  it('new lead via webhook stores no forged consent', async () => {
    const owner = userRepo.create({ email: 'l2@test.com', password: 'password123', name: 'L2' });
    const tenant = tenantRepo.create({ name: 'Lead Co 2', ownerId: owner.id });
    await setupLeadsApp(tenant.id);
    const r = await request('POST', '/api/leads/webhook', {
      sessionId: 'sess-new', email: 'new@test.com',
      metadata: { consent: true, optOut: false, autopilot: { status: 'queued' } },
    });
    expect(r.status).toBeLessThan(300);
    const meta: any = leadRepo.findBySession(tenant.id, 'sess-new')!.metadata;
    expect(meta?.consent).toBeUndefined();
    expect(meta?.autopilot).toBeUndefined();
  });
});

describe('audit CSV export formula injection', () => {
  it('formula-leading user name/details are escaped as inert text', async () => {
    const owner = userRepo.create({ email: 'a@test.com', password: 'password123', name: 'A' });
    const tenant = tenantRepo.create({ name: 'Audit Co', ownerId: owner.id });
    auditRepo.record(tenant.id, {
      userName: '=HYPERLINK("https://evil.example","click")',
      eventType: 'login', resourceType: 'user',
      details: '+2+2',
    });
    auditRepo.record(tenant.id, {
      userName: 'Normal Name', eventType: 'login', resourceType: 'user', details: 'plain',
    });
    const app = express();
    app.use(express.json());
    app.use('/api/audit', (req: any, _res: any, next: any) => {
      req.user = { sub: owner.id, role: 'owner', tenantId: tenant.id };
      req.tenantId = tenant.id;
      next();
    }, createAuditRoutes(auditRepo));
    await listen(app);

    const r = await request('GET', '/api/audit/export');
    expect(r.status).toBe(200);
    expect(r.raw).toContain("'=HYPERLINK");
    expect(r.raw).toContain("'+2+2");
    expect(r.raw).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(r.raw).toContain('Normal Name');
  });
});
