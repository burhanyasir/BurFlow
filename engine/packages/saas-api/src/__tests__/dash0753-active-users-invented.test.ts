/**
 * dash0753: GET /api/admin/usage/current `activeUsers` was an
 * invented constant. It computed
 *   Math.max(1, conversationRepo.countActiveUsers(tenantId) + 1)
 * and countActiveUsers counted DISTINCT conversations.user_id — a
 * column no writer in the codebase ever sets (ConversationRepository
 * .create/createAsync insert only session_id). So the count was
 * always 0 and every tenant, from brand-new to thousands of
 * visitors, was told activeUsers = 1.
 *
 * The honest visitor identity the system actually records is
 * session_id (NOT NULL on every conversation). activeUsers must be
 * the exact distinct-session count: 0 for a tenant with no
 * conversations, N for N distinct visitor sessions, no +1 and no
 * floor.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, ApiKeyRepository, AnalyticsRepository,
  SubscriptionRepository, HandoffRequestRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';
import { createActivationRoutes } from '../routes/admin-activation';

describe('usage/current activeUsers honesty (dash0753)', () => {
  const SECRET = 'dash0753-test-secret';
  let db: any;
  let app: express.Express;
  let emptyToken: string;
  let busyToken: string;
  let busyTenantId: string;

  async function get(path: string, token: string) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          { hostname: '127.0.0.1', port, path, method: 'GET', headers: { Authorization: `Bearer ${token}` } },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
          },
        );
        r.end();
      });
    });
  }

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const conversationRepo = new ConversationRepository(db);
    const messageRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const usageRepo = new UsageRepository(db);
    const subRepo = new SubscriptionRepository(db);

    const owner = userRepo.create({ email: 'dash0753@test.example', password: 'password123', name: 'Owner' });
    const emptyId = tenantRepo.create({ name: 'Dash0753 Empty', ownerId: owner.id }).id;
    busyTenantId = tenantRepo.create({ name: 'Dash0753 Busy', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    emptyToken = mkToken(emptyId);
    busyToken = mkToken(busyTenantId);

    // Busy tenant: 4 conversations across 3 distinct visitor
    // sessions (one visitor chatted twice). No user_id is ever
    // written by the real create path — exactly like production.
    conversationRepo.create(busyTenantId, 'visitor-a');
    conversationRepo.create(busyTenantId, 'visitor-a');
    conversationRepo.create(busyTenantId, 'visitor-b');
    conversationRepo.create(busyTenantId, 'visitor-c');

    app = express();
    app.use(express.json());
    app.use('/api/admin', authMiddleware(SECRET), requireTenant(tenantRepo), createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, usageRepo,
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
      messageRepo, leadRepo, new HandoffRequestRepository(db),
      undefined, { primaryDb: db },
    ));
    app.use('/api/admin', authMiddleware(SECRET), requireTenant(tenantRepo), createActivationRoutes(
      new UnansweredQuestionRepository(db),
      new UnansweredQuestionClusterRepository(db),
      new KnowledgeSuggestionRepository(db),
      new CitationAnalyticsRepository(db),
      new ConversationInsightsRepository(db),
      tenantRepo, usageRepo, subRepo, conversationRepo, messageRepo, db,
    ));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('tenant with no conversations reports 0 active users, not an invented 1', async () => {
    const res = await get('/api/admin/usage/current', emptyToken);
    expect(res.status).toBe(200);
    expect(res.body.allTimeConversations).toBe(0);
    expect(res.body.allTimeVisitorSessions).toBe(0);
  });

  it('counts distinct visitor sessions exactly, with no +1', async () => {
    const res = await get('/api/admin/usage/current', busyToken);
    expect(res.status).toBe(200);
    expect(res.body.allTimeConversations).toBe(4);
    expect(res.body.allTimeVisitorSessions).toBe(3);
  });

  it('does not leak another tenant\'s sessions into the count', async () => {
    // Empty tenant still 0 after the busy tenant's rows exist.
    const res = await get('/api/admin/usage/current', emptyToken);
    expect(res.body.allTimeVisitorSessions).toBe(0);
    expect(busyTenantId).toBeTruthy();
  });
});
