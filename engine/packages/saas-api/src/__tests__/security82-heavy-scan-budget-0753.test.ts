/**
 * Security82 (hunt0753 Team6): heavy lead/booking scan budget.
 *
 * security80 put the four bulk EXPORTS on a dedicated budget
 * (20/15min tenant) and security81 closed the single-booking
 * lookup paging bypass — but the dashboard read routes that run
 * the IDENTICAL 50k-lead paged scan (scanAllLeadsPaged /
 * scanLeadsForCrmFilter, 50 pages x 1000, every row + metadata
 * materialised in JS) stayed bounded by nothing except the global
 * 100/min per-IP limiter:
 *   GET  /leads/bookings            (collectBookingsWithScan)
 *   GET  /leads/bookings/reminders  (same scan)
 *   GET  /leads/pipeline            (same scan + scoring per lead)
 *   GET  /leads/revenue-attribution (10k read + same 50k scan)
 *   GET  /leads?stage=...           (CRM-filtered scan)
 *   GET  /admin/leads?stage=...     (CRM-filtered scan)
 *   GET  /admin/followups           (same scan + queue sort)
 *   POST /leads/bookings/reminders/run (same scan + dispatch,
 *        serialised on the global reminder chain, so a looping
 *        staff token also queues scans ahead of the scheduler
 *        ticks for every other tenant)
 * The whole-list calendar .ics pays the security80 budget for
 * exactly the bookings scan that GET /leads/bookings gives away
 * unboundedly (IP rotation included). One compromised staff token,
 * or one free account that seeded its own tenant, could re-run
 * the heaviest synchronous reads in the API 100x/min from one IP
 * and without limit by rotating IPs, stalling the single process
 * for every tenant.
 *
 * Fix shape pinned here: a SEPARATE heavy-scan budget (dashboard
 * list views must not die when the export budget is spent, and
 * exports must not die when scans are spent — security80's
 * "list views stay up" in both directions), per-tenant
 * 120/15min shared across ALL the routes above (alternating
 * routes/IPs cannot multiply; 8/min sustained is far above a
 * team working LeadInbox — bookings+reminders per load — plus
 * pipeline/analytics/followups navigation and booking decisions
 * with reloads) plus a platform-wide ceiling in the service so
 * minted workspaces cannot multiply aggregate burn. Claimed
 * after auth + role + cheap validation, immediately before the
 * scan: viewer/unauthenticated/invalid junk consumes nothing and
 * cannot lock the owner out. Past the ceiling only the heavy
 * scan stops (429 + Retry-After, zero paging); plain paginated
 * lead list, single-booking .ics (security81 candidate path)
 * and the export-budget calendar keep working. Scheduler
 * reminder ticks do not go through the route and are untouched.
 * The polled action-inbox bell (30s) and copilot loadEntries
 * routes are deliberately not in this batch (noted in service).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  LeadRepository, ConversationRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, MessageRepository,
  HandoffRequestRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { createAdminRoutes } from '../routes/admin';

const JWT_SECRET = 'security82-test-secret';
const TENANT_MAX = 120;

let server: any;
let base: string;
let tokenA: string;
let tokenB: string;
let viewerTokenB: string;

const paging = { calls: 0 };
function resetPaging() { paging.calls = 0; }

async function request(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* ICS */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

// Every route that runs the 50k paged lead scan, alternating so no
// single route can be special-cased to pass.
const HEAVY: Array<[string, string, unknown?]> = [
  ['GET', '/api/leads/bookings'],
  ['GET', '/api/leads/bookings/reminders'],
  ['GET', '/api/leads/pipeline'],
  ['GET', '/api/leads/revenue-attribution'],
  ['GET', '/api/leads?stage=new'],
  ['GET', '/api/admin/followups'],
  ['GET', '/api/admin/leads?stage=new'],
  ['POST', '/api/leads/bookings/reminders/run', {}],
];

