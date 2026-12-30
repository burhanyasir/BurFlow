/**
 * dash1053: GET /api/admin/usage/current is a current-month
 * payload (periodStart/periodEnd, messages, aiResponses,
 * currentMonthConversations) but two fields in it are all-time
 * and unnamed (residual named in hunt-0753/0853-dash):
 * `conversations` = every conversation the tenant has ever had
 * (listByTenant total), and `activeUsers` = every distinct
 * visitor session ever recorded (countActiveUsers has no time
 * filter — a visitor from last year is not "active", and a
 * session_id is not a user). Beside the month window both read
 * as this-month figures, so an owner comparing them against
 * currentMonthConversations sees numbers that can never
 * reconcile. No frontend consumer renders either field
 * (InsightsDashboard reads the currentMonth* contract), so ship
 * both under honest all-time names, twin of dash0953's
 * humanEscalations -> currentHumanTakeovers rename.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, SubscriptionRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createActivationRoutes } from '../routes/admin-activation';

describe('usage/current all-time window honesty (dash1053)', () => {
  const SECRET = 'dash1053-test-secret';
  let db: any;
  let app: express.Express;
  let busyToken: string;
  let emptyToken: string;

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
    const usageRepo = new UsageRepository(db);
    const subRepo = new SubscriptionRepository(db);

    const owner = userRepo.create({ email: 'dash1053@test.example', password: 'password123', name: 'Owner' });
    const busyId = tenantRepo.create({ name: 'Dash1053 Busy', ownerId: owner.id }).id;
    const emptyId = tenantRepo.create({ name: 'Dash1053 Empty', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    busyToken = mkToken(busyId);
    emptyToken = mkToken(emptyId);

    // Three chats from a previous year across two visitor
    // sessions, plus one chat this month from a third session.
    const old = [
      conversationRepo.create(busyId, 'old-a'),
      conversationRepo.create(busyId, 'old-a'),
      conversationRepo.create(busyId, 'old-b'),
    ];
    const backdate = db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?');
    for (const conv of old) backdate.run('2024-03-15T10:00:00.000Z', conv.id);
    conversationRepo.create(busyId, 'new-c');

    app = express();
    app.use(express.json());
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

  it('names all-time counts as all-time beside the month window', async () => {
    const res = await get('/api/admin/usage/current', busyToken);
    expect(res.status).toBe(200);
    // The month window proves the gap: only 1 of the 4 chats is
    // this month, so bare `conversations: 4` / `activeUsers: 3`
    // beside periodStart read as month figures that never add up.
    expect(res.body.currentMonthConversations).toBe(1);
    expect(res.body.allTimeConversations).toBe(4);
    expect(res.body.allTimeVisitorSessions).toBe(3);
    expect(res.body.conversations).toBeUndefined();
    expect(res.body.activeUsers).toBeUndefined();
  });

  it('empty tenant reports honest zeros under the new names', async () => {
    const res = await get('/api/admin/usage/current', emptyToken);
    expect(res.status).toBe(200);
    expect(res.body.allTimeConversations).toBe(0);
    expect(res.body.allTimeVisitorSessions).toBe(0);
    expect(res.body.conversations).toBeUndefined();
    expect(res.body.activeUsers).toBeUndefined();
  });
});
