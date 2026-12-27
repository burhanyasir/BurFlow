import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, ApiKeyRepository, AnalyticsRepository,
  SubscriptionRepository, LeadRepository, HandoffRequestRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';
import { createActivationRoutes } from '../routes/admin-activation';

// sup0432 Team2 dashboard: /admin/analytics and /admin/insights/*
// scanned only the newest 500 conversations. Analytics/insights
// overview carried a `sampled` flag the frontend never rendered, and
// /insights/trend discarded it entirely (bare array) — so past 500
// chats the owner saw capped counts as exact, and the trend's
// previous period (15-30 days ago) vanished completely once 500
// newer chats existed, inventing a huge "growth" change. Same class
// hunt0353 fixed for autopilot: paged bounded scan + truncated flag
// surfaced on every surface.
describe('analytics/insights scan past newest 500 (sup0432)', () => {
  const SECRET = 'sup0432-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;
  let smallToken: string;
  let bigToken: string;

  async function request(path: string, tok: string) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          { hostname: '127.0.0.1', port, path, method: 'GET',
            headers: { Authorization: `Bearer ${tok}` } },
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

    const mkTenant = (label: string) => {
      const owner = userRepo.create({ email: `${label}@test.example`, password: 'password123', name: label });
      const tenantId = tenantRepo.create({ name: label, ownerId: owner.id }).id;
      const tok = jwt.sign(
        { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
        SECRET, { expiresIn: '1h' },
      );
      return { tenantId, tok };
    };
    const iso = (ms: number) => new Date(ms).toISOString();
    const now = Date.now();

    // Main tenant: 3 chats in the trend previous period (20d ago)
    // + 505 current-period chats pushing them out of newest-500.
    const main = mkTenant('sup0432main');
    token = main.tok;
    for (let i = 1; i <= 3; i += 1) {
      const conv = conversationRepo.create(main.tenantId, `sess-prev-${i}`);
      messageRepo.create({ conversationId: conv.id, tenantId: main.tenantId, role: 'user', content: 'old question', sequenceNumber: 1 });
      db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?').run(iso(now - 20 * DAY), conv.id);
    }
    for (let i = 1; i <= 505; i += 1) {
      const conv = conversationRepo.create(main.tenantId, `sess-cur-${i}`);
      db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?').run(iso(now - i * 1000), conv.id);
    }

    const small = mkTenant('sup0432small');
    smallToken = small.tok;
    conversationRepo.create(small.tenantId, 'sess-small');

    // Past the 5,000 scan bound: truncated must say so.
    const big = mkTenant('sup0432big');
    bigToken = big.tok;
    for (let i = 1; i <= 5001; i += 1) {
      conversationRepo.create(big.tenantId, `sess-big-${i}`);
    }

    app = express();
    app.use(express.json());
    const auth = authMiddleware(SECRET);
    const tenantGuard = requireTenant(tenantRepo);
    app.use('/api/admin', auth, tenantGuard, createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, usageRepo,
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
      messageRepo, new LeadRepository(db), new HandoffRequestRepository(db),
    ));
    app.use('/api/admin', auth, tenantGuard, createActivationRoutes(
      new UnansweredQuestionRepository(db),
      new UnansweredQuestionClusterRepository(db),
      new KnowledgeSuggestionRepository(db),
      new CitationAnalyticsRepository(db),
      new ConversationInsightsRepository(db),
      tenantRepo, usageRepo, subRepo, conversationRepo, messageRepo,
    ));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('analytics counts all 508 conversations, not the newest 500', async () => {
    const res = await request('/api/admin/analytics', token);
    expect(res.status).toBe(200);
    expect(res.body.totalSessions).toBe(508);
    expect(res.body.scannedConversations).toBe(508);
    expect(res.body.totalConversations).toBe(508);
    expect(res.body.sampled).toBe(false);
    expect(res.body.truncated).toBe(false);
  });

  it('insights overview volume counts all 508 in the last 30 days', async () => {
    const res = await request('/api/admin/insights/overview', token);
    expect(res.status).toBe(200);
    const volume = res.body.insights.find((i: any) => i.id === 'volume');
    expect(volume.text).toContain('508 conversations in the last 30 days');
    expect(res.body.scannedConversations).toBe(508);
    expect(res.body.sampled).toBe(false);
    expect(res.body.truncated).toBe(false);
  });

  it('insights trend keeps the previous period past newest 500', async () => {
    const res = await request('/api/admin/insights/trend', token);
    expect(res.status).toBe(200);
    const trends = Array.isArray(res.body) ? res.body : res.body.trends;
    const convs = trends.find((t: any) => t.metric === 'Conversations');
    expect(convs.currentPeriod).toBe(505);
    expect(convs.previousPeriod).toBe(3);
    expect(res.body.sampled).toBe(false);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scannedConversations).toBe(508);
    expect(res.body.totalConversations).toBe(508);
  });

  it('small tenant stays exact with truncated=false everywhere', async () => {
    const analytics = await request('/api/admin/analytics', smallToken);
    expect(analytics.body.totalSessions).toBe(1);
    expect(analytics.body.truncated).toBe(false);
    const trend = await request('/api/admin/insights/trend', smallToken);
    expect(trend.body.truncated).toBe(false);
    expect(trend.body.totalConversations).toBe(1);
  });

  it('past-bound tenant is flagged truncated, never exact', async () => {
    const analytics = await request('/api/admin/analytics', bigToken);
    expect(analytics.body.scannedConversations).toBe(5000);
    expect(analytics.body.totalConversations).toBe(5001);
    expect(analytics.body.sampled).toBe(true);
    expect(analytics.body.truncated).toBe(true);
    const overview = await request('/api/admin/insights/overview', bigToken);
    expect(overview.body.truncated).toBe(true);
    const trend = await request('/api/admin/insights/trend', bigToken);
    expect(trend.body.truncated).toBe(true);
    expect(trend.body.scannedConversations).toBe(5000);
    expect(trend.body.totalConversations).toBe(5001);
  });
});
