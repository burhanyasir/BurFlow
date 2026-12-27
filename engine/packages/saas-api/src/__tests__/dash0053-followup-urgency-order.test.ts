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

// dash0053: the Follow-ups page promises "most urgent first" and
// groups rows Overdue / Due today / Upcoming / No due date, but the
// server paginated the queue newest-created first and the page only
// grouped within the 20 rows it received. An overdue lead created
// before 20 newer no-date leads sat on page 2+ while page 1 showed
// fresh no-date rows under a "most urgent first" heading. The queue
// must be urgency-sorted before pagination: dated follow-ups by due
// date (most overdue first, matching the page groups), then no-date
// leads oldest activity first (the page's own hint for that group).
describe('follow-up queue urgency order (dash0053)', () => {
  const SECRET = 'dash0053-test-secret';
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

    const owner = userRepo.create({ email: 'dash0053@test.example', password: 'password123', name: 'Owner' });
    const tenantId = tenantRepo.create({ name: 'Dash0053', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const mk = (
      key: string,
      createdAgoDays: number,
      updatedAgoDays: number,
      metadata: Record<string, unknown> = {},
      qualificationStatus = 'unqualified',
    ) => {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus, leadScore: 50, buyingIntent: 'medium',
        source: 'chat', metadata,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(now - createdAgoDays * DAY), iso(now - updatedAgoDays * DAY), lead.id);
      return lead;
    };

    // 25 fresh no-date leads — enough to fill page 1 (20) on their own
    // under newest-first pagination. Updated 1..25 hours ago so the
    // no-date group's oldest-activity-first order is observable.
    for (let i = 1; i <= 25; i += 1) {
      mk(`nodate-${String(i).padStart(2, '0')}`, i / 24, i / 24);
    }
    // The urgent rows are all OLDER than every no-date lead.
    mk('overdue', 40, 40, { crm: { stage: 'contacted', nextFollowUpAt: iso(now - 5 * DAY) } });
    mk('snooze-expired', 39, 39, {
      followUp: { status: 'snoozed', snoozedUntil: iso(now - 2 * DAY) },
    });
    mk('upcoming', 38, 38, { crm: { stage: 'contacted', nextFollowUpAt: iso(now + 1 * DAY) } });
    // Excluded rows stay excluded whatever their due date.
    mk('completed-overdue', 41, 41, {
      crm: { stage: 'contacted', nextFollowUpAt: iso(now - 9 * DAY) },
      followUp: { status: 'completed', completedAt: iso(now - DAY) },
    });
    mk('disqualified-overdue', 42, 42, {
      crm: { stage: 'contacted', nextFollowUpAt: iso(now - 9 * DAY) },
    }, 'disqualified');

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

  it('page 1 starts with the most overdue follow-up, not the newest no-date leads', async () => {
    const page1 = await get('/api/admin/followups?limit=20&page=1');
    expect(page1.status).toBe(200);
    expect(page1.body.total).toBe(28);
    const emails = page1.body.followups.map((f: any) => f.email);
    expect(emails.slice(0, 3)).toEqual([
      'overdue@example.com',
      'snooze-expired@example.com',
      'upcoming@example.com',
    ]);
    // No-date group follows, oldest activity first.
    expect(emails[3]).toBe('nodate-25@example.com');
    expect(emails).not.toContain('completed-overdue@example.com');
    expect(emails).not.toContain('disqualified-overdue@example.com');
  });

  it('page 2 continues the same urgency order with no repeats', async () => {
    const page1 = await get('/api/admin/followups?limit=20&page=1');
    const page2 = await get('/api/admin/followups?limit=20&page=2');
    expect(page2.status).toBe(200);
    const emails1 = page1.body.followups.map((f: any) => f.email);
    const emails2 = page2.body.followups.map((f: any) => f.email);
    expect(emails2).toHaveLength(8);
    expect(emails2.filter((e: string) => emails1.includes(e))).toEqual([]);
    // Remaining no-date leads, still oldest activity first.
    expect(emails2[0]).toBe('nodate-08@example.com');
    expect(emails2[emails2.length - 1]).toBe('nodate-01@example.com');
  });
});
