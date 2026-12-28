/**
 * Security95 (hunt-2353): every remaining message/transcript read
 * tenant-scoped — the residual security94 named (conversation-scan
 * messagesByConversationChunked, listByConversation direct callers
 * admin detail/timeline) plus the same class everywhere else the
 * audit found it:
 *
 *  - GET /api/admin/analytics + /insights/* (chunked batch load)
 *  - GET /api/admin/sessions/:id detail + /timeline
 *  - GET /api/conversations/:id/messages + /export
 *  - POST /api/autopilot/copilot/:conversationId (latest window)
 *  - GET /api/support/agent-conversations (+ /:convId/messages)
 *    and GET /api/owner/overview recentConversations — platform
 *    owner still sees every tenant, but a planted cross-tenant row
 *    must not be attributed to this conversation/tenant
 *  - MessageRepository.listOperatorAfter (widget operator poll):
 *    joined on the conversation's tenant only, so a planted
 *    cross-tenant 'agent' row was delivered to the visitor
 *  - MessageRepository.listByConversation gains the optional
 *    tenantId its batch/latest siblings already carry
 *    (security92/dash1832 pattern); unscoped callers unchanged.
 *
 * A planted cross-tenant message row inside tenant A's
 * conversation (tenant_id = B) must never surface in A's
 * transcript, intel, export, drafts or visitor poll, and must not
 * displace/count against A's own rows. Legitimate output exact.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, ApiKeyRepository, AnalyticsRepository,
  SubscriptionRepository, LeadRepository, HandoffRequestRepository,
  WidgetConfigRepository, TeamMemberRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';
import { createActivationRoutes } from '../routes/admin-activation';
import { createConversationRoutes } from '../routes/conversations';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';
import { createSupportRoutes } from '../routes/support';
import { createOwnerAdminRoutes } from '../routes/owner-admin';

const SECRET = 'security95-test-secret';
const OWNER_EMAIL = 'platform-owner@security95.test';
const PLANTED = 'PLANTEDSECRET95';
const CONV_PLANTED = '11111111-1111-4111-8111-111111111111';
const CONV_LEGIT = '22222222-2222-4222-8222-222222222222';
const CONV_B = '33333333-3333-4333-8333-333333333333';
const MIN = 60_000;

let db: any;
let server: any;
let base = '';
let tokenA = '';
let tokenB = '';
let ownerToken = '';
let tenantAId = '';
let messageRepo: MessageRepository;

const now0 = Date.now();
const at = (minutesAgo: number) => new Date(now0 - minutesAgo * MIN).toISOString();

beforeAll(async () => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  const teamMemberRepo = new TeamMemberRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security95.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec95 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token;
  tokenB = b.token;
  tenantAId = a.tenantId;
  const tenantBId = b.tenantId;

  const ownerUser = userRepo.create({
    email: OWNER_EMAIL, password: 'password123', name: 'Owner',
  });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    SECRET, { expiresIn: '1h' },
  );

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, sender, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  type Msg = { role: string; content: string; tenantId?: string; seq: number; sender?: string };
  const conv = (tenantId: string, id: string, msgs: Msg[] = []) => {
    insertConv.run(id, tenantId, `sess-${id}`, at(120), 'active', 'ai_managed', null);
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, m.tenantId || tenantId, m.role, m.content, m.seq,
      m.sender || null, at(120 - m.seq),
    ));
  };

  // Tenant A: legit transcript (3 rows) + planted cross-tenant pair
  // at the highest sequences, so every "latest" read hits it first.
  conv(tenantAId, CONV_PLANTED, [
    { role: 'user', content: 'hello legit alpha', seq: 1 },
    { role: 'assistant', content: 'hi, how can I help today', seq: 2 },
    { role: 'assistant', content: 'legit operator note', seq: 5, sender: 'agent' },
    { role: 'user', content: `${PLANTED} I want to buy but it is too expensive`, seq: 90, tenantId: tenantBId },
    { role: 'assistant', content: `${PLANTED} operator reply`, seq: 91, tenantId: tenantBId, sender: 'agent' },
  ]);
  // Tenant A: legitimate buying transcript — output must stay exact.
  conv(tenantAId, CONV_LEGIT, [
    { role: 'user', content: 'how much does it cost', seq: 1 },
    { role: 'assistant', content: 'it is listed on the page', seq: 2 },
  ]);
  // Tenant B: its own legitimate conversation, unaffected either way.
  conv(tenantBId, CONV_B, [
    { role: 'user', content: 'hello from b', seq: 1 },
    { role: 'assistant', content: 'hi b', seq: 2 },
  ]);

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/admin', auth, tenantGuard, createAdminRoutes(
    userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    subRepo, messageRepo, leadRepo, new HandoffRequestRepository(db),
  ));
  app.use('/api/admin', auth, tenantGuard, createActivationRoutes(
    new UnansweredQuestionRepository(db),
    new UnansweredQuestionClusterRepository(db),
    new KnowledgeSuggestionRepository(db),
    new CitationAnalyticsRepository(db),
    new ConversationInsightsRepository(db),
    tenantRepo, new UsageRepository(db), subRepo,
    conversationRepo, messageRepo,
  ));
  app.use('/api/conversations', auth, createConversationRoutes(conversationRepo, messageRepo));
  app.use('/api/autopilot', auth, tenantGuard, createCopilotAutopilotRoutes({
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
  } as any));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, conversationRepo, messageRepo, subRepo,
    widgetConfigRepo, teamMemberRepo, db, SECRET, {} as any,
  ));
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    subRepo, messageRepo, leadRepo, new HandoffRequestRepository(db),
    teamMemberRepo, SECRET, {} as any, db,
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.OWNER_EMAIL;
});

const req = async (method: string, path: string, token: string, body?: any) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* export is JSON too */ }
  return { status: res.status, body: parsed, text };
};

