import { describe, it, expect, beforeAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository, LeadRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  AnalyticsRepository, SubscriptionRepository, MessageRepository,
  HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { dueReminders } from '../services/booking-lifecycle';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';

/**
 * Security52 (supervisor round 2026-12-25 10:32, carry-over hunt:
 * data-source sync schedules / reminder-booking claim-purge scope /
 * tags-count storage bounds).
 *
 * Armed reminder plant: PATCH /api/leads/bookings/:id is staffOrAbove
 * only (no verified-persistence guard), so an unverified squatter with
 * the full owner signup session can self-book with an arbitrary email,
 * confirm it, and queue 24h/1h reminders in lead metadata. The claim
 * purge never touched leads, so after the mailbox owner claims the
 * account the 5-minute reminder scheduler emails the squatter-chosen
 * recipient in the claimed workspace's name. Fix: purge cancels
 * queued/awaiting_timezone reminders in every stored booking copy for
 * owned tenants; booking status/content and sent/failed history stay
 * for owner review (reopen + re-confirm re-arms).
 *
 * Storage bounds: admin session tags validated per-tag length only
 * (unbounded count, ~1mb body = ~20k tags in one row) and session
 * notes appended without any count cap (4000 chars each, forever).
 * Lead-CRM tags already cap at 20; session tags now match, notes cap
 * at 200 per session.
 *
 * Data-source sync verdict (no fix): routes sit behind
 * requireVerifiedForPersistence (security48) and syncIntervalMinutes
 * is stored but consumed by no scheduler — sync is manual-only, so
 * there is no armed sync schedule to purge.
 */
const TEST_SECRET = 'security52-synthetic-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let leadRepo: LeadRepository;
let conversationRepo: ConversationRepository;
let deps: PrehijackPurgeDeps;
let app: express.Express;

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant };
}

function plantedBooking(id: string, dueAtUtc: string) {
  return {
    id, status: 'confirmed', email: 'target@example.com',
    date: '2027-01-10', time: '10:00', timezone: 'UTC',
    reminders: [
      { id: `${id}:reminder:1440`, bookingId: id, offsetMinutes: 1440, dueAtUtc, channel: 'email', recipient: 'target@example.com', status: 'queued', delivery: 'not_sent' },
      { id: `${id}:reminder:60`, bookingId: id, offsetMinutes: 60, dueAtUtc: null, channel: 'email', recipient: 'target@example.com', status: 'awaiting_timezone', delivery: 'not_sent' },
      { id: `${id}:reminder:sent`, bookingId: id, offsetMinutes: 60, dueAtUtc, channel: 'email', recipient: 'target@example.com', status: 'sent', delivery: 'sent' },
    ],
  };
}

async function request(method: string, path: string, body: any, token: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);
  conversationRepo = new ConversationRepository(db);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;

  app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/admin', authMiddleware(TEST_SECRET), requireTenant(tenantRepo),
    createAdminRoutes(
      userRepo, tenantRepo, conversationRepo, new UsageRepository(db),
      new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
      new ApiKeyRepository(db), new AnalyticsRepository(db),
      new SubscriptionRepository(db), new MessageRepository(db),
      leadRepo, new HandoffRequestRepository(db),
    ));
}, 120_000);

describe('security52 pre-hijack booking reminder plant', () => {
  it('claim purge cancels queued reminders in every booking copy; booking + sent history stay', async () => {
    const squatter = makeUser('victim-reminder@company.com');
    const due = new Date(Date.now() - 60_000).toISOString();
    const booking = plantedBooking('bk-planted', due);
    const lead = leadRepo.create({
      tenantId: squatter.tenant.id, sessionId: 'sess-planted',
      email: 'target@example.com', qualificationStatus: 'unqualified',
      leadScore: 0, buyingIntent: 'low', source: 'chat',
      metadata: { booking, bookingRequests: [booking] },
    } as any);
    expect(dueReminders(booking as any)).toHaveLength(1);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    const after: any = leadRepo.findById(lead.id);
    for (const copy of [after.metadata.booking, after.metadata.bookingRequests[0]]) {
      expect(copy.status).toBe('confirmed');
      expect(copy.reminders.map((r: any) => r.status)).toEqual(['cancelled', 'cancelled', 'sent']);
      expect(dueReminders(copy)).toHaveLength(0);
    }
    expect(result.bookingRemindersCancelled).toBe(2);
  }, 120_000);

  it('other tenants untouched; no-booking leads untouched', async () => {
    const squatter = makeUser('victim-reminder2@company.com');
    const other = makeUser('other-reminder@company.com');
    const due = new Date(Date.now() - 60_000).toISOString();
    const otherBooking = plantedBooking('bk-other', due);
    const otherLead = leadRepo.create({
      tenantId: other.tenant.id, sessionId: 'sess-other',
      email: 'target@example.com', qualificationStatus: 'unqualified',
      leadScore: 0, buyingIntent: 'low', source: 'chat',
      metadata: { booking: otherBooking, bookingRequests: [otherBooking] },
    } as any);
    const plain = leadRepo.create({
      tenantId: squatter.tenant.id, sessionId: 'sess-plain',
      qualificationStatus: 'unqualified', leadScore: 0,
      buyingIntent: 'low', source: 'chat', metadata: { note: 'hi' },
    } as any);

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    const otherAfter: any = leadRepo.findById(otherLead.id);
    expect(otherAfter.metadata.booking.reminders[0].status).toBe('queued');
    expect((leadRepo.findById(plain.id) as any).metadata).toEqual({ note: 'hi' });
    expect(result.bookingRemindersCancelled).toBe(0);
  }, 120_000);
});

describe('security52 admin session storage bounds', () => {
  it('tags count capped at 20; notes count capped at 200', async () => {
    const { user, tenant } = makeUser('bounds@company.com');
    const token = jwt.sign(
      { sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner' },
      TEST_SECRET, { expiresIn: '1h' },
    );
    const conv = conversationRepo.create(tenant.id, 'bounds-session');

    const tooMany = await request('PUT', `/api/admin/sessions/${conv.id}/tags`,
      { tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) }, token);
    expect(tooMany.status).toBe(400);
    const atCap = await request('PUT', `/api/admin/sessions/${conv.id}/tags`,
      { tags: Array.from({ length: 20 }, (_, i) => `tag-${i}`) }, token);
    expect(atCap.status).toBe(200);

    conversationRepo.updateSessionMeta(conv.id, {
      notes: Array.from({ length: 200 }, (_, i) => ({
        id: `n-${i}`, authorId: user.id, authorName: 'x', content: 'note', createdAt: new Date().toISOString(),
      })),
    } as any);
    const noteOver = await request('POST', `/api/admin/sessions/${conv.id}/notes`, { content: 'one more' }, token);
    expect(noteOver.status).toBe(400);
    expect((conversationRepo.findById(conv.id) as any).notes).toHaveLength(200);
  }, 120_000);
});
