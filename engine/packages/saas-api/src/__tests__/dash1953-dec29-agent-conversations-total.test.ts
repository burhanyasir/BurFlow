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

// dash1953: GET /support/agent-conversations capped at the requested
// limit (OwnerInbox asks 50) but shipped no exact total — the only
// owner list in the inbox without one (tickets/payments got theirs in
// dash1853). OwnerInbox therefore guessed truncation from
// `sortedConvs.length >= 50`: with exactly 50 chats in existence it
// claimed older chats might be hidden, and with 5,000 it could not
// say how many were cut. The endpoint must ship the exact total and
// the panel must render "Showing X of Y" from it, like its siblings.

const TEST_DB = join(__dirname, '__test_dash1953__.db');
const JWT_SECRET = 'dash1953-test-secret';
const OWNER_EMAIL = 'platform-owner-dash1953@test.com';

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
  const shop = userRepo.create({ email: 'shop-dash1953@test.com', password: 'password123', name: 'Shop' });
  const tenant = tenantRepo.create({ name: 'Shop', ownerId: shop.id });

  // 73 visitor chats across the platform; the panel asks for 50.
  const insertConv = db.prepare(
    'INSERT INTO conversations (id, tenant_id, session_id, started_at, message_count, status) VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 73; i++) {
    insertConv.run(id('a', i), tenant.id, `sess-${i}`,
      new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), 1, 'active');
  }
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash1953 agent-conversations exact total', () => {
  it('limit=50 ships 50 rows and the exact total 73', async () => {
    const res = await request('/api/support/agent-conversations?limit=50', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(50);
    expect(res.body.total).toBe(73);
  });

  it('total is independent of the requested limit', async () => {
    const res = await request('/api/support/agent-conversations?limit=10', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(10);
    expect(res.body.total).toBe(73);
  });

  it('limit above the row count still reports the true total (no fake truncation)', async () => {
    const res = await request('/api/support/agent-conversations?limit=200', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(73);
    expect(res.body.total).toBe(73);
  });

  it('OwnerInbox renders the exact total instead of guessing from page size', () => {
    const src = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/OwnerInbox.tsx'), 'utf8');
    expect(src).toContain('convsTotal');
    expect(src).not.toContain('sortedConvs.length >= 50');
  });
});
