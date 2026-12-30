import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, AsyncSqliteDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

// Hunt 0253 LATENCY: staff booking decision writes are the residual named
// by hunt0153 (leads.ts merge). PATCH /bookings/:id persisted the decision
// with a synchronous mergeLeadMetadata CAS and then recorded the visitor
// notification outcome with a second synchronous CAS (recordVisitorNotification
// -> mergeLeadMetadata). Each sync CAS is read + CAS update + re-read (up to
// 3 attempts) on the Atomics.wait bridge, so one dashboard confirm/decline
// froze the event loop behind two bridge round-trips for concurrent visitor
// chats during a Neon stall — though prod wires asyncDb into createLeadRoutes
// and mergeLeadMetadataAsync exists since lat1632 (reminder/copilot merges
// already ride it).
//
// Fix shape: one merge seam in the route module — pool complete (asyncDb
// get+run AND leadRepo.mergeLeadMetadataAsync, the lat1632 completeness rule)
// rides the pool for BOTH the decision merge and the outcome merge (via a
// recordVisitorNotificationAsync twin sharing the exact mutate), otherwise
// the exact sync arm (partial pool included). Pool error lands in the handler
// catch (500), never a sync retry; a failed decision merge sends no email.
// Lifecycle/idempotency/conflict guards and tenant isolation unchanged.
// Residuals not claimed: findLeadWithBooking sync lookup/deep scan, tenant
// findById for notification addressing.

const SECRET = 'lat0253-test-secret';

afterEach(() => { setEmailProvider(new ConsoleEmailProvider()); });

function buildWorld(opts: { pool?: 'async' | 'none' | 'partial' | 'fail' } = {}) {
  const db: any = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const leadRepo = new LeadRepository(db);

  const mkTenant = (key: string) => {
    const owner = userRepo.create({ email: `${key}@test.example`, password: 'password123', name: key });
    const tenantId = tenantRepo.create({ name: key, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: key, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { owner, tenantId, token };
  };
  const a = mkTenant('lat0253a');
  const b = mkTenant('lat0253b');

  const futureDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const seedBooking = (tenantId: string, id: string, email: string) => {
    const bk = {
      id, kind: 'appointment', status: 'requested', name: 'Ali', email,
      date: futureDate, time: '15:00', timezone: 'Asia/Karachi', reminders: [],
    };
    return leadRepo.create({
      tenantId, sessionId: `sess-${id}`, email, name: 'Ali',
      leadScore: 80, buyingIntent: 'high', source: 'chat',
      metadata: { consent: true, booking: bk, bookingRequests: [bk] },
    } as any);
  };
  const leadA = seedBooking(a.tenantId, 'booking_0253_a', 'visitor-a@example.com');
  const leadA2 = seedBooking(a.tenantId, 'booking_0253_a2', 'visitor-a2@example.com');
  const leadB = seedBooking(b.tenantId, 'booking_0253_b', 'visitor-b@example.com');

  // Count sync CAS merges: the bridge writes under test.
  let syncMerges = 0;
  const origSyncMerge = (leadRepo as any).mergeLeadMetadata.bind(leadRepo);
  (leadRepo as any).mergeLeadMetadata = (...args: any[]) => {
    syncMerges += 1;
    return origSyncMerge(...args);
  };

  let asyncDb: any;
  if (opts.pool === 'async' || opts.pool === 'fail' || opts.pool === 'partial') {
    asyncDb = new AsyncSqliteDatabase(db);
    if (opts.pool === 'fail') {
      const origRun = asyncDb.run.bind(asyncDb);
      asyncDb.run = async (sql: string, params?: unknown[]) => {
        if (/UPDATE leads SET metadata/.test(sql)) throw new Error('pool down');
        return origRun(sql, params);
      };
    }
    if (opts.pool === 'partial') {
      (leadRepo as any).mergeLeadMetadataAsync = undefined;
    }
  }

  const sent: any[] = [];
  setEmailProvider({ send: async (p: any) => { sent.push(p); return true; } });

  const app = express();
  app.use(express.json());
  app.use('/api/leads', authMiddleware(SECRET, userRepo), requireTenant(tenantRepo),
    createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo, db, asyncDb));
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: 'Internal server error' });
  });

  async function request(method: string, path: string, tok: string, body?: any) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method,
            headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => {
              server.close();
              try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
              catch { resolve({ status: res.statusCode, body: data }); }
            });
          },
        );
        r.on('error', (e: any) => { server.close(); reject(e); });
        if (body !== undefined) r.write(JSON.stringify(body));
        r.end();
      });
    });
  }

  const metaOf = (leadId: string) => {
    const row = db.prepare('SELECT metadata FROM leads WHERE id = ?').get(leadId) as any;
    return JSON.parse(row.metadata || '{}');
  };

  return {
    db, leadRepo, a, b, leadA, leadA2, leadB, sent, request, metaOf,
    syncMerges: () => syncMerges,
  };
}

