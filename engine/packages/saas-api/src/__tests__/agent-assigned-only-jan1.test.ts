import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  ConversationRepository, MessageRepository, LeadRepository,
  HandoffRequestRepository, SessionHandoffService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createTeamRoutes } from '../routes/team';
import { createLeadRoutes } from '../routes/leads';
import { createAgentChatRoutes } from '../routes/agent-chat';
import { createConversationRoutes } from '../routes/conversations';

/**
 * Assigned-only enforcement for sales agents (support_agent): hiding
 * UI is not security. A teammate's lead/chat is a 404 and absent from
 * lists; unassigned rows are the shared pickup queue; agents claim
 * only for themselves; removal unassigns the member's work; invites
 * are single-use, email-bound and expire in 48 hours.
 */
const TEST_DB = join(__dirname, '__test_agent_assigned_only__.db');
const JWT_SECRET = 'test-secret-agent-assigned-only';

let db: Database.Database;
let app: express.Express;
let userRepo: UserRepository;
let teamRepo: TeamMemberRepository;
let conversationRepo: ConversationRepository;
let leadRepo: LeadRepository;

let ownerToken = '';
let tenantId = '';
let agentA: { id: string; token: string; memberId: string };
let agentB: { id: string; token: string; memberId: string };
let leadMine = '';
let leadTheirs = '';
let leadOpen = '';
let chatMine = '';
let chatTheirs = '';
let chatOpen = '';

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function agentToken(user: { id: string; email: string; name: string }) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, tenantId, role: 'support_agent', tv: 0 },
    JWT_SECRET, { expiresIn: '1h' },
  );
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  teamRepo = new TeamMemberRepository(db);
  const invitationRepo = new InvitationRepository(db);
  const activityRepo = new ActivityRepository(db);
  conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  leadRepo = new LeadRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);
  const handoff = new SessionHandoffService(conversationRepo);

  const a = express();
  a.use(express.json());
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/team', auth, tenantGuard, createTeamRoutes(
    teamRepo, invitationRepo, activityRepo, tenantRepo, userRepo,
    undefined, null, { leadRepo, conversationRepo, handoff },
  ));
  a.use('/api/leads', auth, tenantGuard, createLeadRoutes(
    leadRepo, undefined, undefined, conversationRepo, tenantRepo, db, null,
  ));
  a.use('/api/sessions', auth, tenantGuard, createAgentChatRoutes(
    conversationRepo, messageRepo, handoff, leadRepo, handoffReqRepo, teamRepo,
  ));
  a.use('/api/conversations', auth, tenantGuard, createConversationRoutes(conversationRepo, messageRepo));
  app = a;

  const signup = await request('POST', '/api/auth/signup', {
    email: 'owner@assigned.test', password: 'password123', name: 'Owner', companyName: 'Assigned Co',
  });
  ownerToken = signup.body.token;
  tenantId = signup.body.tenant.id;

  const mkAgent = (email: string, name: string) => {
    const user = userRepo.create({ email, password: 'password123', name });
    const member = teamRepo.add(tenantId, user.id, email, name, 'support_agent', 'owner');
    return { id: user.id, token: agentToken({ id: user.id, email, name }), memberId: member.id };
  };
  agentA = mkAgent('a@assigned.test', 'Agent A');
  agentB = mkAgent('b@assigned.test', 'Agent B');

  const mkLead = async (name: string, assignee?: string) => {
    const res = await request('POST', '/api/leads/webhook',
      { name, email: `${name.toLowerCase().replace(/\s/g, '.')}@lead.test` }, ownerToken);
    expect(res.status).toBe(200);
    const id = res.body.lead.id;
    if (assignee) {
      const patch = await request('PATCH', `/api/leads/${id}`,
        { assignedToUserId: assignee }, ownerToken);
      expect(patch.status).toBe(200);
    }
    return id;
  };
  leadMine = await mkLead('Mine Lead', agentA.id);
  leadTheirs = await mkLead('Theirs Lead', agentB.id);
  leadOpen = await mkLead('Open Lead');

  const mkChat = (sessionId: string, assignee?: string) => {
    const conv = conversationRepo.create(tenantId, sessionId);
    if (assignee) {
      conversationRepo.updateSessionMeta(conv.id, { assignedAgentId: assignee }, tenantId);
    }
    return conv.id;
  };
  chatMine = mkChat('sess-mine', agentA.id);
  chatTheirs = mkChat('sess-theirs', agentB.id);
  chatOpen = mkChat('sess-open');
});

