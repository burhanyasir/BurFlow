import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository, TeamMemberRepository, SessionHandoffService,
  UptimeRepository, SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant, enforceTenantAccess } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createTrustRoutes } from '../routes/trust';
import { createKbStatusRoutes } from '../routes/kb-status';
import { createLeadRoutes } from '../routes/leads';
import { createAgentChatRoutes } from '../routes/agent-chat';
import { createAdminRoutes } from '../routes/admin';
import { KbJobQueue } from '../workers/kb-job-queue';

// Security batch: tenant scope + role gates on trust incidents, kb-status,
// lead conversation links/enrichment, agent takeover, bookings, admin users.

const TEST_DB = join(__dirname, '__test_security_dash10x_b__.db');
const JWT_SECRET = 'security-dash10x-b-secret';

let db: Database.Database;
let app: express.Express;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let conversationRepo: ConversationRepository;
let messageRepo: MessageRepository;
let leadRepo: LeadRepository;
let incidentRepo: IncidentRepository;

let ownerAToken = ''; let ownerAId = ''; let tenantAId = '';
let ownerBToken = ''; let tenantBId = '';
let viewerToken = '';
let support1Token = ''; let support1Id = '';
let support2Token = '';
let adminToken = '';

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; raw: string }>((resolve) => {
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
          resolve({ status: res.statusCode, body: parsed, raw: data });
        });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

