/**
 * Security131: customer payment-proof screenshot URL auto-loaded in the
 * platform owner's browser (intranet probe / tracking / credential leak).
 *
 * security16 fenced the write side to http(s) without credentials, but
 * a public-host check was never added: `http://127.0.0.1:2375/...`,
 * `http://169.254.169.254/...` or `http://printer.local/...` as
 * screenshotUrl is accepted, stored, and OwnerInbox renders it as a raw
 * `<img src={selectedPayment.screenshot_url}>` — the one frontend img
 * sink not routed through safeImageUrl. Opening the payment in the
 * owner inbox therefore fires a GET from the OWNER's browser at an
 * attacker-chosen intranet address (no click), and any public URL is a
 * tracking pixel that also receives the dashboard Referer.
 *
 * Legacy rows (pre-security16 scheme/credential forms, or any other
 * writer) reached the same raw sink, and GET /payments returned the
 * stored value verbatim.
 *
 * Fix: write side rejects private/loopback/link-local/local hostnames
 * (isPrivateHostname, the SSRF guard's literal check — a payment proof
 * is hosted publicly or it is not viewable by the owner anyway); the
 * payments list nulls any stored screenshot_url that is not a public
 * http(s) image URL; OwnerInbox renders through safeImageUrl with
 * referrerPolicy="no-referrer". Ordinary public https/http proof URLs
 * stay byte-identical.
 */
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

const TEST_DB = join(__dirname, '__test_security131__.db');
const JWT_SECRET = 'security131-test-secret';
const OWNER_EMAIL = 'platform-owner-sec131@test.com';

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

  const user = userRepo.create({ email: 'shop-sec131@test.com', password: 'password123', name: 'Shop' });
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

describe('security131 payment screenshot intranet probe', () => {
  it('control: a public https screenshot is accepted and listed verbatim', async () => {
    const res = await request('POST', '/api/support/payment-confirm', {
      requestedPlan: 'starter', amount: '5000', walletAccount: '0300-1234567',
      screenshotUrl: 'https://cdn.example.com/proof.png',
    }, userToken);
    expect(res.status).toBe(200);
    const list = await request('GET', '/api/support/payments', undefined, ownerToken);
    const row = list.body.payments.find((p: any) => p.id === res.body.paymentId);
    expect(row.screenshot_url).toBe('https://cdn.example.com/proof.png');
  });

  it('private/loopback/link-local/local screenshot hosts are rejected at submit', async () => {
    for (const screenshotUrl of [
      'http://127.0.0.1:2375/v1.24/containers/json',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/admin',
      'http://10.0.0.5/proof.png',
      'http://[::1]/proof.png',
      'http://localhost:8080/proof.png',
      'https://printer.local/proof.png',
      'https://metadata.google.internal/proof.png',
    ]) {
      const res = await request('POST', '/api/support/payment-confirm', {
        requestedPlan: 'starter', amount: '5000', screenshotUrl,
      }, userToken);
      expect(res.status, screenshotUrl).toBe(400);
    }
  });

  it('legacy stored unsafe screenshot URLs are nulled in the owner list', async () => {
    const now = new Date().toISOString();
    const insert = db.prepare(
      'INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, billing_period, amount, currency, wallet_account, screenshot_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const legacy: Array<[string, string]> = [
      ['a'.repeat(32), 'http://127.0.0.1:2375/probe'],
      ['b'.repeat(32), 'https://user:pass@evil.example/proof.png'],
      ['c'.repeat(32), 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+'],
      ['d'.repeat(32), '//evil.example/pixel.png'],
    ];
    for (const [id, url] of legacy) {
      insert.run(id, tenantId, 'shop-sec131@test.com', 'starter', 'month', '5000', 'PKR', '0300', url, 'pending', now, now);
    }
    const list = await request('GET', '/api/support/payments', undefined, ownerToken);
    expect(list.status).toBe(200);
    for (const [id] of legacy) {
      const row = list.body.payments.find((p: any) => p.id === id);
      expect(row, id).toBeTruthy();
      expect(row.screenshot_url).toBeNull();
    }
    // The aggregated owner inbox serializes the same rows.
    const inbox = await request('GET', '/api/support/inbox', undefined, ownerToken);
    expect(inbox.status).toBe(200);
    for (const [id] of legacy) {
      const row = inbox.body.payments.find((p: any) => p.id === id);
      expect(row, id).toBeTruthy();
      expect(row.screenshot_url).toBeNull();
    }
  });

  it('OwnerInbox renders the screenshot through safeImageUrl with no referrer', () => {
    const source = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/OwnerInbox.tsx'),
      'utf8',
    );
    expect(source).not.toContain('src={selectedPayment.screenshot_url}');
    expect(source).toContain('safeImageUrl(selectedPayment.screenshot_url)');
    expect(source).toContain('referrerPolicy="no-referrer"');
  });
});