afterAll(() => {
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('agent assigned-only leads', () => {
  it('list shows mine + unassigned, never a teammate\'s', async () => {
    const res = await request('GET', '/api/leads?limit=100', undefined, agentA.token);
    expect(res.status).toBe(200);
    const ids = res.body.leads.map((l: any) => l.id);
    expect(ids).toContain(leadMine);
    expect(ids).toContain(leadOpen);
    expect(ids).not.toContain(leadTheirs);
    expect(res.body.total).toBe(2);
  });

  it('teammate lead is 404 on read and patch; mine and unassigned open', async () => {
    expect((await request('GET', `/api/leads/${leadTheirs}`, undefined, agentA.token)).status).toBe(404);
    expect((await request('PATCH', `/api/leads/${leadTheirs}`, { stage: 'won' }, agentA.token)).status).toBe(404);
    expect((await request('GET', `/api/leads/${leadMine}`, undefined, agentA.token)).status).toBe(200);
    expect((await request('GET', `/api/leads/${leadOpen}`, undefined, agentA.token)).status).toBe(200);
    // Owner still sees everything.
    expect((await request('GET', `/api/leads/${leadTheirs}`, undefined, ownerToken)).status).toBe(200);
  });

  it('agent can claim for self but cannot assign to a teammate', async () => {
    const toOther = await request('PATCH', `/api/leads/${leadOpen}`,
      { assignedToUserId: agentB.id }, agentA.token);
    expect(toOther.status).toBe(400);
    const claim = await request('PATCH', `/api/leads/${leadOpen}`,
      { assignedToUserId: 'me' }, agentA.token);
    expect(claim.status).toBe(200);
    expect(claim.body.lead.crm.assignedToUserId).toBe(agentA.id);
    // Hand it back to the queue for later tests.
    const release = await request('PATCH', `/api/leads/${leadOpen}`,
      { assignedToUserId: null }, agentA.token);
    expect(release.status).toBe(200);
  });

  it('agent-added lead is auto-assigned to the agent', async () => {
    const res = await request('POST', '/api/leads/webhook',
      { name: 'Added By A', email: 'added.by.a@lead.test' }, agentA.token);
    expect(res.status).toBe(200);
    expect(res.body.lead.crm.assignedToUserId).toBe(agentA.id);
  });

  it('pipeline counts exclude teammate leads', async () => {
    const res = await request('GET', '/api/leads/pipeline', undefined, agentA.token);
    expect(res.status).toBe(200);
    const counted = Object.values(res.body.stages).reduce((n: number, c: any) => n + c, 0);
    // mine + open + added-by-a; theirs excluded
    expect(counted).toBe(3);
  });
});

describe('agent assigned-only chats', () => {
  it('session list shows mine + unassigned only', async () => {
    const res = await request('GET', '/api/sessions', undefined, agentA.token);
    expect(res.status).toBe(200);
    const ids = res.body.sessions.map((s: any) => s.id);
    expect(ids).toContain(chatMine);
    expect(ids).toContain(chatOpen);
    expect(ids).not.toContain(chatTheirs);
  });

  it('teammate chat is 404 across messages/takeover/inbox/notes/resolve/contact', async () => {
    expect((await request('GET', `/api/sessions/${chatTheirs}/messages`, undefined, agentA.token)).status).toBe(404);
    expect((await request('POST', `/api/sessions/${chatTheirs}/takeover`, {}, agentA.token)).status).toBe(404);
    expect((await request('PATCH', `/api/sessions/${chatTheirs}/inbox`, { priority: 'low' }, agentA.token)).status).toBe(404);
    expect((await request('POST', `/api/sessions/${chatTheirs}/notes`, { content: 'x' }, agentA.token)).status).toBe(404);
    expect((await request('POST', `/api/sessions/${chatTheirs}/resolve`, {}, agentA.token)).status).toBe(404);
    expect((await request('GET', `/api/sessions/${chatTheirs}/contact`, undefined, agentA.token)).status).toBe(404);
    expect((await request('GET', `/api/conversations/${chatTheirs}`, undefined, agentA.token)).status).toBe(404);
    expect((await request('GET', `/api/conversations/${chatTheirs}/messages`, undefined, agentA.token)).status).toBe(404);
    // Owner unscoped.
    expect((await request('GET', `/api/sessions/${chatTheirs}/messages`, undefined, ownerToken)).status).toBe(200);
  });

  it('agent cannot assign a chat to a teammate, can claim it', async () => {
    const toOther = await request('PATCH', `/api/sessions/${chatOpen}/inbox`,
      { assignedAgentId: agentB.id }, agentA.token);
    expect(toOther.status).toBe(403);
    const claim = await request('PATCH', `/api/sessions/${chatOpen}/inbox`,
      { assignedAgentId: agentA.id }, agentA.token);
    expect(claim.status).toBe(200);
    const release = await request('PATCH', `/api/sessions/${chatOpen}/inbox`,
      { assignedAgentId: null }, agentA.token);
    expect(release.status).toBe(200);
  });

  it('conversation history list excludes teammate chats', async () => {
    const res = await request('GET', '/api/conversations?limit=100', undefined, agentA.token);
    expect(res.status).toBe(200);
    const ids = res.body.conversations.map((c: any) => c.id);
    expect(ids).not.toContain(chatTheirs);
    expect(ids).toContain(chatMine);
  });
});

describe('team invite + removal', () => {
  it('invite expires in 48 hours', async () => {
    const res = await request('POST', '/api/team/invite',
      { email: 'fresh@assigned.test', role: 'support_agent' }, ownerToken);
    expect(res.status).toBe(201);
    const hours = (new Date(res.body.expiresAt).getTime() - Date.now()) / 3600000;
    expect(hours).toBeGreaterThan(47);
    expect(hours).toBeLessThan(49);
  });

  it('removing a member unassigns their leads and chats', async () => {
    const res = await request('DELETE', `/api/team/members/${agentB.memberId}`, undefined, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.unassigned.leads).toBe(1);
    expect(res.body.unassigned.chats).toBe(1);
    const lead = leadRepo.findById(leadTheirs, tenantId);
    expect((lead?.metadata as any)?.crm?.assignedToUserId ?? null).toBeNull();
    const chat = conversationRepo.findById(chatTheirs, tenantId);
    expect(chat?.assignedAgentId ?? null).toBeNull();
    // Removed agent's token no longer passes the staff gate.
    const after = await request('GET', '/api/leads', undefined, agentB.token);
    expect(after.status).toBe(403);
  });
});
