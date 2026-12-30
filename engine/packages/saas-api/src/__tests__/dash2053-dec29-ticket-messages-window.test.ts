import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, readFileSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  SubscriptionRepository, MessageRepository, TeamMemberRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createSupportRoutes } from '../routes/support';

// dash2053: GET /support/tickets/:ticketId returned EVERY message in
// the thread in one synchronous read, each up to 10,000 chars — the
// last unbounded owner-inbox payload (ticket/payment lists capped in
// dash1853, visitor transcript windowed in dash1353, agent-conversation
// list totalled in dash1953). A long-lived ticket shipped megabytes to
// OwnerInbox and rendered all of it. The endpoint must ship the latest
// window (the end the owner replies from) plus the exact total, and
// the panel must name the cut instead of posing as the whole thread.

const TEST_DB = join(__dirname, '__test_dash2053__.db');
const JWT_SECRET = 'dash2053-test-secret';
const OWNER_EMAIL = 'platform-owner-dash2053@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;
let bigTicketId: string;
let smallTicketId: string;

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

const id = (prefix: string, n: number) => (prefix + n.toString(16)).padStart(32, '0');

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

  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  const insertTicket = db.prepare(
    'INSERT INTO support_tickets (id, tenant_id, user_email, user_name, subject, source, status, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)');
  const insertMessage = db.prepare(
    'INSERT INTO support_messages (id, ticket_id, sender_type, sender_email, content, created_at) VALUES (?, ?, ?, ?, ?, ?)');

  bigTicketId = id('b', 1);
  insertTicket.run(bigTicketId, 'customer@test.com', 'Customer', 'Long thread', 'dashboard', 'open',
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  for (let i = 0; i < 215; i++) {
    insertMessage.run(id('c', i), bigTicketId, i % 2 ? 'owner' : 'user',
      i % 2 ? OWNER_EMAIL : 'customer@test.com', `message-${i}`,
      new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
  }

  smallTicketId = id('b', 2);
  insertTicket.run(smallTicketId, 'customer@test.com', 'Customer', 'Short thread', 'dashboard', 'open',
    '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
  for (let i = 0; i < 3; i++) {
    insertMessage.run(id('d', i), smallTicketId, 'user', 'customer@test.com', `small-${i}`,
      new Date(Date.UTC(2026, 0, 2, 0, i)).toISOString());
  }
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash2053 ticket messages latest window + exact total', () => {
  it('215-message ticket ships the latest 200, oldest-first, with total 215', async () => {
    const res = await request(`/api/support/tickets/${bigTicketId}`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(215);
    expect(res.body.messages).toHaveLength(200);
    // Latest window: messages 15..214, in thread order.
    expect(res.body.messages[0].content).toBe('message-15');
    expect(res.body.messages[199].content).toBe('message-214');
  });

  it('short ticket ships every message with its true total (no fake truncation)', async () => {
    const res = await request(`/api/support/tickets/${smallTicketId}`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.messages.map((m: any) => m.content)).toEqual(['small-0', 'small-1', 'small-2']);
  });

  it('unknown ticket still 404s', async () => {
    const res = await request(`/api/support/tickets/${id('e', 9)}`, ownerToken);
    expect(res.status).toBe(404);
  });

  it('OwnerInbox names the ticket cut from the exact total', () => {
    const src = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/OwnerInbox.tsx'), 'utf8');
    expect(src).toContain('ticketMessagesTotal');
    expect(src).toContain('ownerTranscriptCoverageNote(ticketMessages.length, ticketMessagesTotal)');
  });
});
