import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  LeadRepository, verifyToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAgencyRoutes } from '../routes/agency';
import { createLeadRoutes } from '../routes/leads';

const TEST_DB = join(__dirname, '__test_crm_switcher_batch2__.db');
const JWT_SECRET = 'crm-switcher-batch2-secret';

let db: Database.Database;
let tenantRepo: TenantRepository;
let leadRepo: LeadRepository;
let app: express.Express;
let server: any;
let port: number;

function request(method: string, path: string, body?: any, token?: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const http = require('http');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
      let data = '';
      res.on('data', (c: string) => data += c);
      res.on('end', () => {
        let parsed: any = data;
        try { parsed = JSON.parse(data); } catch { /* csv */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

async function signup(email: string, company: string) {
  const res = await request('POST', '/api/auth/signup', { email, password: 'password123', name: email, companyName: company });
  return { token: res.body.token, tenantId: res.body.tenant.id, userId: res.body.user.id };
}

function addMember(tenantId: string, userId: string, email: string, role: string) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, 'test', ?, ?, ?)`)
    .run(`tm-${tenantId}-${userId}`, tenantId, userId, email, email, role, now, now, now);
}

function tokenFor(userId: string, email: string, tenantId: string, role: string) {
  return jwt.sign({ sub: userId, email, name: email, tenantId, role }, JWT_SECRET, { expiresIn: '1h' });
}

let agency: any; let clientOwner: any; let viewer: any; let outsider: any;
let childId: string; let child2Id: string;

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(new UserRepository(db), tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const guard = requireTenant(tenantRepo);
  app.use('/api/agency', auth, guard, createAgencyRoutes({ tenantRepo, jwtSecret: JWT_SECRET }));
  app.use('/api/leads', auth, guard, createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
  server = app.listen(0);
  port = (server.address() as any).port;

  agency = await signup('agency@batch2.test', 'Agency Batch2');
  clientOwner = await signup('client@batch2.test', 'Client Own');
  viewer = await signup('viewer@batch2.test', 'Viewer Own');
  outsider = await signup('outsider@batch2.test', 'Outsider Own');

  const c1 = await request('POST', '/api/agency/workspaces', { name: 'Client One' }, agency.token);
  childId = c1.body.workspace.id;
  const c2 = await request('POST', '/api/agency/workspaces', { name: 'Client Two' }, agency.token);
  child2Id = c2.body.workspace.id;

  // viewer: viewer in agency parent, support_agent in child
  addMember(agency.tenantId, viewer.userId, 'viewer@batch2.test', 'viewer');
  addMember(childId, viewer.userId, 'viewer@batch2.test', 'support_agent');
  // agency owner also member of child2 only via ownership (creator) — child1 too.
  // outsider: admin in child1, NO membership in parent
  addMember(childId, outsider.userId, 'outsider@batch2.test', 'admin');
}, 60000);

afterAll(() => {
  server?.close();
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('workspace switcher security', () => {
  it('agency admin switches into own child with exact target role', async () => {
    const res = await request('POST', '/api/agency/switch-workspace', { subTenantId: childId }, agency.token);
    expect(res.status).toBe(200);
    expect(verifyToken(res.body.token, JWT_SECRET)!.role).toBe('owner');
    expect(res.body.role).toBe('owner');
  });

  it('child admin who is not a parent member cannot switch to parent or learn it', async () => {
    const tok = tokenFor(outsider.userId, 'outsider@batch2.test', childId, 'admin');
    const sw = await request('POST', '/api/agency/switch-workspace', { subTenantId: agency.tenantId }, tok);
    expect(sw.status).toBe(403);
    const list = await request('GET', '/api/agency/workspaces', undefined, tok);
    expect(list.status).toBe(200);
    expect(list.body.parent).toBeNull();
    expect(list.body.workspaces).toEqual([]);
  });

  it('non-admin member can switch back to parent with their real (viewer) role, not trapped/escalated', async () => {
    const tok = tokenFor(viewer.userId, 'viewer@batch2.test', childId, 'support_agent');
    const list = await request('GET', '/api/agency/workspaces', undefined, tok);
    expect(list.body.parent?.id).toBe(agency.tenantId);
    const sw = await request('POST', '/api/agency/switch-workspace', { subTenantId: agency.tenantId }, tok);
    expect(sw.status).toBe(200);
    expect(verifyToken(sw.body.token, JWT_SECRET)!.role).toBe('viewer');
  });

  it('viewer in parent cannot switch into a child even if member there', async () => {
    const tok = tokenFor(viewer.userId, 'viewer@batch2.test', agency.tenantId, 'viewer');
    const sw = await request('POST', '/api/agency/switch-workspace', { subTenantId: childId }, tok);
    expect(sw.status).toBe(403);
  });

  it('sibling switch requires membership in the sibling', async () => {
    const tok = tokenFor(viewer.userId, 'viewer@batch2.test', childId, 'support_agent');
    const sw = await request('POST', '/api/agency/switch-workspace', { subTenantId: child2Id }, tok);
    expect(sw.status).toBe(403);
  });

  it('agency admin removed from child (ownership transferred) loses switch access — no role fallback', async () => {
    const c = await request('POST', '/api/agency/workspaces', { name: 'Transferred' }, agency.token);
    const tid = c.body.workspace.id;
    db.prepare('UPDATE tenants SET owner_id = ? WHERE id = ?').run(clientOwner.userId, tid);
    const sw = await request('POST', '/api/agency/switch-workspace', { subTenantId: tid }, agency.token);
    expect(sw.status).toBe(403);
    const list = await request('GET', '/api/agency/workspaces', undefined, agency.token);
    expect(list.body.workspaces.map((w: any) => w.id)).not.toContain(tid);
  });

  it('client workspace cannot create nested sub-workspaces; same-workspace switch rejected', async () => {
    const childTok = tokenFor(agency.userId, 'agency@batch2.test', childId, 'owner');
    const create = await request('POST', '/api/agency/workspaces', { name: 'Grandchild' }, childTok);
    expect(create.status).toBe(403);
    const same = await request('POST', '/api/agency/switch-workspace', { subTenantId: childId }, childTok);
    expect(same.status).toBe(400);
  });

  it('/me reports member workspaces and the token current tenant', async () => {
    const tok = tokenFor(viewer.userId, 'viewer@batch2.test', childId, 'support_agent');
    const me = await request('GET', '/api/auth/me', undefined, tok);
    expect(me.status).toBe(200);
    expect(me.body.currentTenantId).toBe(childId);
    expect(me.body.tenants.map((t: any) => t.id)).toContain(childId);
    expect(me.body.tenants.map((t: any) => t.id)).toContain(agency.tenantId);
  });
});

describe('lead CRM-lite', () => {
  let leadId: string;
  beforeAll(() => {
    const lead = leadRepo.create({
      tenantId: agency.tenantId, sessionId: 'crm-s1', email: 'lead@crm.test', name: 'CRM Lead',
      qualificationStatus: 'unqualified', leadScore: 40, buyingIntent: 'medium', source: 'chat',
    });
    leadId = lead.id;
    leadRepo.create({
      tenantId: agency.tenantId, sessionId: 'crm-s2', email: 'two@crm.test', name: 'Second',
      qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'chat',
    });
  });

  it('defaults stage from qualification and patches stage/tags/assignee/follow-up with activity', async () => {
    const list = await request('GET', '/api/leads', undefined, agency.token);
    const second = list.body.leads.find((l: any) => l.email === 'two@crm.test');
    expect(second.crm.stage).toBe('qualified');

    const past = new Date(Date.now() - 86400000).toISOString();
    const res = await request('PATCH', `/api/leads/${leadId}`, {
      stage: 'contacted', tags: ['VIP', ' vip ', 'demo'], assignedToUserId: 'me',
      nextFollowUpAt: past, activityNote: 'Called, asked for pricing',
    }, agency.token);
    expect(res.status).toBe(200);
    expect(res.body.lead.crm.stage).toBe('contacted');
    expect(res.body.lead.crm.tags).toEqual(['vip', 'demo']);
    expect(res.body.lead.crm.assignedToUserId).toBe(agency.userId);
    expect(res.body.lead.crm.lastContactedAt).toBeTruthy();
    expect(res.body.lead.crm.activity.map((a: any) => a.type)).toContain('note');
    expect(res.body.lead.crm.activity.map((a: any) => a.type)).toContain('stage');
  });

  it('rejects foreign assignee, bad stage, bad date, oversized notes/email', async () => {
    expect((await request('PATCH', `/api/leads/${leadId}`, { assignedToUserId: outsider.userId }, agency.token)).status).toBe(400);
    expect((await request('PATCH', `/api/leads/${leadId}`, { stage: 'banana' }, agency.token)).status).toBe(400);
    expect((await request('PATCH', `/api/leads/${leadId}`, { nextFollowUpAt: 'not-a-date' }, agency.token)).status).toBe(400);
    expect((await request('PATCH', `/api/leads/${leadId}`, { notes: 'x'.repeat(10001) }, agency.token)).status).toBe(400);
    expect((await request('PATCH', `/api/leads/${leadId}`, { email: 'nope' }, agency.token)).status).toBe(400);
  });

  it('filters by stage/tag/assigned/overdue and reports pipeline counts', async () => {
    const byStage = await request('GET', '/api/leads?stage=contacted', undefined, agency.token);
    expect(byStage.body.leads.map((l: any) => l.id)).toEqual([leadId]);
    const byTag = await request('GET', '/api/leads?tag=vip', undefined, agency.token);
    expect(byTag.body.total).toBe(1);
    const mine = await request('GET', '/api/leads?assignedTo=me', undefined, agency.token);
    expect(mine.body.total).toBe(1);
    const overdue = await request('GET', '/api/leads?overdue=true', undefined, agency.token);
    expect(overdue.body.leads.map((l: any) => l.id)).toEqual([leadId]);
    expect((await request('GET', '/api/leads?stage=banana', undefined, agency.token)).status).toBe(400);

    const pipe = await request('GET', '/api/leads/pipeline', undefined, agency.token);
    expect(pipe.status).toBe(200);
    expect(pipe.body.stages.contacted).toBe(1);
    expect(pipe.body.stages.qualified).toBe(1);
    expect(pipe.body.overdue).toBe(1);
    expect(pipe.body.unassignedOpen).toBe(1);
  });

  it('CRM patch is tenant-scoped and viewer cannot write', async () => {
    const foreign = await request('PATCH', `/api/leads/${leadId}`, { stage: 'won' }, clientOwner.token);
    expect(foreign.status).toBe(404);
    const viewerTok = tokenFor(viewer.userId, 'viewer@batch2.test', agency.tenantId, 'viewer');
    const denied = await request('PATCH', `/api/leads/${leadId}`, { stage: 'won' }, viewerTok);
    expect(denied.status).toBe(403);
  });

  it('export carries CRM columns', async () => {
    const res = await request('GET', '/api/leads/export', undefined, agency.token);
    expect(res.status).toBe(200);
    expect(String(res.body)).toContain('Stage');
    expect(String(res.body)).toContain('contacted');
    expect(String(res.body)).toContain('vip; demo');
  });
});