describe('booking decision merges ride async pool (hunt0253)', () => {
  it('pool confirm: decision + outcome pool merges, zero sync CAS, notified once, tenant B untouched', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('confirmed');
    expect(res.body.booking.visitorNotification).toMatchObject({ status: 'sent', forStatus: 'confirmed' });
    expect(w.syncMerges()).toBe(0);
    expect(w.sent).toHaveLength(1);
    const meta = w.metaOf(w.leadA.id);
    expect(meta.booking.status).toBe('confirmed');
    expect(meta.bookingRequests[0].status).toBe('confirmed');
    expect(meta.booking.visitorNotification).toMatchObject({ status: 'sent', forStatus: 'confirmed' });
    expect(meta.booking.reminders.length).toBeGreaterThan(0);
    expect(w.metaOf(w.leadB.id).booking.status).toBe('requested');
  });

  it('pool decline: zero sync CAS, reason + outcome persisted', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a2', w.a.token,
      { status: 'declined', declineReason: 'Fully booked' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('declined');
    expect(w.syncMerges()).toBe(0);
    const meta = w.metaOf(w.leadA2.id);
    expect(meta.booking.status).toBe('declined');
    expect(meta.booking.declineReason).toBe('Fully booked');
    expect(meta.booking.visitorNotification).toMatchObject({ status: 'sent', forStatus: 'declined' });
  });

  it('pool idempotent re-confirm: no-op, still zero sync CAS, no second email', async () => {
    const w = buildWorld({ pool: 'async' });
    const first = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(first.status).toBe(200);
    const again = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(again.status).toBe(200);
    expect(again.body.booking.status).toBe('confirmed');
    expect(w.syncMerges()).toBe(0);
    expect(w.sent).toHaveLength(1);
  });

  it('pool cancel during notify await: async outcome guard drops stale outcome, zero sync CAS', async () => {
    const w = buildWorld({ pool: 'async' });
    setEmailProvider({
      send: async () => {
        const meta: any = structuredClone(w.leadRepo.findById(w.leadA.id)!.metadata);
        const cancelled = {
          ...meta.booking, status: 'cancelled',
          decidedAt: new Date().toISOString(), decidedBy: 'other-staff@test.example',
          reminders: (meta.booking.reminders || []).map((r: any) => ({ ...r, status: 'cancelled' })),
          visitorNotification: {
            channel: 'email', status: 'sent', at: new Date().toISOString(), forStatus: 'cancelled',
          },
        };
        meta.booking = cancelled;
        meta.bookingRequests = [cancelled];
        w.leadRepo.updateLead(w.leadA.id, w.a.tenantId, { metadata: meta } as any);
        return true;
      },
    });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('cancelled');
    expect(w.syncMerges()).toBe(0);
    const meta = w.metaOf(w.leadA.id);
    expect(meta.booking.status).toBe('cancelled');
    expect(meta.booking.visitorNotification.forStatus).toBe('cancelled');
    expect(meta.booking.decidedBy).toBe('other-staff@test.example');
  });

  it('cross-tenant PATCH: 404, no merge attempted', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.b.token, { status: 'confirmed' });
    expect(res.status).toBe(404);
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.leadA.id).booking.status).toBe('requested');
    expect(w.sent).toHaveLength(0);
  });

  it('no pool: exact sync fallback confirms and records outcome', async () => {
    const w = buildWorld({ pool: 'none' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('confirmed');
    expect(w.syncMerges()).toBe(2);
    expect(w.metaOf(w.leadA.id).booking.visitorNotification).toMatchObject({ status: 'sent' });
  });

  it('partial pool (merge twin missing): exact sync fallback', async () => {
    const w = buildWorld({ pool: 'partial' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('confirmed');
    expect(w.syncMerges()).toBe(2);
  });

  it('pool error on decision merge: 500 exact copy, still requested, no email, no sync retry', async () => {
    const w = buildWorld({ pool: 'fail' });
    const res = await w.request('PATCH', '/api/leads/bookings/booking_0253_a', w.a.token, { status: 'confirmed' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to update booking request' });
    expect(w.syncMerges()).toBe(0);
    expect(w.sent).toHaveLength(0);
    expect(w.metaOf(w.leadA.id).booking.status).toBe('requested');
  });
});
