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
import { createActionInboxRoutes } from '../routes/action-inbox';

// dash1232: server-generated owner wording must match the per-kind
// labels the dashboard already uses (frontend intentLabel /
// bookingRequestsLabel). The bell detail said "High buying intent"
// to clinic/SaaS owners, and the ROI report text (dashboard dry-run
// + scheduled email) said "Booking requests" to a SaaS owner who
// asked for demos. Store/unknown keep the buying/booking wording
// (unknown = recorded-data rescue, never a guessed label).
describe('per-type owner wording: bell intent + ROI report label (dash1232)', () => {
  const SECRET = 'dash1232-test-secret';
  let db: any;
  let app: express.Express;
  const tokens: Record<string, string> = {};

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
    const leadRepo = new LeadRepository(db);
    const deps: any = {
      tenantRepo,
      conversationRepo: new ConversationRepository(db),
      messageRepo: new MessageRepository(db),
      leadRepo,
      widgetConfigRepo: new WidgetConfigRepository(db),
      db,
      sendEmail: async () => true,
      whatsappConfiguredFor: () => false,
    };

    const mk = (key: string, businessType?: string) => {
      const owner = userRepo.create({ email: `wording-${key}@test.example`, password: 'password123', name: key });
      const tenantId = tenantRepo.create({ name: `Wording ${key}`, ownerId: owner.id }).id;
      if (businessType) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
      }
      // Hot lead (bell follow-up detail) + a requested booking/demo
      // (ROI count) on every tenant; only the wording may differ.
      leadRepo.create({
        tenantId, sessionId: `sess-hot-${key}`, email: `hot-${key}@example.com`,
        name: 'Hot Lead', qualificationStatus: 'unqualified', leadScore: 80,
        buyingIntent: 'high', source: 'chat', metadata: {},
      } as any);
      leadRepo.create({
        tenantId, sessionId: `sess-book-${key}`, email: `book-${key}@example.com`,
        name: 'Book Lead', qualificationStatus: 'sales_qualified', leadScore: 90,
        buyingIntent: 'high', source: 'chat',
        metadata: { bookingRequests: [{ id: `bk-${key}`, status: 'requested', kind: 'demo' }] },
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
    app.use('/api/admin/action-inbox', auth, guard, createActionInboxRoutes(db));
    app.use('/api/autopilot', auth, guard, createCopilotAutopilotRoutes(deps));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('bell follow-up detail names the intent per kind', async () => {
    const expected: Record<string, string> = {
      store: 'High buying intent',
      clinic: 'High booking intent',
      saas: 'High demo intent',
      unknown: 'High buying intent',
    };
    for (const key of Object.keys(expected)) {
      const res = await get('/api/admin/action-inbox', tokens[key]);
      expect(res.status).toBe(200);
      const followup = res.body.items.find((i: any) => i.kind === 'followup');
      expect(followup, `${key} followup item`).toBeTruthy();
      expect(followup.detail, key).toBe(expected[key]);
    }
  });

  it('ROI report text names demo requests for SaaS, booking for clinic/unknown, none for store', async () => {
    const saas = await get('/api/autopilot/reports/roi', tokens.saas);
    expect(saas.status).toBe(200);
    expect(saas.body.report.bookingRequests).toBe(1);
    expect(saas.body.text).toContain('Demo requests: 1');
    expect(saas.body.text).not.toMatch(/Booking requests/);

    for (const key of ['clinic', 'unknown']) {
      const res = await get('/api/autopilot/reports/roi', tokens[key]);
      expect(res.status).toBe(200);
      expect(res.body.text, key).toContain('Booking requests: 1');
    }

    const store = await get('/api/autopilot/reports/roi', tokens.store);
    expect(store.body.report.bookingRequests).toBeNull();
    expect(store.body.text).not.toMatch(/Booking requests|Demo requests/);
  });
});
