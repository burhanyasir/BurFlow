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

// dash1832: takeover summary.lastMessages read page 1 at limit 5 —
// listByConversation orders sequence ASC, so that is the OLDEST five
// messages, not the last five. Past five messages the agent taking
// over was handed the start of the thread labelled "lastMessages"
// (same stale-window class sup1432 fixed for copilot drafts via
// listLatestByConversation). The summary must carry the latest five
// of the OWN tenant in sequence order: a planted cross-tenant row
// inside the conversation must never surface in another tenant's
// takeover summary.

const TEST_DB = join(__dirname, '__test_dash1832__.db');
const JWT_SECRET = 'dash1832-secret';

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
    email: 'dash1832-a@test.com', password: 'password123', name: 'Dash A', companyName: 'Dash Corp A',
  });
  tenantAToken = signupA.body.token;
  tenantAId = signupA.body.tenant.id;
  const signupB = await request('POST', '/api/auth/signup', {
    email: 'dash1832-b@test.com', password: 'password123', name: 'Dash B', companyName: 'Dash Corp B',
  });
  tenantBToken = signupB.body.token;
  tenantBId = signupB.body.tenant.id;
});

afterAll(() => {
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash1832 takeover summary lastMessages window', () => {
  it('returns the latest five messages, not the oldest five', async () => {
    const conv = seedConversation(tenantAId, 'dash1832-long', 8);
    const res = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.summary.lastMessages.map((m: any) => m.content))
      .toEqual(['msg-4', 'msg-5', 'msg-6', 'msg-7', 'msg-8']);
    expect(res.body.summary.lastMessages.map((m: any) => m.role))
      .toEqual(['assistant', 'user', 'assistant', 'user', 'assistant']);
  });

  it('never surfaces a planted cross-tenant row, and still fills five own messages', async () => {
    const conv = seedConversation(tenantAId, 'dash1832-planted', 6);
    messageRepo.create({
      conversationId: conv.id,
      tenantId: tenantBId,
      role: 'user',
      content: 'planted-cross-tenant-secret',
      sequenceNumber: 7,
    });
    const res = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, tenantAToken);
    expect(res.status).toBe(200);
    const contents = res.body.summary.lastMessages.map((m: any) => m.content);
    expect(contents).toEqual(['msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
    expect(JSON.stringify(res.body)).not.toContain('planted-cross-tenant-secret');
  });

  it('short thread under the window is unchanged', async () => {
    const conv = seedConversation(tenantAId, 'dash1832-short', 3);
    const res = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, tenantAToken);
    expect(res.status).toBe(200);
    expect(res.body.summary.lastMessages.map((m: any) => m.content))
      .toEqual(['msg-1', 'msg-2', 'msg-3']);
  });

  it('cross-tenant takeover stays 404', async () => {
    const conv = seedConversation(tenantAId, 'dash1832-iso', 6);
    const res = await request('POST', `/api/sessions/${conv.id}/takeover`, {}, tenantBToken);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('msg-6');
  });

  it('repo latest window tenant-scopes rows and total when a tenant is given', () => {
    const conv = seedConversation(tenantAId, 'dash1832-repo', 6);
    messageRepo.create({
      conversationId: conv.id,
      tenantId: tenantBId,
      role: 'user',
      content: 'planted-repo-secret',
      sequenceNumber: 7,
    });
    const scoped = (messageRepo.listLatestByConversation as any)(conv.id, 5, tenantAId);
    expect(scoped.messages.map((m: any) => m.content))
      .toEqual(['msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
    expect(scoped.total).toBe(6);
    // Unscoped callers (copilot) keep the previous behaviour.
    const unscoped = messageRepo.listLatestByConversation(conv.id, 5);
    expect(unscoped.total).toBe(7);
    expect(unscoped.messages[unscoped.messages.length - 1].content).toBe('planted-repo-secret');
  });
});
