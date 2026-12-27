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
import { getActionInbox } from '../services/action-inbox';

// sup0232 (Team 2): the follow-ups queue (GET /api/admin/followups)
// filtered + urgency-sorted + paginated over only the newest 1000
// leads, with no truncated flag (dash0153 named it; pipeline summary
// at least flags truncation, the queue did not). Once a tenant passed
// 1000 leads, every older open follow-up — exactly the most overdue
// ones the page promises first — vanished from the queue AND its
// total, unreachable on any page. The action-inbox bell mirrored the
// same 1000 cap, so its booking/followup counts undercounted the same
// old leads while claiming exact counts. Both must scan every lead
// (bounded, like searchAllLeads) and flag truncation honestly past
// the bound.
describe('follow-up queue + bell scan past newest 1000 (sup0232)', () => {
  const SECRET = 'sup0232-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;
  let tenantId: string;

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

    const owner = userRepo.create({ email: 'sup0232@test.example', password: 'password123', name: 'Owner' });
    tenantId = tenantRepo.create({ name: 'Sup0232', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const mk = (
      key: string,
      createdMs: number,
      metadata: Record<string, unknown> = {},
      overrides: Record<string, unknown> = {},
    ) => {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus: 'unqualified', leadScore: 50, buyingIntent: 'medium',
        source: 'chat', metadata, ...overrides,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(createdMs), iso(createdMs), lead.id);
      return lead;
    };

    // The rows the owner most needs are all OLD: 3 hot overdue
    // follow-ups and 1 pending booking request.
    for (let i = 1; i <= 3; i += 1) {
      mk(`old-overdue-${i}`, now - (60 + i) * DAY, {
        crm: { stage: 'contacted', nextFollowUpAt: iso(now - i * DAY) },
      }, { leadScore: 90, buyingIntent: 'high' });
    }
    mk('old-booking', now - 65 * DAY, {
      bookingRequests: [{
        id: 'bk-old', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-28', time: '10:00',
        requestedAt: iso(now - 65 * DAY),
      }],
    });
    // Excluded rows stay excluded however old: completed + disqualified.
    mk('old-completed', now - 66 * DAY, {
      crm: { stage: 'contacted', nextFollowUpAt: iso(now - 9 * DAY) },
      followUp: { status: 'completed', completedAt: iso(now - DAY) },
    }, { leadScore: 90, buyingIntent: 'high' });
    mk('old-disqualified', now - 67 * DAY, {
      crm: { stage: 'contacted', nextFollowUpAt: iso(now - 9 * DAY) },
    }, { leadScore: 90, buyingIntent: 'high', qualificationStatus: 'disqualified' });
    // 1005 fresh plain leads push every old row out of a newest-1000 scan.
    for (let i = 1; i <= 1005; i += 1) {
      mk(`fresh-${String(i).padStart(4, '0')}`, now - i * 1000);
    }

    app = express();
    app.use(express.json());
    app.use('/api/admin', authMiddleware(SECRET), requireTenant(tenantRepo), createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, usageRepo,
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
      messageRepo, leadRepo, new HandoffRequestRepository(db),
      undefined, { primaryDb: db },
    ));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('queue total and page 1 include overdue follow-ups older than the newest 1000', async () => {
    const res = await get('/api/admin/followups?limit=50&page=1');
    expect(res.status).toBe(200);
    // 1005 fresh + 3 old overdue + 1 old booking; completed and
    // disqualified stay out.
    expect(res.body.total).toBe(1009);
    expect(res.body.scanned).toBe(1011);
    expect(res.body.truncated).toBe(false);
    const emails = res.body.followups.map((f: any) => f.email);
    expect(emails).toContain('old-overdue-1@example.com');
    expect(emails).toContain('old-overdue-2@example.com');
    expect(emails).toContain('old-overdue-3@example.com');
    expect(emails).not.toContain('old-completed@example.com');
    expect(emails).not.toContain('old-disqualified@example.com');
  });

  it('action-inbox bell counts the same old hot follow-ups and pending booking', () => {
    const inbox = getActionInbox(db, tenantId);
    expect(inbox.counts.followup).toBe(3);
    expect(inbox.counts.booking).toBe(1);
    expect((inbox as any).truncated).toBe(false);
  });
});
