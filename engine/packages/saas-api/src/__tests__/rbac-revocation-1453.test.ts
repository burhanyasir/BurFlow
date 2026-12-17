import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  SubscriptionRepository, MessageRepository, TeamMemberRepository,
  WidgetConfigRepository, InvitationRepository, ActivityRepository, hashPassword,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createSupportRoutes } from '../routes/support';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';
import { createOwnerAuthRoutes } from '../routes/owner-auth';
import { createTeamRoutes } from '../routes/team';

/**
 * Batch R (RBAC): routes that verify JWTs by hand (support,
 * subscription-requests, owner-auth) bypassed token-version
 * revocation, so a token killed by password change/logout kept
 * owner-panel payment approval, inbox, plan-request and ticket
 * access until expiry. Team activity (the audit trail) also had no
 * role gate at all.
 */
const TEST_DB = join(__dirname, '__test_rbac_1453__.db');
const JWT_SECRET = 'rbac-1453-test-secret';
const OWNER_EMAIL = 'platform-owner-rbac@test.com';

let db: any;
let app: express.Express;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let ownerUser: any;
let ownerToken: string;
let customer: any;
let customerTenant: any;
let customerToken: string;
let viewerToken: string;

function request(method: string, path: string, body?: any, token?: string) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.OWNER_PASSWORD = hashPassword('owner-password-123');
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const subRepo = new SubscriptionRepository(db);
  const teamRepo = new TeamMemberRepository(db);

  ownerUser = userRepo.create({ email: OWNER_EMAIL, password: 'password123', name: 'Owner' });
  ownerToken = jwt.sign(
    { sub: ownerUser.id, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  customer = userRepo.create({ email: 'shop-rbac@test.com', password: 'password123', name: 'Shop' });
  customerTenant = tenantRepo.create({ name: 'Shop', ownerId: customer.id });
  customerToken = jwt.sign(
    { sub: customer.id, email: customer.email, name: customer.name, role: 'owner', tenantId: customerTenant.id, tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
  const viewer = userRepo.create({ email: 'viewer-rbac@test.com', password: 'password123', name: 'Viewer' });
  teamRepo.add(customerTenant.id, viewer.id, viewer.email, viewer.name, 'viewer', customer.id);
  viewerToken = jwt.sign(
    { sub: viewer.id, email: viewer.email, name: viewer.name, role: 'viewer', tenantId: customerTenant.id, tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  app = express();
  app.use(express.json());
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db), subRepo,
    new WidgetConfigRepository(db), teamRepo, db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));
  app.use('/api/subscription-requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db));
  app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo, tenantRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET, userRepo);
  app.use('/api/team', auth, requireTenant(tenantRepo), createTeamRoutes(
    teamRepo, new InvitationRepository(db), new ActivityRepository(db), tenantRepo, userRepo, subRepo,
  ));
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  delete process.env.OWNER_EMAIL;
  delete process.env.OWNER_PASSWORD;
});

describe('manual JWT gates honour revocation', () => {
  it('live owner token still reaches support inbox and owner /me', async () => {
    expect((await request('GET', '/api/support/inbox', undefined, ownerToken)).status).toBe(200);
    expect((await request('GET', '/api/owner/auth/me', undefined, ownerToken)).status).toBe(200);
    expect((await request('GET', '/api/subscription-requests/list', undefined, ownerToken)).status).toBe(200);
  });

  it('revoked owner token loses support, subscription and /me access', async () => {
    userRepo.incrementTokenVersion(ownerUser.id);
    const inbox = await request('GET', '/api/support/inbox', undefined, ownerToken);
    expect(inbox.status).toBe(401);
    expect(inbox.body.code).toBe('SESSION_REVOKED');
    expect((await request('GET', '/api/support/payments', undefined, ownerToken)).status).toBe(401);
    expect((await request('GET', '/api/subscription-requests/list', undefined, ownerToken)).status).toBe(401);
    expect((await request('GET', '/api/owner/auth/me', undefined, ownerToken)).status).toBe(401);
    // Ticket list must not fall back to all-tickets for a revoked panel token.
    expect((await request('GET', '/api/support/tickets', undefined, ownerToken)).status).toBe(401);
  });

  it('revoked customer token cannot submit plan requests or tickets', async () => {
    expect((await request('POST', '/api/subscription-requests/request', { plan: 'pro' }, customerToken)).status).toBe(200);
    userRepo.incrementTokenVersion(customer.id);
    const req2 = await request('POST', '/api/subscription-requests/request', { plan: 'starter' }, customerToken);
    expect(req2.status).toBe(401);
    expect(req2.body.code).toBe('SESSION_REVOKED');
    expect((await request('GET', '/api/subscription-requests/pending', undefined, customerToken)).status).toBe(401);
    expect((await request('POST', '/api/support/tickets', { subject: 'x', message: 'y' }, customerToken)).status).toBe(401);
  });

  it('panel token for a non-owner email does not list all tickets', async () => {
    const other = userRepo.create({ email: 'other-rbac@test.com', password: 'password123', name: 'Other' });
    const forgedPanel = jwt.sign(
      { sub: other.id, email: other.email, name: 'Other', role: 'owner', panel: 'owner', tv: 0 },
      JWT_SECRET, { algorithm: 'HS256' },
    );
    const res = await request('GET', '/api/support/tickets', undefined, forgedPanel);
    expect(res.status).toBe(200);
    // Scoped to own email (none), not the platform-wide list.
    expect(res.body.tickets).toEqual([]);
  });
});

describe('team activity audit trail', () => {
  it('viewer cannot read activity, owner can', async () => {
    expect((await request('GET', '/api/team/activity', undefined, viewerToken)).status).toBe(403);
    const freshOwnerToken = jwt.sign(
      { sub: customer.id, email: customer.email, name: customer.name, role: 'owner', tenantId: customerTenant.id, tv: 1 },
      JWT_SECRET, { algorithm: 'HS256' },
    );
    expect((await request('GET', '/api/team/activity', undefined, freshOwnerToken)).status).toBe(200);
  });
});
