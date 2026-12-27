import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';

// hunt0453 Team2 dashboard: GET /leads/pipeline aggregated only the
// newest 1000 leads (stage counts, overdue, unassigned, recorded /
// expected value) — its `truncated` flag exists in JSON but no
// dashboard surface renders it, so past 1000 leads the owner-facing
// numbers silently capped as exact. The bookings list/reminders twin
// scans paged to a 50k bound with NO truncated flag at all: past the
// bound the oldest booking requests vanish while `total` still poses
// as the whole queue. Both must scan paged to the shared bound and
// flag truncation honestly past it.
describe('pipeline + bookings scan caps (hunt0453)', () => {
  const SECRET = 'hunt0453-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let tokenA: string;
  let tokenB: string;
  let tenantB: string;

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
    const owner = userRepo.create({ email: 'hunt0453@test.example', password: 'password123', name: 'Owner' });
    const tenantA = tenantRepo.create({ name: 'Hunt0453A', ownerId: owner.id }).id;
    tenantB = tenantRepo.create({ name: 'Hunt0453B', ownerId: owner.id }).id;
    const mkToken = (tenantId: string) => jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    tokenA = mkToken(tenantA);
    tokenB = mkToken(tenantB);

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const mk = (key: string, createdMs: number, metadata: Record<string, unknown> = {}) => {
      const lead = leadRepo.create({
        tenantId: tenantA, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus: 'unqualified', leadScore: 50, buyingIntent: 'medium',
        source: 'chat', metadata,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(createdMs), iso(createdMs), lead.id);
      return lead;
    };

    // Old rows the pipeline must not lose: a won deal with recorded
    // revenue, an overdue unassigned proposal with expected value,
    // and a pending booking request.
    mk('old-won', now - 90 * DAY, {
      crm: { stage: 'won' },
      revenue: { amount: 250, currency: 'USD', source: 'manual', recordedAt: iso(now - 89 * DAY) },
    });
    mk('old-proposal', now - 91 * DAY, {
      crm: {
        stage: 'proposal', nextFollowUpAt: iso(now - 2 * DAY),
        expectedValue: { amount: 400, currency: 'EUR' },
      },
    });
    mk('old-booking', now - 92 * DAY, {
      bookingRequests: [{
        id: 'bk-old-0453', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-28', time: '10:00',
        requestedAt: iso(now - 92 * DAY),
      }],
    });
    // 1005 fresh plain leads push every old row out of a newest-1000 scan.
    for (let i = 1; i <= 1005; i += 1) {
      mk(`fresh-${String(i).padStart(4, '0')}`, now - i * 1000);
    }

    app = express();
    app.use(express.json());
    app.use('/api/leads', authMiddleware(SECRET), requireTenant(tenantRepo),
      createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
  }, 60_000);

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('pipeline counts stage/overdue/value older than the newest 1000', async () => {
    const res = await get('/api/leads/pipeline', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1008);
    expect(res.body.scanned).toBe(1008);
    expect(res.body.truncated).toBe(false);
    expect(res.body.stages.won).toBe(1);
    expect(res.body.stages.proposal).toBe(1);
    expect(res.body.stages.new).toBe(1006);
    expect(res.body.overdue).toBe(1);
    // 1005 fresh + old-booking (new) + old-proposal are open+unassigned.
    expect(res.body.unassignedOpen).toBe(1007);
    expect(res.body.value.recordedByCurrency).toEqual([{ currency: 'USD', amount: 250 }]);
    expect(res.body.value.expectedOpenByCurrency).toEqual([{ currency: 'EUR', amount: 400 }]);
    expect(res.body.value.leadsWithValue).toBe(2);
  });

  it('bookings list includes the old request and flags scan coverage', async () => {
    const res = await get('/api/leads/bookings', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.bookings.map((b: any) => b.id)).toContain('bk-old-0453');
    expect(res.body.total).toBe(1);
    expect(res.body.scannedLeads).toBe(1008);
    expect(res.body.totalLeads).toBe(1008);
    expect(res.body.truncated).toBe(false);
    const rem = await get('/api/leads/bookings/reminders', tokenA);
    expect(rem.status).toBe(200);
    expect(rem.body.truncated).toBe(false);
    expect(rem.body.scannedLeads).toBe(1008);
  });

  it('past the 50k bound both surfaces flag truncated, never exact', async () => {
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const insert = db.prepare(
      `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
         lead_score, buying_intent, source, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', ?, ?, ?)`,
    );
    const bookingMeta = JSON.stringify({
      bookingRequests: [{
        id: 'bk-ancient-0453', kind: 'appointment', status: 'requested',
        service: 'Checkup', date: '2026-12-28', time: '10:00',
        requestedAt: iso(now - 365 * DAY),
      }],
    });
    db.transaction(() => {
      insert.run('lead-ancient-0453', tenantB, 'sess-ancient', 'ancient@example.com',
        'ancient', bookingMeta, iso(now - 365 * DAY), iso(now - 365 * DAY));
      for (let i = 1; i <= 50_000; i += 1) {
        const at = iso(now - i * 1000);
        insert.run(`lead-b-${i}`, tenantB, `sess-b-${i}`, `b${i}@example.com`,
          `b${i}`, '{}', at, at);
      }
    })();

    const pipe = await get('/api/leads/pipeline', tokenB);
    expect(pipe.status).toBe(200);
    expect(pipe.body.total).toBe(50_001);
    expect(pipe.body.scanned).toBe(50_000);
    expect(pipe.body.truncated).toBe(true);

    const res = await get('/api/leads/bookings', tokenB);
    expect(res.status).toBe(200);
    expect(res.body.scannedLeads).toBe(50_000);
    expect(res.body.totalLeads).toBe(50_001);
    expect(res.body.truncated).toBe(true);
    // The ancient booking is past the bound — absent, but flagged.
    expect(res.body.bookings.map((b: any) => b.id)).not.toContain('bk-ancient-0453');

    const rem = await get('/api/leads/bookings/reminders', tokenB);
    expect(rem.status).toBe(200);
    expect(rem.body.truncated).toBe(true);
    expect(rem.body.totalLeads).toBe(50_001);
  }, 120_000);
});
