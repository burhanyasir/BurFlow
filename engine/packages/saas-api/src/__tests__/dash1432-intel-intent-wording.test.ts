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
import { createLeadRoutes } from '../routes/leads';

// dash1432: conversation-intel / lead-scoring owner wording must match
// the per-kind intentLabel the dashboard already uses (booking intent
// for clinic, demo intent for SaaS, buying intent for store/unknown).
// Before this fix every owner saw "buying intent" in the lead inbox
// reason, the lead-score reasons, the session detail, and the
// insights overview/trends — clinic and SaaS owners included.
describe('per-type intent wording: intel + lead scoring (dash1432)', () => {
  const SECRET = 'dash1432-test-secret';
  let db: any;
  let app: express.Express;
  const tokens: Record<string, string> = {};
  const convIds: Record<string, string> = {};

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

    const mk = (key: string, businessType?: string) => {
      const owner = userRepo.create({ email: `intel-${key}@test.example`, password: 'password123', name: key });
      const tenantId = tenantRepo.create({ name: `Intel ${key}`, ownerId: owner.id }).id;
      if (businessType) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
      }
      const conv = conversationRepo.create(tenantId, `sess-${key}`);
      convIds[key] = conv.id;
      messageRepo.create({
        conversationId: conv.id, tenantId, role: 'user',
        content: 'I want to book an appointment please', sequenceNumber: 1,
      } as any);
      leadRepo.create({
        tenantId, sessionId: `sess-${key}`, conversationId: conv.id,
        email: `lead-${key}@example.com`, name: 'Lead',
        qualificationStatus: 'unqualified', leadScore: 80,
        buyingIntent: 'high', source: 'chat', metadata: {},
      } as any);
      tokens[key] = jwt.sign(
        { sub: owner.id, email: owner.email, name: key, tenantId, role: 'owner' },
        SECRET, { expiresIn: '1h' },
      );
    };
    mk('store', 'ecommerce');
    mk('clinic', 'clinic');
    mk('saas', 'saas');
    mk('unknown');

    app = express();
    app.use(express.json());
    const auth = authMiddleware(SECRET);
    const guard = requireTenant(tenantRepo);
    app.use('/api/admin', auth, guard, createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, usageRepo,
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
      messageRepo, leadRepo, new HandoffRequestRepository(db),
      undefined, { primaryDb: db },
    ));
    app.use('/api/admin', auth, guard, createActivationRoutes(
      new UnansweredQuestionRepository(db),
      new UnansweredQuestionClusterRepository(db),
      new KnowledgeSuggestionRepository(db),
      new CitationAnalyticsRepository(db),
      new ConversationInsightsRepository(db),
      tenantRepo, usageRepo, subRepo, conversationRepo, messageRepo,
      db,
    ));
    app.use('/api/leads', auth, guard, createLeadRoutes(
      leadRepo, undefined, undefined, conversationRepo, tenantRepo, db,
    ));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  const intentWord: Record<string, string> = {
    store: 'buying', clinic: 'booking', saas: 'demo', unknown: 'buying',
  };

  it('lead inbox reason + scoring reasons name the intent per kind', async () => {
    for (const key of Object.keys(intentWord)) {
      const res = await get('/api/admin/leads', tokens[key]);
      expect(res.status, key).toBe(200);
      const lead = res.body.leads[0];
      expect(lead, `${key} lead`).toBeTruthy();
      expect(lead.buyingIntentReason, key)
        .toBe(`Lead high ${intentWord[key]} intent (score 80)`);
      expect(lead.scoring.reasons, key)
        .toContain(`High ${intentWord[key]} intent`);

      const list = await get('/api/leads', tokens[key]);
      expect(list.status, key).toBe(200);
      expect(list.body.leads[0].scoring.reasons, key)
        .toContain(`High ${intentWord[key]} intent`);
    }
  });

  it('session detail persona reason names the intent per kind', async () => {
    for (const key of Object.keys(intentWord)) {
      const res = await get(`/api/admin/sessions/${convIds[key]}`, tokens[key]);
      expect(res.status, key).toBe(200);
      expect(res.body.conversationIntelligence.personaReason, key)
        .toBe(`Captured lead (score 80, high ${intentWord[key]} intent)`);
      expect(res.body.buyingIntentReason, key)
        .toBe(`Lead high ${intentWord[key]} intent (score 80)`);
    }
  });

  it('insights overview + trend name the intent per kind', async () => {
    const cap: Record<string, string> = {
      store: 'Buying', clinic: 'Booking', saas: 'Demo', unknown: 'Buying',
    };
    for (const key of Object.keys(cap)) {
      const res = await get('/api/admin/insights/overview', tokens[key]);
      expect(res.status, key).toBe(200);
      const item = res.body.insights.find((i: any) => i.id === 'buying-intent');
      expect(item, `${key} insight`).toBeTruthy();
      expect(item.text, key).toContain(`${cap[key]} intent detected in 100%`);

      const trend = await get('/api/admin/insights/trend', tokens[key]);
      expect(trend.status, key).toBe(200);
      const metrics = (Array.isArray(trend.body) ? trend.body : trend.body.trends).map((t: any) => t.metric);
      expect(metrics, key).toContain(`${cap[key]} intent rate`);
    }
  });
});