describe('security95 message read tenant scope', () => {
  it('admin session detail: planted rows absent, legit transcript exact', async () => {
    const { status, body, text } = await req('GET', `/api/admin/sessions/${CONV_PLANTED}`, tokenA);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    const contents = (body.turns || body.session?.turns || []).map((t: any) => t.content);
    expect(contents).toEqual([
      'hello legit alpha', 'hi, how can I help today', 'legit operator note',
    ]);
  });

  it('admin session timeline: planted rows absent', async () => {
    const { status, text } = await req('GET', `/api/admin/sessions/${CONV_PLANTED}/timeline`, tokenA);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    expect(text).toContain('hello legit alpha');
  });

  it('admin analytics (chunked scan): planted rows do not inflate turns', async () => {
    const { status, body } = await req('GET', '/api/admin/analytics', tokenA);
    expect(status).toBe(200);
    expect(body.totalSessions).toBe(2);
    // Legit: floor(3/2) + floor(2/2) = 2 turns over 2 sessions.
    expect(body.avgTurns).toBe(1);
  });

  it('insights overview (chunked scan): planted rows do not inflate volume', async () => {
    const { status, body } = await req('GET', '/api/admin/insights/overview', tokenA);
    expect(status).toBe(200);
    const volume = (body.insights || []).find((i: any) => i.id === 'volume');
    expect(volume?.text).toContain('2 conversations');
    expect(volume?.text).toContain('5 messages');
  });

  it('conversations messages: scoped total and contents exact', async () => {
    const { status, body, text } = await req('GET', `/api/conversations/${CONV_PLANTED}/messages`, tokenA);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    expect(body.total).toBe(3);
    expect(body.messages.map((m: any) => m.content)).toEqual([
      'hello legit alpha', 'hi, how can I help today', 'legit operator note',
    ]);
  });

  it('conversations export: planted rows absent', async () => {
    const { status, text } = await req('GET', '/api/conversations/export', tokenA);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    expect(text).toContain('hello legit alpha');
    expect(text).toContain('how much does it cost');
  });

  it('copilot draft: latest window excludes planted rows', async () => {
    const { status, body, text } = await req(
      'POST', `/api/autopilot/copilot/${CONV_PLANTED}`, tokenA, {},
    );
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    expect(body.messageWindow.total).toBe(3);
    expect(body.messageWindow.shown).toBe(3);
  });

  it('support agent-conversations: last_message is the tenant own row', async () => {
    const { status, body, text } = await req('GET', '/api/support/agent-conversations', ownerToken);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    const row = body.conversations.find((c: any) => c.id === CONV_PLANTED);
    expect(row?.last_message).toBe('legit operator note');
  });

  it('support agent-conversation messages: planted rows absent', async () => {
    const { status, body, text } = await req(
      'GET', `/api/support/agent-conversations/${CONV_PLANTED}/messages`, ownerToken,
    );
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    expect(body.messages.map((m: any) => m.content)).toEqual([
      'hello legit alpha', 'hi, how can I help today', 'legit operator note',
    ]);
  });

  it('owner overview recentConversations: lastMessage is the tenant own row', async () => {
    const { status, body, text } = await req('GET', '/api/owner/overview', ownerToken);
    expect(status).toBe(200);
    expect(text).not.toContain(PLANTED);
    const row = (body.recentConversations || []).find((c: any) => c.id === CONV_PLANTED);
    expect(row?.lastMessage).toBe('legit operator note');
  });

  it('operator poll: planted agent row never reaches the visitor', () => {
    const rows = messageRepo.listOperatorAfter(tenantAId, `sess-${CONV_PLANTED}`, 0, 50);
    expect(rows.map((m) => m.content)).toEqual(['legit operator note']);
  });

  it('repo listByConversation tenant scope: total and window exact', () => {
    const scoped = (messageRepo as any).listByConversation(CONV_PLANTED, 1, 500, tenantAId);
    expect(scoped.total).toBe(3);
    expect(scoped.messages.map((m: any) => m.content)).toEqual([
      'hello legit alpha', 'hi, how can I help today', 'legit operator note',
    ]);
  });

  it('tenant B own transcript unchanged', async () => {
    const { status, body } = await req('GET', `/api/conversations/${CONV_B}/messages`, tokenB);
    expect(status).toBe(200);
    expect(body.total).toBe(2);
    expect(body.messages.map((m: any) => m.content)).toEqual(['hello from b', 'hi b']);
  });
});