async function heavy(token: string, i: number) {
  const [method, path, body] = HEAVY[i % HEAVY.length];
  return request(method, path, token, body);
}

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const leadRepo = new LeadRepository(db);

  const origSearch = leadRepo.searchLeads.bind(leadRepo);
  (leadRepo as any).searchLeads = (tenantId: string, params?: any) => {
    paging.calls += 1;
    return origSearch(tenantId, params);
  };

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security82.test`, password: 'password123', name: label,
    });
    const tenant = tenantRepo.create({ name: `Security82 ${label}`, ownerId: owner.id });
    const token = generateToken(
      { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
      JWT_SECRET,
    );
    return { owner, tenant, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token; tokenB = b.token;
  const viewer = userRepo.create({ email: 'viewer@security82.test', password: 'password123', name: 'Viewer' });
  viewerTokenB = generateToken(
    { sub: viewer.id, email: viewer.email, name: viewer.name, tenantId: b.tenant.id, role: 'viewer' },
    JWT_SECRET,
  );

  const insert = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, name, qualification_status,
       lead_score, buying_intent, source, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'unqualified', 10, 'low', 'chat', ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  for (const [label, tenantId] of [['a', a.tenant.id], ['b', b.tenant.id]] as const) {
    insert.run(`lead-${label}-booking`, tenantId, `sess-${label}-booking`,
      `${label}@example.com`, `${label}-booker`,
      JSON.stringify({
        bookingRequests: [{
          id: `bk-${label}-82`, kind: 'appointment', status: 'confirmed',
          service: 'Checkup', date: '2099-01-01', time: '10:00',
          requestedAt: now, reminders: [],
        }],
      }), now, now);
    for (let i = 0; i < 5; i++) {
      insert.run(`lead-${label}-fill-${i}`, tenantId, `sess-${label}-${i}`,
        `fill${i}@example.com`, `fill-${i}`, '{}', now, now);
    }
  }

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo, db));
  app.use('/api/admin', auth, tenantGuard, createAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    leadRepo, new HandoffRequestRepository(db),
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security82 — heavy lead/booking scan budget', () => {
  it('legit heavy reads stay exact, then the shared tenant bound stops the scan', async () => {
    // First cycle: exactness of every surface before any bound.
    const bookings = await request('GET', '/api/leads/bookings', tokenA);
    expect(bookings.status).toBe(200);
    expect(bookings.body.bookings.map((x: any) => x.id)).toContain('bk-a-82');
    const pipeline = await request('GET', '/api/leads/pipeline', tokenA);
    expect(pipeline.status).toBe(200);
    expect(pipeline.body.total).toBe(6);
    const followups = await request('GET', '/api/admin/followups', tokenA);
    expect(followups.status).toBe(200);
    expect(followups.body.total).toBeGreaterThan(0);

    // 3 spent above; fill to the bound alternating every route.
    for (let i = 3; i < TENANT_MAX; i++) {
      const res = await heavy(tokenA, i);
      expect(res.status, `heavy #${i + 1}`).toBe(200);
    }

    // Past the bound: 429 + Retry-After and ZERO paging/scan.
    resetPaging();
    const over = await request('GET', '/api/leads/bookings', tokenA);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(paging.calls).toBe(0);
    // Alternating route cannot multiply the allowance.
    const overAlt = await request('GET', '/api/admin/followups', tokenA);
    expect(overAlt.status).toBe(429);
    const overRun = await request('POST', '/api/leads/bookings/reminders/run', tokenA, {});
    expect(overRun.status).toBe(429);

    // Non-heavy surfaces stay up: plain paginated list, the
    // security81 candidate-hit single .ics, and the whole-list
    // calendar on its own security80 export budget.
    expect((await request('GET', '/api/leads', tokenA)).status).toBe(200);
    expect((await request('GET', '/api/leads/bookings/bk-a-82/calendar.ics', tokenA)).status).toBe(200);
    expect((await request('GET', '/api/leads/bookings/calendar.ics', tokenA)).status).toBe(200);
  });

  it('viewer/unauth/invalid junk consumes nothing; other tenant unaffected', async () => {
    for (let round = 0; round < 3; round++) {
      expect((await request('GET', '/api/leads/bookings', viewerTokenB)).status).toBe(403);
      expect((await request('GET', '/api/leads/pipeline', viewerTokenB)).status).toBe(403);
      expect((await request('GET', '/api/admin/followups', viewerTokenB)).status).toBe(403);
      expect((await request('GET', '/api/leads/bookings')).status).toBe(401);
      expect((await request('GET', '/api/leads/bookings?status=bogus', tokenB)).status).toBe(400);
      expect((await request('GET', '/api/leads?stage=bogus', tokenB)).status).toBe(400);
      expect((await request('GET', '/api/admin/leads?stage=bogus', tokenB)).status).toBe(400);
      expect((await request('GET', '/api/leads/revenue-attribution?startDate=banana', tokenB)).status).toBe(400);
    }
    // Tenant B still has its FULL allowance despite tenant A being
    // exhausted and the junk above: exactly TENANT_MAX heavy reads.
    for (let i = 0; i < TENANT_MAX; i++) {
      const res = await heavy(tokenB, i);
      expect(res.status, `tenant B heavy #${i + 1}`).toBe(200);
    }
    expect((await request('GET', '/api/leads/pipeline', tokenB)).status).toBe(429);
  });
});
