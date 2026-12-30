import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, LeadRepository, HandoffRequestRepository,
  SessionHandoffService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAgentChatRoutes } from '../routes/agent-chat';
import { requestHandoff } from '../services/handoff-request';

// dash1553-dec29 — a visitor who asks for a human goes through
// requestHandoff, which flips the conversation to human_takeover with
// NO assigned agent (AI muted, nobody replying yet) and leaves a
// pending handoff request. GET /api/sessions only flagged
// needsTakeover for ai_managed sessions, so the Agent Inbox
// "Waiting for you" filter/count excluded exactly the visitors
// waiting for a person, while "You are replying" claimed them and
// the composer Send always 403'd (not assigned). The waiting signal
// must key on "no agent assigned", not on ai_managed alone.
describe('dash1553 agent inbox — visitor-requested handoff waits for a person', () => {
  const TEST_DB = join(__dirname, '__test_dash1553__.db');
  const JWT_SECRET = 'dash1553-test-secret';

  let db: any;
  let app: express.Express;
  let conversationRepo: ConversationRepository;
  let leadRepo: LeadRepository;
  let handoffReqRepo: HandoffRequestRepository;
  let token: string;
  let tenantId: string;

  async function request(method: string, path: string, body?: any, tok?: string) {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (tok) h['Authorization'] = `Bearer ${tok}`;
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

  beforeAll(async () => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const refreshTokenRepo = new RefreshTokenRepository(db);
    conversationRepo = new ConversationRepository(db);
    const messageRepo = new MessageRepository(db);
    leadRepo = new LeadRepository(db);
    handoffReqRepo = new HandoffRequestRepository(db);
    const handoff = new SessionHandoffService(conversationRepo);

    const a = express();
    a.use(express.json({ limit: '10mb' }));
    a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
    a.use('/api/sessions', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
      createAgentChatRoutes(conversationRepo, messageRepo, handoff, leadRepo, handoffReqRepo));
    app = a;

    const signup = await request('POST', '/api/auth/signup', {
      email: 'dash1553@test.com', password: 'password123', name: 'Dash1553', companyName: 'Dash1553 Co',
    });
    expect(signup.status).toBeLessThan(300);
    token = signup.body.token;
    tenantId = signup.body.tenant.id;
  });

  afterAll(() => {
    try { db.close(); } catch {}
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('flags a visitor-requested handoff as needsTakeover until an agent is assigned', async () => {
    conversationRepo.create(tenantId, 'dash1553-waiting');
    const { conversation } = requestHandoff(
      { conversationRepo, handoffRepo: handoffReqRepo, leadRepo },
      { tenantId, sessionId: 'dash1553-waiting', email: 'visitor@example.com', message: 'Talk to a person please' },
    );
    // The real handoff path: AI muted, nobody assigned yet.
    expect(conversation.sessionState).toBe('human_takeover');
    expect(conversation.assignedAgentId).toBeFalsy();

    const res = await request('GET', '/api/sessions', undefined, token);
    expect(res.status).toBe(200);
    const session = res.body.sessions.find((s: any) => s.sessionId === 'dash1553-waiting');
    expect(session).toBeTruthy();
    expect(session.pendingHandoff).toBe(true);
    expect(session.assignedAgentId).toBeFalsy();
    expect(session.needsTakeover).toBe(true);
  });

  it('stops flagging once an agent actually takes over', async () => {
    const conv = conversationRepo.findBySession(tenantId, 'dash1553-waiting')!;
    const takeover = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, token);
    expect(takeover.status).toBe(200);

    const res = await request('GET', '/api/sessions', undefined, token);
    const session = res.body.sessions.find((s: any) => s.sessionId === 'dash1553-waiting');
    expect(session.assignedAgentId).toBeTruthy();
    expect(session.needsTakeover).toBe(false);
  });
});
