/**
 * dash0853: GET /api/admin/usage/current `aiResponses` was a verbatim
 * copy of `messages` (usage.messagesUsed, the current-month metered
 * turn count). The meter increments on paths where no AI reply is
 * stored (persistence-degraded turns still increment usage; WhatsApp
 * increments before the reply exists), and it never counts stored AI
 * replies from turns the meter missed — so the field named
 * aiResponses invented equality with the meter instead of counting
 * the AI replies actually recorded. Human operator replies are also
 * stored as role='assistant' (sender='agent') and must not inflate it.
 *
 * Honest source: stored messages this month with role='assistant'
 * and sender not 'agent' (AI writers leave sender null/'bot').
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

describe('usage/current aiResponses honesty (dash0853)', () => {
  const SECRET = 'dash0853-test-secret';
  let db: any;
  let app: express.Express;
  let emptyToken: string;
  let busyToken: string;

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

    const owner = userRepo.create({ email: 'dash0853@test.example', password: 'password123', name: 'Owner' });
    const emptyId = tenantRepo.create({ name: 'Dash0853 Empty', ownerId: owner.id }).id;
    const busyId = tenantRepo.create({ name: 'Dash0853 Busy', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    emptyToken = mkToken(emptyId);
    busyToken = mkToken(busyId);

    // Meter says 10 turns this month (e.g. degraded-persistence and
    // pre-reply increments included), but only 3 AI replies were
    // actually stored this month.
    const period = new Date().toISOString().slice(0, 7);
    usageRepo.incrementMessages(busyId, period, 10);

    const conv = conversationRepo.create(busyId, 'visitor-a');
    let seq = 0;
    const msg = (role: string, sender?: 'agent' | 'bot') => messageRepo.create({
      conversationId: conv.id, tenantId: busyId, role: role as any,
      content: 'x', sequenceNumber: ++seq, sender,
    });
    msg('user');
    msg('assistant');            // AI, sender null (chat writer)
    msg('user');
    msg('assistant', 'bot');     // AI, explicit bot
    msg('assistant');            // AI
    msg('assistant', 'agent');   // human operator — not AI
    msg('assistant', 'agent');   // human operator — not AI
    const old = msg('assistant'); // AI but last month — outside window
    const lastMonth = new Date();
    lastMonth.setUTCDate(1);
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(lastMonth.toISOString(), old.id);

    // Cross-tenant AI reply must not leak into busy/empty counts.
    const otherConv = conversationRepo.create(emptyId, 'visitor-z');
    messageRepo.create({
      conversationId: otherConv.id, tenantId: emptyId, role: 'assistant',
      content: 'x', sequenceNumber: 1,
    });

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

  it('counts stored AI replies this month, not the metered turn count', async () => {
    const res = await get('/api/admin/usage/current', busyToken);
    expect(res.status).toBe(200);
    expect(res.body.messages).toBe(10);
    expect(res.body.aiResponses).toBe(3);
  });

  it('tenant isolation: other tenant counts only its own AI reply', async () => {
    const res = await get('/api/admin/usage/current', emptyToken);
    expect(res.status).toBe(200);
    expect(res.body.messages).toBe(0);
    expect(res.body.aiResponses).toBe(1);
  });
});
