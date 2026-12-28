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
import { planFollowups, DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';

/**
 * dash0153: a lead the team already closed in the CRM pipeline
 * (stage won/lost) still sat in the Follow-ups queue forever —
 * counted in "N people to follow up with", grouped Overdue when its
 * nextFollowUpAt had passed — and the autopilot follow-up planner
 * still drafted a chase email/call task for it. Every other surface
 * treats won/lost as closed: the action-inbox bell (sup0032), the
 * pipeline open/overdue counts and lead scoring. Closing the deal
 * must close the follow-up workflow too. The one exception mirrors
 * the bell: a pending booking request on a closed lead is still a
 * recorded booking awaiting a team decision, so it stays visible
 * (queue reason booking_requested) instead of vanishing.
 */
describe('closed (won/lost) leads leave the follow-up workflow (dash0153)', () => {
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
    const mk = (key: string, metadata: Record<string, unknown> = {}) => {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
        source: 'chat', metadata,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(now - 40 * DAY), iso(now - 40 * DAY), lead.id);
      return lead;
    };

    mk('open-contacted', { crm: { stage: 'contacted', nextFollowUpAt: iso(now - 5 * DAY) } });
    // Closed deals with an overdue follow-up date: the queue grouped
    // them Overdue and counted them as people to follow up with.
    mk('won-overdue', { crm: { stage: 'won', nextFollowUpAt: iso(now - 9 * DAY) } });
    mk('lost-overdue', { crm: { stage: 'lost', nextFollowUpAt: iso(now - 8 * DAY) } });
    // Closed, but a booking request still awaits a team decision.
    mk('won-pending-booking', {
      crm: { stage: 'won' },
      bookingRequests: [{
        id: 'bk-won', kind: 'appointment', status: 'requested',
        requestedAt: iso(now - DAY),
      }],
    });
    // Closed with only a decided booking: nothing left to chase.
    mk('lost-confirmed-booking', {
      crm: { stage: 'lost' },
      bookingRequests: [{
        id: 'bk-lost', kind: 'appointment', status: 'confirmed',
        requestedAt: iso(now - 2 * DAY),
      }],
    });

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

  it('queue lists open leads and the pending-booking closed lead, never plain won/lost', async () => {
    const res = await get('/api/admin/followups?limit=20&page=1');
    expect(res.status).toBe(200);
    const names = res.body.followups.map((f: any) => f.name).sort();
    expect(names).toEqual(['open-contacted', 'won-pending-booking']);
    expect(res.body.total).toBe(2);
    const pending = res.body.followups.find((f: any) => f.name === 'won-pending-booking');
    expect(pending.followUpReason).toBe('booking_requested');
  });

  it('autopilot planner drafts nothing for won/lost, pending booking still plans', () => {
    const now = new Date();
    const old = new Date(now.getTime() - 40 * DAY).toISOString();
    const base = {
      tenantId: 't', sessionId: 's', qualificationStatus: 'sales_qualified',
      leadScore: 80, buyingIntent: 'high', source: 'chat',
      createdAt: old, updatedAt: old,
    } as any;
    const item = (id: string, metadata: Record<string, unknown>) => ({
      lead: { ...base, id, email: `${id}@x.test`, metadata },
      conversation: null, messages: [],
    });
    const plan = planFollowups([
      item('won', { consent: true, crm: { stage: 'won' } }),
      item('lost', { consent: true, crm: { stage: 'lost' } }),
      item('open', { consent: true, crm: { stage: 'contacted' } }),
      item('won-pending', {
        consent: true, crm: { stage: 'won' },
        bookingRequests: [{ id: 'bk-1', kind: 'appointment', status: 'requested' }],
      }),
    ] as any, DEFAULT_AUTOPILOT_CONFIG.followup, now);
    expect(plan.due.map((d) => d.leadId).sort()).toEqual(['open', 'won-pending']);
    expect(plan.due.find((d) => d.leadId === 'won-pending')?.reason).toBe('booking_requested');
    const closedReasons = plan.excluded
      .filter((e) => e.leadId === 'won' || e.leadId === 'lost')
      .map((e) => e.reason);
    expect(closedReasons).toEqual(['crm_closed', 'crm_closed']);
  });
});
