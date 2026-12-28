import { describe, it, expect } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, AsyncSqliteDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, LeadRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';

// Sup 1232 (Team 3 LATENCY): hunt1153 moved the staff-router
// (routes/leads.ts) CRM/pipeline/bookings/revenue scans to the pool
// and named the admin-router residual — GET /api/admin/leads (CRM
// scan 50 pages x 1000, plain findByTenant page, qualifiedTotal x2
// searchLeads) and GET /api/admin/followups (scanAllLeadsPaged 50k)
// still page sync on the Atomics.wait bridge even though prod wires
// asyncDb into createAdminRoutes via knowledgeDeps (index.ts) and
// searchLeadsAsync exists since sup1032. An owner opening Lead
// Inbox / follow-ups froze every widget visitor behind those reads.
//
// Fix shape: awaited search seam in routes/admin.ts (pool only when
// asyncDb get+query twins AND leadRepo.searchLeadsAsync exist, exact
// sync fallback otherwise — plain list keeps findByTenant on the
// fallback, pool plain rides searchLeadsAsync whose no-filter SQL is
// findByTenant's, maxLimit raised to the route's 200 ceiling), a
// local async paged scan with scanAllLeadsPaged's identical paging.
// Pool error lands in the handler catch (500), never a sync retry.
// enrichLeadsBatched (conversation/message batch, page-bounded) and
// kindOf stay sync — named residual, not claimed here.
//
// Proof style: real repos on in-memory SQLite, counting wrappers on
// the sync leadRepo reads and on asyncDb leads SQL.

let seq = 0;

async function call(app: express.Express, path: string, token: string) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { server.close(); }
}

function buildHarness(opts: {
  asyncPool?: boolean;
  partialPool?: boolean;
  failPoolLeads?: boolean;
} = {}) {
  seq += 1;
  const SECRET = `lat1232-secret-${seq}`;
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const usageRepo = new UsageRepository(db);
  const subRepo = new SubscriptionRepository(db);

  const owner = userRepo.create({ email: `lat1232-${seq}@test.example`, password: 'password123', name: 'Owner' });
  const tenantId = tenantRepo.create({ name: `Lat1232-${seq}`, ownerId: owner.id }).id;
  const otherTenantId = tenantRepo.create({ name: `Lat1232Other-${seq}`, ownerId: owner.id }).id;
  const token = jwt.sign(
    { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
    SECRET, { expiresIn: '1h' },
  );

  const mk = (tid: string, key: string, status: string, metadata: Record<string, unknown> = {}) =>
    leadRepo.create({
      tenantId: tid, sessionId: `sess-1232-${seq}-${key}`, email: `${key}-${seq}@example.com`,
      name: key, qualificationStatus: status, leadScore: 50, buyingIntent: 'medium',
      source: 'chat', metadata,
    } as any);
  mk(tenantId, 'contacted', 'sales_qualified', { crm: { stage: 'contacted' } });
  mk(tenantId, 'marketing', 'marketing_qualified');
  mk(tenantId, 'disqualified', 'disqualified');
  mk(otherTenantId, 'other', 'sales_qualified', { crm: { stage: 'contacted' } });

  const counts = { sync: 0, pool: 0 };
  for (const m of ['searchLeads', 'findByTenant'] as const) {
    const orig = (leadRepo as any)[m].bind(leadRepo);
    (leadRepo as any)[m] = (...args: any[]) => { counts.sync += 1; return orig(...args); };
  }
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const isLeadsSql = (sql: unknown) => typeof sql === 'string' && /\bleads\b/.test(sql);
  for (const m of ['get', 'query', 'run'] as const) {
    const orig = (asyncDb as any)[m].bind(asyncDb);
    (asyncDb as any)[m] = async (sql: string, params?: unknown[]) => {
      if (isLeadsSql(sql)) {
        counts.pool += 1;
        if (opts.failPoolLeads) throw new Error('pool down');
      }
      return orig(sql, params);
    };
  }

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(SECRET);
  const guard = requireTenant(tenantRepo);
  app.use('/api/admin', auth, guard, createAdminRoutes(
    userRepo, tenantRepo, conversationRepo, usageRepo,
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db),
    new ApiKeyRepository(db), new AnalyticsRepository(db), subRepo,
    messageRepo, leadRepo, new HandoffRequestRepository(db),
    undefined,
    {
      primaryDb: db,
      // Partial pool: get twin only (role read works, lead seam must
      // fall back sync — searchLeadsAsync needs get AND query).
      asyncDb: opts.partialPool
        ? ({ get: (asyncDb as any).get } as any)
        : opts.asyncPool || opts.failPoolLeads ? asyncDb : undefined,
    },
  ));
  return { app, token, counts };
}

describe('sup1232 admin lead reads ride the async pool', () => {
  it('GET /leads plain: pool reads, zero sync, tenant-scoped total + qualifiedTotal', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, '/api/admin/leads?limit=200&page=1', h.token);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.qualifiedTotal).toBe(2);
    expect(res.body.leads).toHaveLength(3);
    expect(res.body.leads.map((l: any) => l.email)).not.toContain(
      expect.stringContaining('other-'));
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET /leads?stage=contacted: CRM scan on pool, zero sync, matched total', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, '/api/admin/leads?stage=contacted&limit=50&page=1', h.token);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leads).toHaveLength(1);
    expect(res.body.truncated).toBe(false);
    expect(res.body.qualifiedTotal).toBe(2);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('GET /followups: 50k scan on pool, zero sync, queue excludes disqualified', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, '/api/admin/followups?limit=50&page=1', h.token);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.followups).toHaveLength(2);
    expect(res.body.truncated).toBe(false);
    expect(h.counts.sync).toBe(0);
    expect(h.counts.pool).toBeGreaterThan(0);
  });

  it('pool failure: 500 on both routes, no sync retry', async () => {
    const h = buildHarness({ failPoolLeads: true });
    const leads = await call(h.app, '/api/admin/leads', h.token);
    expect(leads.status).toBe(500);
    const followups = await call(h.app, '/api/admin/followups', h.token);
    expect(followups.status).toBe(500);
    expect(h.counts.sync).toBe(0);
  });

  it('no pool: exact sync fallback, same results', async () => {
    const h = buildHarness();
    const leads = await call(h.app, '/api/admin/leads?stage=contacted', h.token);
    expect(leads.status).toBe(200);
    expect(leads.body.total).toBe(1);
    expect(leads.body.qualifiedTotal).toBe(2);
    const followups = await call(h.app, '/api/admin/followups', h.token);
    expect(followups.status).toBe(200);
    expect(followups.body.total).toBe(2);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });

  it('partial pool (get only): sync fallback, same results', async () => {
    const h = buildHarness({ partialPool: true });
    const leads = await call(h.app, '/api/admin/leads', h.token);
    expect(leads.status).toBe(200);
    expect(leads.body.total).toBe(3);
    expect(leads.body.qualifiedTotal).toBe(2);
    const followups = await call(h.app, '/api/admin/followups', h.token);
    expect(followups.status).toBe(200);
    expect(followups.body.total).toBe(2);
    expect(h.counts.sync).toBeGreaterThan(0);
    expect(h.counts.pool).toBe(0);
  });
});
