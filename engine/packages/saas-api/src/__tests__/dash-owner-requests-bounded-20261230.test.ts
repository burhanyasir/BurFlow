import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, SubscriptionRepository,
} from '@conversation-engine/saas-core';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';

// Owner audit 2026-12-30: GET /owner/requests/list and /all shipped
// the whole subscription_requests table in one synchronous read, and
// the waiting queue came newest-first (newer requests jumped older
// ones). Both are now bounded at 200 with the exact total, waiting
// oldest-first like the support inbox.

const TEST_DB = join(__dirname, '__test_dash_owner_requests__.db');
const JWT_SECRET = 'dash-owner-requests-test-secret';
const OWNER_EMAIL = 'platform-owner@test.com';

let db: any;
let app: express.Express;
let ownerToken: string;

function request(path: string, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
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
  const owner = userRepo.create({ email: OWNER_EMAIL, password: 'x', name: 'Owner' } as any);
  ownerToken = jwt.sign(
    { sub: owner.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' },
  );
  app = express();
  app.use(express.json());
  app.use('/api/owner/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));

  const insert = db.prepare(
    `INSERT INTO subscription_requests
       (id, tenant_id, user_email, requested_plan, billing_period, status, created_at, updated_at)
     VALUES (?, 'tenant-1', ?, 'pro', 'monthly', ?, ?, ?)`,
  );
  for (let i = 0; i < 205; i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    insert.run(`req-${String(i).padStart(3, '0')}`, `user${i}@test.com`, 'pending', at, at);
  }
  insert.run('req-done', 'done@test.com', 'approved', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
});

afterAll(() => {
  try { db?.close?.(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('owner plan-request lists are bounded with exact totals', () => {
  it('pending list caps at 200, oldest waiting first, total exact', async () => {
    const res = await request('/api/owner/requests/list?status=pending', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(205);
    expect(res.body.requests).toHaveLength(200);
    expect(res.body.requests[0].id).toBe('req-000');
    expect(res.body.requests[199].id).toBe('req-199');
  });

  it('all list caps at 200, newest first, total exact', async () => {
    const res = await request('/api/owner/requests/all', ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(206);
    expect(res.body.requests).toHaveLength(200);
    expect(res.body.requests[0].id).toBe('req-done');
  });

  it('non-owner token is refused', async () => {
    const res = await request('/api/owner/requests/list?status=pending');
    expect(res.status).toBe(401);
  });
});
