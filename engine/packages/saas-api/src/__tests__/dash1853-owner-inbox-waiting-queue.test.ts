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

// dash1853: the owner inbox lists were newest-200 with no totals, and
// OwnerInbox derived its waiting badges / "All clear" from the loaded
// page. 200 newer closed tickets (or approved payments) pushed the
// oldest still-waiting item out of the page entirely — the owner saw
// zero waiting while a customer/payment sat unanswered, and a pending
// payment hidden that way never gets approved, so the plan never
// starts. Waiting items must sort first (oldest waiting first, the
// order the FE already renders) so the cap cuts history, not the
// queue, and exact totals must ship so badges never undercount.

const TEST_DB = join(__dirname, '__test_dash1853__.db');
const JWT_SECRET = 'dash1853-test-secret';
const OWNER_EMAIL = 'platform-owner-dash1853@test.com';
const USER_EMAIL = 'shop-dash1853@test.com';

let db: any;
let app: express.Express;
let userToken: string;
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
const at = (month: number, day: number, minute = 0) =>
  new Date(Date.UTC(2026, month - 1, day, 0, minute)).toISOString();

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
  userToken = jwt.sign(
    { sub: user.id, email: USER_EMAIL, name: 'Shop', role: 'owner', tenantId: tenant.id, tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  const insertTicket = db.prepare(
    'INSERT INTO support_tickets (id, tenant_id, user_email, user_name, subject, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  // 3 oldest tickets still waiting; 1 replied; 205 newer closed bury them.
  for (let i = 0; i < 3; i++) {
    insertTicket.run(id('a', i), tenant.id, USER_EMAIL, 'Shop', `waiting ${i}`, 'dashboard', 'open', at(1, 1 + i), at(1, 1 + i));
  }
  insertTicket.run(id('b', 0), tenant.id, USER_EMAIL, 'Shop', 'replied', 'dashboard', 'replied', at(1, 10), at(1, 10));
  for (let i = 0; i < 205; i++) {
    insertTicket.run(id('c', i), tenant.id, i < 5 ? USER_EMAIL : 'other@test.com', 'X', `closed ${i}`, 'dashboard', 'closed', at(2, 1, i), at(2, 1, i));
  }

  const insertPayment = db.prepare(
    'INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, billing_period, amount, currency, wallet_account, screenshot_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 2; i++) {
    insertPayment.run(id('d', i), tenant.id, USER_EMAIL, 'starter', 'month', '5000', 'PKR', '0300', null, 'pending', at(1, 1 + i), at(1, 1 + i));
  }
  for (let i = 0; i < 205; i++) {
    insertPayment.run(id('e', i), tenant.id, USER_EMAIL, 'starter', 'month', '5000', 'PKR', '0300', null, 'approved', at(2, 1, i), at(2, 1, i));
  }

  const insertSub = db.prepare(
    'INSERT INTO subscription_requests (id, tenant_id, user_email, user_name, requested_plan, billing_period, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insertSub.run(id('f', 0), tenant.id, USER_EMAIL, 'Shop', 'starter', 'monthly', 'pending', at(1, 1), at(1, 1));
  for (let i = 1; i <= 205; i++) {
    insertSub.run(id('f', i), tenant.id, USER_EMAIL, 'Shop', 'starter', 'monthly', 'pending', at(2, 1, i), at(2, 1, i));
  }
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dash1853 owner inbox waiting queue', () => {
  it('tickets: waiting oldest-first survive the 200 cap, exact totals ship', async () => {
    const res = await request('/api/support/tickets?status=all', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.tickets).toHaveLength(200);
    expect(res.body.tickets.slice(0, 3).map((t: any) => t.subject))
      .toEqual(['waiting 0', 'waiting 1', 'waiting 2']);
    expect(res.body.tickets[3].subject).toBe('replied');
    expect(res.body.total).toBe(209);
    expect(res.body.waitingTotal).toBe(3);
  });

  it('tickets status=open: oldest waiting first, total is the filtered count', async () => {
    const res = await request('/api/support/tickets?status=open', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.tickets.map((t: any) => t.subject)).toEqual(['waiting 0', 'waiting 1', 'waiting 2']);
    expect(res.body.total).toBe(3);
    expect(res.body.waitingTotal).toBe(3);
  });

  it('tickets user scope: totals count only the caller\'s own tickets', async () => {
    const res = await request('/api/support/tickets?status=all', userToken);
    expect(res.status).toBe(200);
    // 3 waiting + 1 replied + 5 own closed; the 200 other-user closed excluded.
    expect(res.body.total).toBe(9);
    expect(res.body.waitingTotal).toBe(3);
    expect(res.body.tickets).toHaveLength(9);
  });

  it('payments: pending oldest-first survive the cap, exact totals ship', async () => {
    const res = await request('/api/support/payments', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.payments).toHaveLength(200);
    expect(res.body.payments.slice(0, 2).map((p: any) => p.id)).toEqual([id('d', 0), id('d', 1)]);
    expect(res.body.total).toBe(207);
    expect(res.body.waitingTotal).toBe(2);
  });

  it('inbox aggregate: same waiting-first order and totals for all three lists', async () => {
    const res = await request('/api/support/inbox', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.tickets.slice(0, 3).map((t: any) => t.subject))
      .toEqual(['waiting 0', 'waiting 1', 'waiting 2']);
    expect(res.body.payments.slice(0, 2).map((p: any) => p.id)).toEqual([id('d', 0), id('d', 1)]);
    expect(res.body.subRequests[0].id).toBe(id('f', 0));
    expect(res.body.ticketsTotal).toBe(209);
    expect(res.body.ticketsWaitingTotal).toBe(3);
    expect(res.body.paymentsTotal).toBe(207);
    expect(res.body.paymentsWaitingTotal).toBe(2);
    expect(res.body.subRequestsTotal).toBe(206);
  });

  it('OwnerInbox badges read server waiting totals, truncation disclosed', () => {
    const src = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/OwnerInbox.tsx'), 'utf8');
    expect(src).toContain('waitingTotal');
    expect(src).toContain('most recent');
  });
});
