import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  SubscriptionRepository, MessageRepository, TeamMemberRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createSupportRoutes } from '../routes/support';

// dash1353-dec29: the owner inbox visitor-chat transcript read the
// OLDEST 100 messages (listByConversation page 1) and dropped the
// total. Past 100 messages the platform owner replying from
// OwnerInbox never saw the visitor's latest message — the header
// claimed the full message_count while the transcript silently ended
// at message 100. The read must return the LATEST window (the context
// a reply answers) with the exact total shipped so the cut can be
// named. Tenant scoping (security95) must hold.

const TEST_DB = join(__dirname, '__test_dash1353__.db');
const JWT_SECRET = 'dash1353-test-secret';
const OWNER_EMAIL = 'platform-owner-dash1353@test.com';
const USER_EMAIL = 'shop-dash1353@test.com';
const CONV_LONG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONV_SHORT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let db: any;
let app: express.Express;
let ownerToken: string;

function request(path: string, token: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      r.end();
    });
  });
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);

  app = express();
  app.use(express.json());
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db),
    new SubscriptionRepository(db), new WidgetConfigRepository(db),
    new TeamMemberRepository(db), db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));

  const user = userRepo.create({ email: USER_EMAIL, password: 'password123', name: 'Shop' });
  const tenant = tenantRepo.create({ name: 'Shop', ownerId: user.id });
  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  const insertConv = db.prepare(
    'INSERT INTO conversations (id, tenant_id, session_id, started_at, message_count, status) VALUES (?, ?, ?, ?, ?, ?)');
  const insertMsg = db.prepare(
    'INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const at = (seq: number) => new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString();

  insertConv.run(CONV_LONG, tenant.id, 'sess-long', at(0), 105, 'active');
  for (let seq = 1; seq <= 105; seq++) {
    insertMsg.run(`msg-long-${seq}`, CONV_LONG, tenant.id, seq % 2 ? 'user' : 'assistant', `message ${seq}`, seq, at(seq));
  }
  insertConv.run(CONV_SHORT, tenant.id, 'sess-short', at(0), 3, 'active');
  for (let seq = 1; seq <= 3; seq++) {
    insertMsg.run(`msg-short-${seq}`, CONV_SHORT, tenant.id, 'user', `short ${seq}`, seq, at(seq));
  }
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash1353 owner transcript latest window', () => {
  it('past 100 messages the owner sees the latest window and the exact total', async () => {
    const res = await request(`/api/support/agent-conversations/${CONV_LONG}/messages`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(105);
    expect(res.body.messages).toHaveLength(100);
    expect(res.body.messages[0].content).toBe('message 6');
    expect(res.body.messages[99].content).toBe('message 105');
  });

  it('a short chat ships complete with its exact total', async () => {
    const res = await request(`/api/support/agent-conversations/${CONV_SHORT}/messages`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.messages.map((m: any) => m.content)).toEqual(['short 1', 'short 2', 'short 3']);
  });
});
