/**
 * dash0953: GET /api/admin/usage/current shipped `humanEscalations`
 * from ConversationRepository.countTakeovers — conversations
 * CURRENTLY in session_state='human_takeover'. That is a live
 * queue depth, not an escalation count: setSessionState clears
 * takeover_at/assigned_agent_id on release, so a resolved
 * escalation vanishes and the number goes DOWN as the owner
 * handles chats. No escalation history is recorded anywhere, so
 * the honest owner metric is the current-held count under its
 * real name; claiming `humanEscalations` invents a total the
 * system cannot prove (residual named in hunt-0853-dash).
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

describe('usage/current human takeover honesty (dash0953)', () => {
  const SECRET = 'dash0953-test-secret';
  let db: any;
  let app: express.Express;
  let busyToken: string;
  let otherToken: string;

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

    const owner = userRepo.create({ email: 'dash0953@test.example', password: 'password123', name: 'Owner' });
    const busyId = tenantRepo.create({ name: 'Dash0953 Busy', ownerId: owner.id }).id;
    const otherId = tenantRepo.create({ name: 'Dash0953 Other', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    busyToken = mkToken(busyId);
    otherToken = mkToken(otherId);

    // Two chats currently held by a human.
    for (const s of ['held-a', 'held-b']) {
      const conv = conversationRepo.create(busyId, s);
      conversationRepo.setSessionState(conv.id, 'human_takeover', 'agent-1', busyId);
    }
    // One chat that escalated and was handed back — a real past
    // escalation the old field silently dropped from its "total".
    const resolved = conversationRepo.create(busyId, 'resolved-c');
    conversationRepo.setSessionState(resolved.id, 'human_takeover', 'agent-1', busyId);
    conversationRepo.setSessionState(resolved.id, 'ai_managed', undefined, busyId);
    // Never escalated.
    conversationRepo.create(busyId, 'plain-d');

    // Cross-tenant held chat must not leak into busy's count.
    const otherConv = conversationRepo.create(otherId, 'held-z');
    conversationRepo.setSessionState(otherConv.id, 'human_takeover', 'agent-2', otherId);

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

  it('names the live held count honestly and claims no escalation total', async () => {
    const res = await get('/api/admin/usage/current', busyToken);
    expect(res.status).toBe(200);
    expect(res.body.currentHumanTakeovers).toBe(2);
    expect(res.body.humanEscalations).toBeUndefined();
  });

  it('tenant isolation: other tenant counts only its own held chat', async () => {
    const res = await get('/api/admin/usage/current', otherToken);
    expect(res.status).toBe(200);
    expect(res.body.currentHumanTakeovers).toBe(1);
    expect(res.body.humanEscalations).toBeUndefined();
  });
});