async function login(email: string): Promise<string> {
  const res = await request('POST', '/api/auth/login', { email, password: 'password123' });
  expect(res.status).toBe(200);
  return res.body.token;
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  // kb_jobs ships via the PostgreSQL migration set, not the SQLite schema.
  db.exec(`CREATE TABLE IF NOT EXISTS kb_jobs (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT 'crawl',
    status TEXT NOT NULL DEFAULT 'pending', website_url TEXT, max_depth INTEGER DEFAULT 2,
    max_pages INTEGER DEFAULT 20, payload TEXT DEFAULT '{}', result TEXT,
    error_message TEXT, retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
    next_retry_at TEXT, started_at TEXT, completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  leadRepo = new LeadRepository(db);
  incidentRepo = new IncidentRepository(db);
  const teamRepo = new TeamMemberRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);

  const a = express();
  a.use(express.json({ limit: '10mb' }));
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/trust', auth, tenantGuard, createTrustRoutes(
    new UptimeRepository(db), new SecurityStatusRepository(db), incidentRepo,
    new ComplianceDocumentRepository(db), new DpaRepository(db), new SubprocessorRepository(db),
  ));
  a.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(),
    createKbStatusRoutes({ db: db as any, kbJobQueue: new KbJobQueue(db as any) }));
  a.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo, undefined, undefined, conversationRepo));
  a.use('/api/sessions', auth, tenantGuard, createAgentChatRoutes(
    conversationRepo, messageRepo, new SessionHandoffService(conversationRepo), leadRepo, handoffReqRepo,
  ));
  a.use('/api/admin', auth, tenantGuard, createAdminRoutes(
    userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), messageRepo, leadRepo, handoffReqRepo,
  ));
  app = a;

  const signupA = await request('POST', '/api/auth/signup', {
    email: 'sec-owner-a@test.com', password: 'password123', name: 'Owner A', companyName: 'Sec Corp A',
  });
  expect(signupA.status).toBe(201);
  ownerAToken = signupA.body.token; ownerAId = signupA.body.user.id; tenantAId = signupA.body.tenant.id;

  const signupB = await request('POST', '/api/auth/signup', {
    email: 'sec-owner-b@test.com', password: 'password123', name: 'Owner B', companyName: 'Sec Corp B',
  });
  expect(signupB.status).toBe(201);
  ownerBToken = signupB.body.token; tenantBId = signupB.body.tenant.id;

  const mkMember = async (email: string, role: string) => {
    const user = userRepo.create({ email, password: 'password123', name: email });
    teamRepo.add(tenantAId, user.id, user.email, user.name, role as any, ownerAId);
    return { id: user.id, token: await login(email) };
  };
  viewerToken = (await mkMember('sec-viewer@test.com', 'viewer')).token;
  const s1 = await mkMember('sec-support1@test.com', 'support_agent');
  support1Token = s1.token; support1Id = s1.id;
  support2Token = (await mkMember('sec-support2@test.com', 'support_agent')).token;
  adminToken = (await mkMember('sec-admin@test.com', 'admin')).token;
}, 60000);

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('trust incidents are tenant-scoped with a status enum', () => {
  it('another tenant cannot change incident status; invalid status is 400', async () => {
    const foreign = incidentRepo.create(tenantBId, 'B outage', 'desc', 'high');
    const cross = await request('PUT', `/api/trust/incidents/${foreign.id}/status`, { status: 'resolved' }, ownerAToken);
    expect(cross.status).toBe(404);
    expect(incidentRepo.findById(foreign.id)?.status).toBe('investigating');

    const own = incidentRepo.create(tenantAId, 'A outage', 'desc', 'low');
    const bad = await request('PUT', `/api/trust/incidents/${own.id}/status`, { status: 'banana' }, ownerAToken);
    expect(bad.status).toBe(400);
    expect(incidentRepo.findById(own.id)?.status).toBe('investigating');

    const ok = await request('PUT', `/api/trust/incidents/${own.id}/status`, { status: 'monitoring' }, ownerAToken);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('monitoring');

    expect((await request('GET', '/api/trust/incidents?status=banana', undefined, ownerAToken)).status).toBe(400);
    expect((await request('GET', '/api/trust/incidents?status=monitoring', undefined, ownerAToken)).status).toBe(200);
  });
});

describe('kb-status requires the path tenant to match the JWT tenant', () => {
  it('cross-tenant path is 403, own tenant is 200', async () => {
    expect((await request('GET', `/api/tenants/${tenantBId}/kb-status`, undefined, ownerAToken)).status).toBe(403);
    const own = await request('GET', `/api/tenants/${tenantAId}/kb-status`, undefined, ownerAToken);
    expect(own.status).toBe(200);
    expect(own.body.status).toBeDefined();
  });
});

describe('lead conversationId is tenant-validated and enrichment is tenant-checked', () => {
  it('webhook lead cannot link another tenant conversation', async () => {
    const foreignConv = conversationRepo.create(tenantBId, 'sec-foreign-session');
    const res = await request('POST', '/api/leads/webhook', {
      email: 'cross@lead.com', sessionId: 'sec-cross-1', conversationId: foreignConv.id,
    }, support1Token);
    expect(res.status).toBe(404);
    expect(leadRepo.findByEmail(tenantAId, 'cross@lead.com')).toBeNull();

    const ownConv = conversationRepo.create(tenantAId, 'sec-own-session');
    const ok = await request('POST', '/api/leads/webhook', {
      email: 'own@lead.com', sessionId: 'sec-own-1', conversationId: ownConv.id,
    }, support1Token);
    expect(ok.status).toBe(200);
    expect(ok.body.lead.conversationId).toBe(ownConv.id);
  });

  it('admin lead enrichment never surfaces a foreign transcript or conversation id', async () => {
    const foreignConv = conversationRepo.create(tenantBId, 'sec-foreign-enrich');
    messageRepo.create({
      conversationId: foreignConv.id, tenantId: tenantBId, role: 'user',
      content: 'FOREIGN-SECRET-TRANSCRIPT', sequenceNumber: 1,
    });
    leadRepo.create({
      tenantId: tenantAId, sessionId: 'sec-poisoned-lead', conversationId: foreignConv.id,
      email: 'poisoned@lead.com', qualificationStatus: 'unqualified',
      leadScore: 10, buyingIntent: 'low', source: 'api',
    });
    const res = await request('GET', '/api/admin/leads', undefined, ownerAToken);
    expect(res.status).toBe(200);
    expect(res.raw).not.toContain('FOREIGN-SECRET-TRANSCRIPT');
    expect(res.raw).not.toContain(foreignConv.id);
  });
});

describe('agent takeover identity, no-steal, release and viewer gates', () => {
  it('body agentId is ignored, steal is 409, release is holder-or-admin, viewer reads are 403', async () => {
    const conv = conversationRepo.create(tenantAId, 'sec-takeover-session');
    messageRepo.create({
      conversationId: conv.id, tenantId: tenantAId, role: 'user',
      content: 'hello there', sequenceNumber: 1,
    });

    const take = await request('POST', `/api/sessions/${conv.id}/takeover`,
      { agentId: 'spoofed-agent-id' }, support1Token);
    expect(take.status).toBe(200);
    expect(take.body.assignedAgentId).toBe(support1Id);

    const steal = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, support2Token);
    expect(steal.status).toBe(409);
    expect(conversationRepo.findById(conv.id)?.assignedAgentId).toBe(support1Id);

    const releaseByOther = await request('POST', `/api/sessions/${conv.id}/release`, {}, support2Token);
    expect(releaseByOther.status).toBe(403);
    expect(conversationRepo.findById(conv.id)?.sessionState).toBe('human_takeover');

    for (const path of ['/api/sessions', `/api/sessions/${conv.id}/messages`, '/api/sessions/events']) {
      expect((await request('GET', path, undefined, viewerToken)).status, path).toBe(403);
    }
    expect((await request('GET', '/api/sessions', undefined, support1Token)).status).toBe(200);

    const releaseByAdmin = await request('POST', `/api/sessions/${conv.id}/release`, {}, adminToken);
    expect(releaseByAdmin.status).toBe(200);
    expect(conversationRepo.findById(conv.id)?.sessionState).toBe('ai_managed');

    // Holder can release their own takeover.
    expect((await request('POST', `/api/sessions/${conv.id}/takeover`, {}, support1Token)).status).toBe(200);
    expect((await request('POST', `/api/sessions/${conv.id}/release`, {}, support1Token)).status).toBe(200);
  });
});

describe('bookings viewer gate', () => {
  it('viewer gets 403, staff can read booking requests', async () => {
    leadRepo.create({
      tenantId: tenantAId, sessionId: 'sec-booking-1', email: 'booker@test.com',
      name: 'Booker', qualificationStatus: 'marketing_qualified', leadScore: 40,
      buyingIntent: 'medium', source: 'api',
      metadata: {
        bookingRequests: [{
          id: 'bk-1', kind: 'demo', status: 'requested', name: 'Booker',
          contact: 'booker@test.com', requestedAt: new Date().toISOString(),
        }],
      },
    });
    expect((await request('GET', '/api/leads/bookings', undefined, viewerToken)).status).toBe(403);
    const staff = await request('GET', '/api/leads/bookings', undefined, support1Token);
    expect(staff.status).toBe(200);
    expect(staff.body.bookings.some((b: any) => b.id === 'bk-1')).toBe(true);
  });
});

describe('admin users strips credential fields', () => {
  it('no password hash or token fields/values in the response', async () => {
    db.prepare('UPDATE users SET reset_token = ?, verification_token = ? WHERE id = ?')
      .run('RESET-SECRET-VALUE', 'VERIFY-SECRET-VALUE', ownerAId);
    const res = await request('GET', '/api/admin/users', undefined, ownerAToken);
    expect(res.status).toBe(200);
    expect(res.body.users[0].email).toBe('sec-owner-a@test.com');
    for (const forbidden of [
      'passwordHash', 'password_hash', 'verificationToken', 'verification_token',
      'resetToken', 'reset_token', 'RESET-SECRET-VALUE', 'VERIFY-SECRET-VALUE',
      userRepo.findById(ownerAId)!.passwordHash,
    ]) {
      expect(res.raw).not.toContain(forbidden);
    }
  });
});
