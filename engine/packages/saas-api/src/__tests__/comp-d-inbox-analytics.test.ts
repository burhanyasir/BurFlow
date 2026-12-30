import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SessionHandoffService, AnalyticsService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAgentChatRoutes } from '../routes/agent-chat';
import { createInboxWorkflowRoutes } from '../routes/inbox-workflows';
import { createAnalyticsRoutes } from '../routes/analytics';
import { workflowMatches, sanitizeConditions } from '../services/inbox-workflows';

/**
 * Comp slice D: Crisp shared inbox/CRM basics, Intercom workflows +
 * resolution analytics. Generic tenant, no vertical assumptions.
 */
describe('comp-d shared inbox + workflows + resolution analytics', () => {
  const TEST_DB = join(__dirname, '__test_comp_d__.db');
  const JWT_SECRET = 'comp-d-test-secret';
  let db: any;
  let app: express.Express;
  let conversationRepo: ConversationRepository;
  let messageRepo: MessageRepository;
  let leadRepo: LeadRepository;
  let tokenA: string;
  let tenantA: string;
  let tokenB: string;

  async function request(method: string, path: string, body?: any, token?: string) {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h['Authorization'] = `Bearer ${token}`;
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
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

  function seedConversation(tenantId: string, sessionId: string, visitorText: string) {
    const conv = conversationRepo.create(tenantId, sessionId);
    messageRepo.create({
      conversationId: conv.id, tenantId, role: 'user', content: visitorText, sequenceNumber: 1,
    });
    messageRepo.create({
      conversationId: conv.id, tenantId, role: 'assistant', content: 'Happy to help.', sequenceNumber: 2, sender: 'bot',
    });
    conversationRepo.incrementMessageCount(conv.id, 2, tenantId);
    return conv;
  }

  beforeAll(async () => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const refreshTokenRepo = new RefreshTokenRepository(db);
    conversationRepo = new ConversationRepository(db);
    messageRepo = new MessageRepository(db);
    leadRepo = new LeadRepository(db);
    const handoffReqRepo = new HandoffRequestRepository(db);
    const teamMemberRepo = new TeamMemberRepository(db);
    const handoff = new SessionHandoffService(conversationRepo);

    const a = express();
    a.use(express.json({ limit: '10mb' }));
    a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
    const auth = authMiddleware(JWT_SECRET);
    const tenantGuard = requireTenant(tenantRepo);
    a.use('/api/sessions', auth, tenantGuard,
      createAgentChatRoutes(conversationRepo, messageRepo, handoff, leadRepo, handoffReqRepo, teamMemberRepo));
    a.use('/api/inbox-workflows', auth, tenantGuard,
      createInboxWorkflowRoutes({ db, conversationRepo, leadRepo, teamMemberRepo }));
    a.use('/api/analytics', auth, tenantGuard, createAnalyticsRoutes(new AnalyticsService(db), db));
    app = a;

    const signupA = await request('POST', '/api/auth/signup', {
      email: 'compd-a@test.com', password: 'password123', name: 'Comp D A', companyName: 'Comp D Corp A',
    });
    tokenA = signupA.body.token;
    tenantA = signupA.body.tenant.id;
    const signupB = await request('POST', '/api/auth/signup', {
      email: 'compd-b@test.com', password: 'password123', name: 'Comp D B', companyName: 'Comp D Corp B',
    });
    tokenB = signupB.body.token;
  });

  afterAll(() => {
    try { db?.close?.(); } catch {}
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('triage: priority/tags/snooze/assign-to-me, filters, cross-tenant 404', async () => {
    const conv = seedConversation(tenantA, 'sess-triage', 'My order is late, this is urgent');
    const patch = await request('PATCH', `/api/sessions/${conv.id}/inbox`,
      { priority: 'urgent', tags: ['late-order', 'late-order'] }, tokenA);
    expect(patch.status).toBe(200);
    expect(patch.body.priority).toBe('urgent');
    expect(patch.body.tags).toEqual(['late-order']);

    const badPriority = await request('PATCH', `/api/sessions/${conv.id}/inbox`,
      { priority: 'critical' }, tokenA);
    expect(badPriority.status).toBe(400);

    const foreign = await request('PATCH', `/api/sessions/${conv.id}/inbox`,
      { priority: 'low' }, tokenB);
    expect(foreign.status).toBe(404);

    const urgent = await request('GET', '/api/sessions?filter=urgent', undefined, tokenA);
    expect(urgent.body.sessions.some((s: any) => s.id === conv.id)).toBe(true);
    const unassigned = await request('GET', '/api/sessions?filter=unassigned', undefined, tokenA);
    expect(unassigned.body.sessions.some((s: any) => s.id === conv.id)).toBe(true);

    const snooze = await request('PATCH', `/api/sessions/${conv.id}/inbox`,
      { snoozedUntil: new Date(Date.now() + 3600_000).toISOString() }, tokenA);
    expect(snooze.status).toBe(200);
    const waiting = await request('GET', '/api/sessions?filter=waiting', undefined, tokenA);
    expect(waiting.body.sessions.some((s: any) => s.id === conv.id)).toBe(false);
    const snoozed = await request('GET', '/api/sessions?filter=snoozed', undefined, tokenA);
    expect(snoozed.body.sessions.some((s: any) => s.id === conv.id)).toBe(true);
    await request('PATCH', `/api/sessions/${conv.id}/inbox`, { snoozedUntil: null }, tokenA);
  });

  it('internal notes are stored, never become visitor messages', async () => {
    const conv = seedConversation(tenantA, 'sess-notes', 'Where is my invoice?');
    const note = await request('POST', `/api/sessions/${conv.id}/notes`,
      { content: 'Check billing before replying' }, tokenA);
    expect(note.status).toBe(201);
    const notes = await request('GET', `/api/sessions/${conv.id}/notes`, undefined, tokenA);
    expect(notes.body.notes).toHaveLength(1);
    const thread = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tokenA);
    expect(thread.body.messages.some((m: any) => m.content.includes('Check billing'))).toBe(false);
  });

  it('contact profile joins lead + history', async () => {
    const conv = seedConversation(tenantA, 'sess-contact', 'I run a clinic, pricing please');
    leadRepo.create({
      tenantId: tenantA, sessionId: 'sess-contact', conversationId: conv.id,
      name: 'Dr Test', email: 'dr@test.example', company: 'Test Clinic',
      qualificationStatus: 'sales_qualified', leadScore: 82,
      buyingIntent: 'high', source: 'chat',
    } as any);
    const res = await request('GET', `/api/sessions/${conv.id}/contact`, undefined, tokenA);
    expect(res.status).toBe(200);
    expect(res.body.contact.email).toBe('dr@test.example');
    expect(res.body.history.conversations).toBe(1);
  });

  it('workflow rule triages matching open chats on apply, idempotently', async () => {
    const conv = seedConversation(tenantA, 'sess-workflow', 'This is a refund request please');
    const created = await request('POST', '/api/inbox-workflows', {
      name: 'Refunds go urgent',
      conditions: { keyword: 'refund', unassignedOnly: true },
      actions: { setPriority: 'urgent', addTags: ['refund'] },
    }, tokenA);
    expect(created.status).toBe(201);

    const blank = await request('POST', '/api/inbox-workflows', {
      name: 'Blank', conditions: {}, actions: { setPriority: 'low' },
    }, tokenA);
    expect(blank.status).toBe(400);

    const applied = await request('POST', '/api/inbox-workflows/apply', {}, tokenA);
    expect(applied.status).toBe(200);
    expect(applied.body.updated).toBeGreaterThanOrEqual(1);
    const after = conversationRepo.findById(conv.id, tenantA);
    expect(after?.priority).toBe('urgent');
    expect(after?.tags).toContain('refund');

    const again = await request('POST', '/api/inbox-workflows/apply', {}, tokenA);
    expect(again.status).toBe(200);
    expect(conversationRepo.findById(conv.id, tenantA)?.tags?.filter((t) => t === 'refund')).toHaveLength(1);

    const list = await request('GET', '/api/inbox-workflows', undefined, tokenA);
    expect(list.body.rules).toHaveLength(1);
    const foreignList = await request('GET', '/api/inbox-workflows', undefined, tokenB);
    expect(foreignList.body.rules).toHaveLength(0);
  });

  it('resolve stamps human resolution; analytics rate/split/backlog honest', async () => {
    const conv = seedConversation(tenantA, 'sess-resolve', 'All sorted, thanks');
    const resolved = await request('POST', `/api/sessions/${conv.id}/resolve`, {}, tokenA);
    expect(resolved.status).toBe(200);
    expect(resolved.body.resolution).toBe('human');
    const again = await request('POST', `/api/sessions/${conv.id}/resolve`, {}, tokenA);
    expect(again.body.alreadyResolved).toBe(true);

    // An AI-stamped close (automated path) for the split.
    const aiConv = seedConversation(tenantA, 'sess-ai-resolved', 'What are your hours?');
    conversationRepo.updateStatus(aiConv.id, 'ended', tenantA);
    conversationRepo.updateSessionMeta(aiConv.id, {
      resolvedAt: new Date().toISOString(), resolution: 'ai',
    }, tenantA);

    const analytics = await request('GET', '/api/analytics/resolution', undefined, tokenA);
    expect(analytics.status).toBe(200);
    expect(analytics.body.resolvedConversations).toBe(2);
    expect(analytics.body.humanResolved).toBe(1);
    expect(analytics.body.aiResolved).toBe(1);
    expect(analytics.body.aiResolutionRatePercentage).toBe(50);
    expect(analytics.body.resolutionRatePercentage).toBeGreaterThan(0);
    expect(analytics.body.medianResolutionMinutes).not.toBeNull();
    expect(analytics.body.medianFirstResponseMinutes).not.toBeNull();
    expect(analytics.body.backlog.urgent).toBeGreaterThanOrEqual(1);
    expect(analytics.body.byPriority.find((p: any) => p.priority === 'urgent').open).toBeGreaterThanOrEqual(1);

    // Resolved chats leave the waiting inbox; reopen brings one back.
    const inbox = await request('GET', '/api/sessions', undefined, tokenA);
    expect(inbox.body.sessions.some((s: any) => s.id === conv.id)).toBe(false);
    const reopened = await request('POST', `/api/sessions/${conv.id}/reopen`, {}, tokenA);
    expect(reopened.status).toBe(200);
    expect(conversationRepo.findById(conv.id, tenantA)?.resolvedAt).toBeUndefined();
  });

  it('workflow matcher: empty conditions match nothing, keyword is case-insensitive', () => {
    const candidate = {
      id: 'x', startedAt: new Date().toISOString(), lastMessage: 'REFUND please', leadScore: 10,
    };
    expect(workflowMatches({}, candidate)).toBe(false);
    expect(workflowMatches({ keyword: 'refund' }, candidate)).toBe(true);
    expect(workflowMatches({ keyword: 'refund', minLeadScore: 50 }, candidate)).toBe(false);
    expect(sanitizeConditions({ keyword: 'x'.repeat(200) }).keyword).toHaveLength(80);
  });
});
