import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, LeadRepository,
  HandoffRequestRepository, SessionHandoffService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createAgentChatRoutes } from '../routes/agent-chat';

// dash2032: GET /api/sessions/:id/messages read page 1 at limit 500 —
// listByConversation orders sequence ASC, so that is the OLDEST 500
// messages. Past 500 messages the agent inbox thread view (polled
// every 3s, scrolled to the end) silently stopped showing the latest
// messages: the owner/agent saw a stale thread and never the newest
// visitor/agent turns. Same stale-window class dash1832 fixed for the
// takeover summary via listLatestByConversation. The thread must
// carry the LATEST 500 of the OWN tenant in sequence order, with
// `total` the full own-tenant count (total > messages.length is the
// truncation signal, as before; the frontend renders messages only
// and ignores total, so no pagination contract is invented). A
// planted cross-tenant row inside the conversation must never
// surface and must not shrink the window or inflate total.

const TEST_DB = join(__dirname, '__test_dash2032__.db');
const JWT_SECRET = 'dash2032-test-secret';

let db: Database.Database;
let app: express.Express;
let conversationRepo: ConversationRepository;
let messageRepo: MessageRepository;
let tenantAToken = ''; let tenantAId = '';
let tenantBToken = ''; let tenantBId = '';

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
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function seedConversation(tenantId: string, sessionId: string, count: number) {
  const conv = conversationRepo.create(tenantId, sessionId);
  for (let i = 1; i <= count; i++) {
    messageRepo.create({
      conversationId: conv.id,
      tenantId,
      role: i % 2 === 1 ? 'user' : 'assistant',
      content: `msg-${i}`,
      sequenceNumber: i,
    });
  }
  return conv;
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);

  const a = express();
  a.use(express.json({ limit: '10mb' }));
  a.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  a.use('/api/sessions', auth, tenantGuard, createAgentChatRoutes(
    conversationRepo, messageRepo, new SessionHandoffService(conversationRepo), leadRepo, handoffReqRepo,
  ));
  app = a;

  const signupA = await request('POST', '/api/auth/signup', {
    email: 'dash2032-a@test.com', password: 'password123', name: 'Dash A', companyName: 'Dash Corp A',
  });
  tenantAToken = signupA.body.token;
  tenantAId = signupA.body.tenant.id;
  const signupB = await request('POST', '/api/auth/signup', {
    email: 'dash2032-b@test.com', password: 'password123', name: 'Dash B', companyName: 'Dash Corp B',
  });
  tenantBToken = signupB.body.token;
  tenantBId = signupB.body.tenant.id;
});

afterAll(() => {
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash2032 session messages latest window', () => {
  it('past 500 messages returns the latest 500 in sequence order, total is the full count', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-long', 505);
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(505);
    expect(res.body.messages).toHaveLength(500);
    expect(res.body.messages[0].content).toBe('msg-6');
    expect(res.body.messages[0].sequenceNumber).toBe(6);
    expect(res.body.messages[499].content).toBe('msg-505');
    expect(res.body.messages[499].sequenceNumber).toBe(505);
    const seqs = res.body.messages.map((m: any) => m.sequenceNumber);
    expect(seqs).toEqual([...seqs].sort((x: number, y: number) => x - y));
  });

  it('exactly 500 messages returns all of them', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-exact', 500);
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(500);
    expect(res.body.messages).toHaveLength(500);
    expect(res.body.messages[0].content).toBe('msg-1');
    expect(res.body.messages[499].content).toBe('msg-500');
  });

  it('short thread under the window is unchanged', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-short', 3);
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.messages.map((m: any) => m.content)).toEqual(['msg-1', 'msg-2', 'msg-3']);
    expect(res.body.sessionState).toBeDefined();
    expect(res.body.conversationId).toBe(conv.id);
  });

  it('never surfaces a planted cross-tenant row, and total counts own tenant only', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-planted', 6);
    messageRepo.create({
      conversationId: conv.id,
      tenantId: tenantBId,
      role: 'user',
      content: 'planted-cross-tenant-secret',
      sequenceNumber: 7,
    });
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(6);
    expect(res.body.messages.map((m: any) => m.content))
      .toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
    expect(JSON.stringify(res.body)).not.toContain('planted-cross-tenant-secret');
  });

  it('planted newest row does not shrink the latest window on a long thread', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-planted-long', 505);
    messageRepo.create({
      conversationId: conv.id,
      tenantId: tenantBId,
      role: 'user',
      content: 'planted-newest-secret',
      sequenceNumber: 506,
    });
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(505);
    expect(res.body.messages).toHaveLength(500);
    expect(res.body.messages[0].content).toBe('msg-6');
    expect(res.body.messages[499].content).toBe('msg-505');
    expect(JSON.stringify(res.body)).not.toContain('planted-newest-secret');
  });

  it('cross-tenant thread read stays 404 with no message leak', async () => {
    const conv = seedConversation(tenantAId, 'dash2032-iso', 6);
    const res = await request('GET', `/api/sessions/${conv.id}/messages`, undefined, tenantBToken);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('msg-6');
  });
});
