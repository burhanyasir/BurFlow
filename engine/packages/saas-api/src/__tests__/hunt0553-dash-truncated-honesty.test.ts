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

// hunt0553 Team2 dashboard: scan-cap honesty residuals past the shared
// 50k lead-scan bound.
//  1. CRM-filtered lead lists (GET /api/admin/leads?stage=, twin
//     GET /api/leads?stage=) scan paged to 50k (dash0153) but
//     scanLeadsForCrmFilter discards the scan's truncated flag, so
//     past the bound `total` poses as the exact filtered count while
//     older matches are absent from every page.
//  2. Booking PATCH + single-booking calendar lookup search only the
//     newest 50k leads, so the oldest booking request 404s — the
//     owner cannot confirm/decline/export a real recorded booking.
//     A single-item lookup must page until found/exhausted (exact),
//     never cap.
describe('scan-cap truncated honesty + booking lookup (hunt0553)', () => {
  const SECRET = 'hunt0553-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let tokenSmall: string;
  let tokenBig: string;

  async function req(method: string, path: string, token: string, body?: unknown) {
    return new Promise<{ status: number; body: any; text: string }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method,
            headers: {
              Authorization: `Bearer ${token}`,
              ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => {
              server.close();
              let parsed: any = null;
              try { parsed = JSON.parse(data); } catch { /* ics text */ }
              resolve({ status: res.statusCode, body: parsed, text: data });
            });
          },
        );
        r.end(payload);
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

    const owner = userRepo.create({ email: 'hunt0553@test.example', password: 'password123', name: 'Owner' });
    const smallId = tenantRepo.create({ name: 'Hunt0553Small', ownerId: owner.id }).id;
    const bigId = tenantRepo.create({ name: 'Hunt0553Big', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    tokenSmall = mkToken(smallId);
    tokenBig = mkToken(bigId);

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    // Small tenant: one won lead, one pending booking.
    const mk = (key: string, metadata: Record<string, unknown> = {}) => leadRepo.create({
      tenantId: smallId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
      qualificationStatus: 'unqualified', leadScore: 50, buyingIntent: 'medium',
      source: 'chat', metadata,
    } as any);
    mk('small-won', { crm: { stage: 'won' } });
    mk('small-booking', {
      bookingRequests: [{
        id: 'bk-small-0553', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2099-01-01', time: '10:00',
        requestedAt: iso(now - DAY),
      }],
    });

    // Big tenant: ancient won lead + ancient pending booking, then
    // 50,000 fresh plain leads push both past the scan bound.
    const insert = db.prepare(
      `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
         lead_score, buying_intent, source, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', ?, ?, ?)`,
    );
    const ancientAt = iso(now - 365 * DAY);
    db.transaction(() => {
      insert.run('lead-ancient-won-0553', bigId, 'sess-ancient-won', 'ancient-won@example.com',
        'ancient-won', JSON.stringify({ crm: { stage: 'won' } }), ancientAt, ancientAt);
      insert.run('lead-ancient-bk-0553', bigId, 'sess-ancient-bk', 'ancient-bk@example.com',
        'ancient-bk', JSON.stringify({
          bookingRequests: [{
            id: 'bk-ancient-0553', kind: 'appointment', status: 'requested',
            service: 'Checkup', date: '2099-01-01', time: '10:00',
            requestedAt: ancientAt,
          }],
        }), ancientAt, ancientAt);
      for (let i = 1; i <= 50_000; i += 1) {
        const at = iso(now - i * 1000);
        insert.run(`lead-big-${i}`, bigId, `sess-big-${i}`, `big${i}@example.com`,
          `big${i}`, '{}', at, at);
      }
    })();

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
  }, 120_000);

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('small tenant CRM list is exact and says truncated:false (both twins)', async () => {
    const admin = await req('GET', '/api/admin/leads?stage=won&limit=50&page=1', tokenSmall);
    expect(admin.status).toBe(200);
    expect(admin.body.total).toBe(1);
    expect(admin.body.truncated).toBe(false);
    const leads = await req('GET', '/api/leads?stage=won&limit=50&page=1', tokenSmall);
    expect(leads.status).toBe(200);
    expect(leads.body.total).toBe(1);
    expect(leads.body.truncated).toBe(false);
  });

  it('past 50k the CRM-filtered lists flag truncated, never exact (both twins)', async () => {
    const admin = await req('GET', '/api/admin/leads?stage=won&limit=50&page=1', tokenBig);
    expect(admin.status).toBe(200);
    expect(admin.body.truncated).toBe(true);
    expect(admin.body.scannedLeads).toBe(50_000);
    expect(admin.body.totalLeads).toBe(50_002);
    const leads = await req('GET', '/api/leads?stage=won&limit=50&page=1', tokenBig);
    expect(leads.status).toBe(200);
    expect(leads.body.truncated).toBe(true);
    expect(leads.body.scannedLeads).toBe(50_000);
    expect(leads.body.totalLeads).toBe(50_002);
  }, 120_000);

  it('unfiltered list stays exact-count paginated with truncated:false', async () => {
    const admin = await req('GET', '/api/admin/leads?limit=5&page=1', tokenBig);
    expect(admin.status).toBe(200);
    expect(admin.body.total).toBe(50_002);
    expect(admin.body.truncated).toBe(false);
  });

  it('single-booking calendar finds the booking past the 50k bound', async () => {
    const res = await req('GET', '/api/leads/bookings/bk-ancient-0553/calendar.ics', tokenBig);
    expect(res.status).toBe(200);
    expect(res.text).toContain('BEGIN:VCALENDAR');
  }, 120_000);

  it('booking PATCH decides the booking past the 50k bound', async () => {
    const res = await req('PATCH', '/api/leads/bookings/bk-ancient-0553', tokenBig, { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.id).toBe('bk-ancient-0553');
    expect(res.body.booking.status).toBe('confirmed');
  }, 120_000);

  it('cross-tenant booking id still 404s (exact lookup stays tenant-scoped)', async () => {
    const res = await req('PATCH', '/api/leads/bookings/bk-ancient-0553', tokenSmall, { status: 'confirmed' });
    expect(res.status).toBe(404);
    const cal = await req('GET', '/api/leads/bookings/bk-ancient-0553/calendar.ics', tokenSmall);
    expect(cal.status).toBe(404);
  });

  it('unknown booking id still 404s after an exhaustive scan', async () => {
    const res = await req('PATCH', '/api/leads/bookings/bk-nope-0553', tokenSmall, { status: 'confirmed' });
    expect(res.status).toBe(404);
  });
});
