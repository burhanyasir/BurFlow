import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';

// dash1032: copilot draft suggestions are an owner-facing dashboard
// surface. Topic detection derived a "booking" topic (and "happy to
// get that booked in" drafts) from generic words ("call", "meeting",
// "trial") for every tenant — a known store must not get booking
// drafts, and a known booking/SaaS tenant must not get store
// stock/shipping availability drafts. Unknown kind keeps both
// (recorded-data rescue). Gated topics fall through to the next
// matching topic or "general".
describe('per-type signal server gate: copilot draft topics (dash1032)', () => {
  const SECRET = 'dash1032-test-secret';
  let db: any;
  let app: express.Express;
  const tenants: Record<string, { id: string; token: string; callConv: string; stockConv: string }> = {};

  async function copilot(key: string, convId: string) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, method: 'POST',
            path: `/api/autopilot/copilot/${convId}`,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tenants[key].token}` },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
          },
        );
        r.write(JSON.stringify({}));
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
    const deps: any = {
      tenantRepo, conversationRepo, messageRepo,
      leadRepo: new LeadRepository(db),
      widgetConfigRepo: new WidgetConfigRepository(db),
      db,
      sendEmail: async () => true,
      whatsappConfiguredFor: () => false,
    };

    const mk = (key: string, businessType?: string) => {
      const owner = userRepo.create({ email: `copilot-${key}@test.example`, password: 'password123', name: key });
      const tenantId = tenantRepo.create({ name: `Copilot ${key}`, ownerId: owner.id }).id;
      if (businessType) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
      }
      // Same visitor words on every tenant; no booking/order recorded.
      const callConv = conversationRepo.create(tenantId, `sess-call-${key}`);
      messageRepo.create({ conversationId: callConv.id, tenantId, role: 'user', content: 'Please call me about my order', sequenceNumber: 1 });
      const stockConv = conversationRepo.create(tenantId, `sess-stock-${key}`);
      messageRepo.create({ conversationId: stockConv.id, tenantId, role: 'user', content: 'Is it in stock and how long is shipping?', sequenceNumber: 1 });
      tenants[key] = {
        id: tenantId,
        token: jwt.sign({ sub: owner.id, email: owner.email, name: key, tenantId, role: 'owner' }, SECRET, { expiresIn: '1h' }),
        callConv: callConv.id,
        stockConv: stockConv.id,
      };
    };
    mk('store', 'ecommerce');
    mk('clinic', 'clinic');
    mk('saas', 'saas');
    mk('unknown');

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('known store gets no booking topic or booked-in draft from a generic "call" ask', async () => {
    const res = await copilot('store', tenants.store.callConv);
    expect(res.status).toBe(200);
    expect(res.body.topic).not.toBe('booking');
    for (const draft of res.body.drafts) {
      expect(draft.text).not.toMatch(/booked in|book that in/i);
    }
  });

  it('clinic, SaaS and unknown keep the booking topic and draft', async () => {
    for (const key of ['clinic', 'saas', 'unknown']) {
      const res = await copilot(key, tenants[key].callConv);
      expect(res.status).toBe(200);
      expect(res.body.topic).toBe('booking');
    }
  });

  it('known clinic/SaaS get no store stock/shipping availability draft', async () => {
    for (const key of ['clinic', 'saas']) {
      const res = await copilot(key, tenants[key].stockConv);
      expect(res.status).toBe(200);
      expect(res.body.topic).not.toBe('availability');
      for (const draft of res.body.drafts) {
        expect(draft.text).not.toMatch(/stock|shipping/i);
      }
    }
  });

  it('store and unknown keep the availability topic', async () => {
    for (const key of ['store', 'unknown']) {
      const res = await copilot(key, tenants[key].stockConv);
      expect(res.status).toBe(200);
      expect(res.body.topic).toBe('availability');
    }
  });
});
