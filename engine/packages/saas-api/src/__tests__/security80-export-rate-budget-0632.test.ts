/**
 * Security80: bulk PII exports had no dedicated rate budget. The four
 * bulk-download routes — leads export (10k rows serialized in memory),
 * conversations export (1000 conversations x up to 500 messages, one
 * query per conversation, pretty-printed JSON), audit export (10k
 * rows) and the whole-list booking calendar .ics (50k-lead scan) —
 * are admin/owner (calendar: staff) only, but behind nothing except
 * the global 100/min per-IP limiter. One compromised admin token, or
 * one free account that seeded its own tenant, could re-run the
 * heaviest synchronous reads in the API 100x/min from one IP and
 * unboundedly by rotating IPs, stalling the single process for every
 * tenant. Alternating export routes must not multiply the allowance,
 * and junk (unauthenticated / viewer / invalid calendar status) must
 * consume nothing so it cannot lock the real owner out.
 *
 * Budget: 20 bulk exports per tenant per 15min, shared across all
 * four routes — far above a legit owner exporting leads +
 * conversations + audit + calendar with retries. The platform-wide
 * ceiling is pinned in security80b (fresh module state per file).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, AuditLogRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { createConversationRoutes } from '../routes/conversations';
import { createAuditRoutes } from '../routes/audit';

const JWT_SECRET = 'security80-test-secret';
const PER_TENANT_MAX = 20;

let server: any;
let base: string;
let ownerToken: string;
let viewerToken: string;
let otherOwnerToken: string;

async function request(path: string, token?: string) {
  const res = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* CSV / ICS */ }
  return { status: res.status, body, text, headers: res.headers };
}

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const auditRepo = new AuditLogRepository(db);

  const owner = userRepo.create({ email: 'owner@security80.test', password: 'password123', name: 'Owner' });
  const tenant = tenantRepo.create({ name: 'Security80 Co', ownerId: owner.id });
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  const viewer = userRepo.create({ email: 'viewer@security80.test', password: 'password123', name: 'Viewer' });
  viewerToken = generateToken(
    { sub: viewer.id, email: viewer.email, name: viewer.name, tenantId: tenant.id, role: 'viewer' },
    JWT_SECRET,
  );
  const other = userRepo.create({ email: 'other@security80.test', password: 'password123', name: 'Other' });
  const otherTenant = tenantRepo.create({ name: 'Security80 Other', ownerId: other.id });
  otherOwnerToken = generateToken(
    { sub: other.id, email: other.email, name: other.name, tenantId: otherTenant.id, role: 'owner' },
    JWT_SECRET,
  );

  leadRepo.create({
    tenantId: tenant.id, sessionId: 's80', email: 'visitor@example.com', name: 'Visitor',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
  } as any);
  const conv = conversationRepo.create(tenant.id, 's80');
  messageRepo.create({
    conversationId: conv.id, tenantId: tenant.id, role: 'user',
    content: 'hello export', sequenceNumber: 1,
  });

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo));
  app.use('/api/conversations', auth, tenantGuard, createConversationRoutes(conversationRepo, messageRepo));
  app.use('/api/audit', auth, tenantGuard, createAuditRoutes(auditRepo));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security80 — dedicated bulk-export rate budget', () => {
  it('junk consumes nothing: unauthenticated, viewer and invalid calendar status', async () => {
    for (let i = 0; i < 25; i++) {
      expect((await request('/api/leads/export')).status).toBe(401);
      expect((await request('/api/leads/export', viewerToken)).status).toBe(403);
      expect((await request('/api/conversations/export', viewerToken)).status).toBe(403);
      expect((await request('/api/leads/bookings/calendar.ics?status=bogus', ownerToken)).status).toBe(400);
    }
  });

  it('exactly 20 bulk exports per tenant across all four routes, then 429', async () => {
    const routes = [
      '/api/leads/export',
      '/api/leads/export?format=json',
      '/api/conversations/export',
      '/api/audit/export',
      '/api/leads/bookings/calendar.ics?status=all',
    ];
    for (let i = 0; i < PER_TENANT_MAX; i++) {
      const res = await request(routes[i % routes.length], ownerToken);
      expect(res.status, `export ${i + 1} via ${routes[i % routes.length]}`).toBe(200);
    }
    for (const route of routes) {
      const res = await request(route, ownerToken);
      expect(res.status, `over-budget ${route}`).toBe(429);
      expect(res.body.error).toMatch(/export/i);
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    }
  });

  it('another tenant still exports (per-tenant budget, global not hit)', async () => {
    expect((await request('/api/leads/export', otherOwnerToken)).status).toBe(200);
    expect((await request('/api/conversations/export', otherOwnerToken)).status).toBe(200);
  });

  it('non-export reads stay available past the export budget', async () => {
    expect((await request('/api/leads', ownerToken)).status).toBe(200);
    expect((await request('/api/conversations', ownerToken)).status).toBe(200);
  });
});
