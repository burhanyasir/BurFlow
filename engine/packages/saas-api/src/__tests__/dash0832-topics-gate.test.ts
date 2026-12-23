import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, AnalyticsService,
} from '@conversation-engine/saas-core';
import { createAnalyticsRoutes } from '../routes/analytics';

// dash0832: exports/reports/search/global audit. The analytics topics
// report is an aggregate summary surface (same class as the copilot
// ROI booking count gated in bb77eb8): a known store must not get a
// "booking" topic count derived from generic visitor keywords
// ("call", "sign up", "demo", "talk to sales"), while clinic/SaaS
// (demo intent) and unknown (recorded-data rescue) keep it. Gated
// messages fall back to "general" so totals/percentages stay honest.
describe('per-type booking signal server gate: analytics topics report (dash0832)', () => {
  let db: any;
  let server: any;
  let port: number;
  const tenantIds: Record<string, string> = {};

  const getTopics = async (tenantId: string) => {
    const http = require('http');
    return new Promise<any>((resolve, reject) => {
      const r = http.request(
        { hostname: '127.0.0.1', port, path: '/api/analytics/topics', method: 'GET', headers: { 'x-tenant': tenantId } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
        },
      );
      r.on('error', reject);
      r.end();
    });
  };

  beforeAll(async () => {
    db = createDatabase(':memory:');
    const users = new UserRepository(db);
    const tenants = new TenantRepository(db);
    const conversations = new ConversationRepository(db);
    const messages = new MessageRepository(db);

    const mk = (key: string, businessType?: string) => {
      const owner = users.create({ email: `topics-${key}@test.example`, password: 'password123', name: key });
      const tenantId = tenants.create({ name: `Topics ${key}`, ownerId: owner.id }).id;
      tenantIds[key] = tenantId;
      if (businessType) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
      }
      const conv = conversations.create(tenantId, `sess-${key}`);
      // Same visitor words on every tenant: a generic "call" ask, a
      // pricing ask and a greeting. No booking was ever recorded.
      messages.create({ conversationId: conv.id, tenantId, role: 'user', content: 'Please call me about my order', sequenceNumber: 1 });
      messages.create({ conversationId: conv.id, tenantId, role: 'user', content: 'How much does it cost?', sequenceNumber: 2 });
      messages.create({ conversationId: conv.id, tenantId, role: 'user', content: 'hello there', sequenceNumber: 3 });
    };
    mk('store', 'ecommerce');
    mk('clinic', 'clinic');
    mk('saas', 'saas');
    mk('unknown');

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = req.headers['x-tenant']; next(); });
    app.use('/api/analytics', createAnalyticsRoutes(new AnalyticsService(db), db));
    server = app.listen(0);
    port = (server.address() as any).port;
  });

  afterAll(() => {
    server?.close();
    try { db.close(); } catch { /* already closed */ }
  });

  it('known store gets no booking topic; the message counts as general, total preserved', async () => {
    const res = await getTopics(tenantIds.store);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    const byTopic = Object.fromEntries(res.body.topics.map((t: any) => [t.topic, t.count]));
    expect(byTopic.booking).toBeUndefined();
    expect(byTopic.general).toBe(2);
    expect(byTopic.pricing).toBe(1);
  });

  it('clinic, SaaS and unknown keep the booking topic (demo/appointment intent, rescue)', async () => {
    for (const key of ['clinic', 'saas', 'unknown']) {
      const res = await getTopics(tenantIds[key]);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(3);
      const byTopic = Object.fromEntries(res.body.topics.map((t: any) => [t.topic, t.count]));
      expect(byTopic.booking).toBe(1);
      expect(byTopic.pricing).toBe(1);
      expect(byTopic.general).toBe(1);
    }
  });
});
