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

// security16: the support router bypassed the validate.ts conventions
// every other router follows. Ticket/payment fields were stored with no
// type or length check (an object subject/amount/content reached the DB
// bind and 500'd; a 256KB subject/message was stored verbatim for the
// owner inbox), screenshotUrl accepted any scheme even though the owner
// inbox renders it as an <img src> (the knowledge-base sourceUrl guard
// exists for exactly this stored-URL class), approve/reject notes were
// bound unvalidated AFTER the plan had already been activated, and the
// ticket/payment lists returned the whole table synchronously (the
// aggregated inbox was already bounded to 200; these two were missed).

const TEST_DB = join(__dirname, '__test_security16__.db');
const JWT_SECRET = 'security16-test-secret';
const OWNER_EMAIL = 'platform-owner-sec16@test.com';

let db: any;
let app: express.Express;
let userToken: string;
let ownerToken: string;
let tenantId: string;

function request(method: string, path: string, body?: any, token?: string) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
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
  const subRepo = new SubscriptionRepository(db);

  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db),
    subRepo, new WidgetConfigRepository(db), new TeamMemberRepository(db), db,
    JWT_SECRET, { send: async () => ({ ok: true }) } as any,
  ));

  const user = userRepo.create({ email: 'shop-sec16@test.com', password: 'password123', name: 'Shop' });
  const tenant = tenantRepo.create({ name: 'Shop', ownerId: user.id });
  tenantId = tenant.id;
  userToken = jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: 'owner', tenantId: tenant.id, tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('security16 support input validation', () => {
  it('control: a normal ticket is created', async () => {
    const res = await request('POST', '/api/support/tickets',
      { subject: 'Billing question', message: 'Please help', source: 'dashboard' }, userToken);
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBeTruthy();
  });

  it('object subject/message/source are 400, not a DB-bind 500', async () => {
    for (const body of [
      { subject: { x: 1 }, message: 'hi' },
      { subject: 'hi', message: ['hi'] },
      { subject: 'hi', message: 'hi', source: { x: 1 } },
    ]) {
      const res = await request('POST', '/api/support/tickets', body, userToken);
      expect(res.status).toBe(400);
    }
  });

  it('oversized subject/message/source are 400', async () => {
    for (const body of [
      { subject: 's'.repeat(5000), message: 'hi' },
      { subject: 'hi', message: 'm'.repeat(50_000) },
      { subject: 'hi', message: 'hi', source: 'x'.repeat(500) },
    ]) {
      const res = await request('POST', '/api/support/tickets', body, userToken);
      expect(res.status).toBe(400);
    }
  });

  it('control: payment confirmation with an https screenshot is accepted', async () => {
    const res = await request('POST', '/api/support/payment-confirm', {
      requestedPlan: 'starter', amount: '5000', walletAccount: '0300-1234567',
      screenshotUrl: 'https://example.com/proof.png',
    }, userToken);
    expect(res.status).toBe(200);
  });

  it('non-http(s) screenshotUrl is rejected (rendered as <img src> in owner inbox)', async () => {
    for (const screenshotUrl of [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'https://user:pass@example.com/proof.png',
      { url: 'https://example.com/proof.png' },
    ]) {
      const res = await request('POST', '/api/support/payment-confirm', {
        requestedPlan: 'starter', amount: '5000', screenshotUrl,
      }, userToken);
      expect(res.status).toBe(400);
    }
  });

  it('object/oversized amount and walletAccount are 400', async () => {
    for (const body of [
      { requestedPlan: 'starter', amount: { value: 5000 } },
      { requestedPlan: 'starter', amount: '9'.repeat(500) },
      { requestedPlan: 'starter', amount: '5000', walletAccount: ['0300'] },
      { requestedPlan: 'starter', amount: '5000', walletAccount: 'w'.repeat(5000) },
    ]) {
      const res = await request('POST', '/api/support/payment-confirm', body, userToken);
      expect(res.status).toBe(400);
    }
  });

  it('owner ticket reply with object/oversized content is 400', async () => {
    const created = await request('POST', '/api/support/tickets',
      { subject: 'Reply target', message: 'hi', source: 'dashboard' }, userToken);
    const ticketId = created.body.ticketId;
    for (const content of [{ x: 1 }, 'c'.repeat(50_000)]) {
      const res = await request('POST', `/api/support/tickets/${ticketId}/messages`,
        { content }, ownerToken);
      expect(res.status).toBe(400);
    }
    const ok = await request('POST', `/api/support/tickets/${ticketId}/messages`,
      { content: 'Thanks, looking into it.' }, ownerToken);
    expect(ok.status).toBe(200);
  });

  it('approve with object notes is 400 BEFORE any plan activation', async () => {
    const created = await request('POST', '/api/support/payment-confirm', {
      requestedPlan: 'pro', amount: '9000', walletAccount: '0300-1234567',
    }, userToken);
    expect(created.status).toBe(200);
    const res = await request('POST', `/api/support/payments/${created.body.paymentId}/approve`,
      { notes: { x: 1 } }, ownerToken);
    expect(res.status).toBe(400);
    const row = db.prepare('SELECT status FROM payment_confirmations WHERE id = ?')
      .get(created.body.paymentId) as any;
    expect(row.status).toBe('pending');
    const tenant = db.prepare('SELECT plan FROM tenants WHERE id = ?').get(tenantId) as any;
    expect(tenant.plan).not.toBe('pro');
  });

  it('ticket and payment lists are bounded to the newest 200', async () => {
    const now = new Date().toISOString();
    const insertTicket = db.prepare(
      'INSERT INTO support_tickets (id, tenant_id, user_email, user_name, subject, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insertPayment = db.prepare(
      'INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, billing_period, amount, currency, wallet_account, screenshot_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 250; i++) {
      const id = i.toString(16).padStart(32, '0');
      insertTicket.run(id, tenantId, 'shop-sec16@test.com', 'Shop', `bulk ${i}`, 'dashboard', 'open', now, now);
      insertPayment.run(id, tenantId, 'shop-sec16@test.com', 'starter', 'month', '5000', 'PKR', '0300', null, 'pending', now, now);
    }
    const tickets = await request('GET', '/api/support/tickets?status=all', undefined, ownerToken);
    expect(tickets.status).toBe(200);
    expect(tickets.body.tickets.length).toBeLessThanOrEqual(200);
    const payments = await request('GET', '/api/support/payments', undefined, ownerToken);
    expect(payments.status).toBe(200);
    expect(payments.body.payments.length).toBeLessThanOrEqual(200);
  });
});
