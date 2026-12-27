import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, ApiKeyRepository, AnalyticsRepository,
  SubscriptionRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';
import { createLeadRoutes } from '../routes/leads';

// dash0153: the Lead Inbox stage / overdue filters (GET /api/admin/leads
// ?stage= / ?overdue=true, twin GET /api/leads) filter CRM fields that
// live in lead metadata, so they scan then filter then paginate — but
// the scan read only the newest 1000 leads. Once a tenant passed 1000
// leads, every older matching lead vanished from the filtered list AND
// from `total` (no truncated flag), so the owner filtering "Overdue"
// was told nobody was overdue while old overdue leads sat unreachable
// on no page. Bookings/revenue already page through every lead
// (searchAllLeads) for exactly this reason; the CRM filter must too.
describe('CRM-filtered lead list scans past newest 1000 (dash0153)', () => {
  const SECRET = 'dash0153-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;

  async function get(path: string) {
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

    const owner = userRepo.create({ email: 'dash0153@test.example', password: 'password123', name: 'Owner' });
    const tenantId = tenantRepo.create({ name: 'Dash0153', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const mk = (key: string, createdMs: number, metadata: Record<string, unknown> = {}) => {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus: 'unqualified', leadScore: 50, buyingIntent: 'medium',
        source: 'chat', metadata,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(createdMs), iso(createdMs), lead.id);
      return lead;
    };

    // The matching rows the owner filters for are all OLD.
    for (let i = 1; i <= 3; i += 1) {
      mk(`old-overdue-${i}`, now - (60 + i) * DAY, {
        crm: { stage: 'contacted', nextFollowUpAt: iso(now - i * DAY) },
      });
    }
    mk('old-won-1', now - 70 * DAY, { crm: { stage: 'won' } });
    mk('old-won-2', now - 71 * DAY, { crm: { stage: 'won' } });
    // One fresh overdue lead, inside any newest-1000 scan.
    mk('fresh-overdue', now - 60_000, {
      crm: { stage: 'contacted', nextFollowUpAt: iso(now - DAY) },
    });
    // 1005 fresh plain leads push every old row out of a newest-1000 scan.
    for (let i = 1; i <= 1005; i += 1) {
      mk(`fresh-${String(i).padStart(4, '0')}`, now - i * 1000);
    }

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
    app.use('/api/leads', auth, guard, createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('admin overdue filter counts and lists overdue leads older than the newest 1000', async () => {
    const res = await get('/api/admin/leads?overdue=true&limit=50&page=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    const emails = res.body.leads.map((l: any) => l.email);
    expect(emails).toContain('fresh-overdue@example.com');
    expect(emails).toContain('old-overdue-1@example.com');
    expect(emails).toContain('old-overdue-2@example.com');
    expect(emails).toContain('old-overdue-3@example.com');
  });

  it('admin stage filter finds won leads older than the newest 1000', async () => {
    const res = await get('/api/admin/leads?stage=won&limit=50&page=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    const emails = res.body.leads.map((l: any) => l.email);
    expect(emails).toContain('old-won-1@example.com');
    expect(emails).toContain('old-won-2@example.com');
  });

  it('leads twin applies the same full scan', async () => {
    const res = await get('/api/leads?overdue=true&limit=50&page=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    const emails = res.body.leads.map((l: any) => l.email);
    expect(emails).toContain('old-overdue-1@example.com');
  });
});
