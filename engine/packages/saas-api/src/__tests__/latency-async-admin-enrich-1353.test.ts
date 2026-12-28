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

// Hunt 1353 (LATENCY): lat1232 moved admin lead/followup scans to the
// pool and named the residual — enrichLeadsBatched (conversation
// findByIds + findBySessions + message listByConversations, up to
// 200 leads x 500 messages a page) and kindOf (sync
// resolveTenantBusinessKind; on /followups it ran once PER lead, up
// to 200 sync bridge reads) still froze the event loop on the
// Atomics.wait bridge even though prod wires asyncDb via
// knowledgeDeps and resolveTenantBusinessKindAsync exists since
// lat0232. No async twins existed for the three batch reads.
//
// Fix shape: exact async twins in saas-core (findByIdsAsync,
// findBySessionsAsync, listByConversationsAsync — same SQL, caps,
// mapRow, tenant clause), one awaited seam in routes/admin.ts:
// pool only when asyncDb get+query AND all three twins exist,
// exact sync fallback otherwise (partial pool included), kind
// resolved once per request on the same seam. Enrich pool error
// lands in the handler catch (500), never a sync retry; kind pool
// failure keeps the twin's honest-'unknown' verdict (leads.ts
// precedent). Shapes unchanged; cross-tenant linked conversation
// still never leaks transcript or id.
//
// Proof style: real repos on in-memory SQLite, counting wrappers on
// the sync batch reads + sync onboarding prepare, and on asyncDb
// conversations/messages/onboarding SQL.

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
  failPoolEnrich?: boolean;
} = {}) {
  seq += 1;
  const SECRET = `lat1353-secret-${seq}`;
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const usageRepo = new UsageRepository(db);
  const subRepo = new SubscriptionRepository(db);

  const owner = userRepo.create({ email: `lat1353-${seq}@test.example`, password: 'password123', name: 'Owner' });
  const tenantId = tenantRepo.create({ name: `Lat1353-${seq}`, ownerId: owner.id }).id;
  const otherTenantId = tenantRepo.create({ name: `Lat1353Other-${seq}`, ownerId: owner.id }).id;
  const token = jwt.sign(
    { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
    SECRET, { expiresIn: '1h' },
  );
  db.prepare(
    'INSERT INTO onboarding_progress (tenant_id, business_type, started_at, updated_at) VALUES (?, ?, ?, ?)',
  ).run(tenantId, 'dental clinic', new Date().toISOString(), new Date().toISOString());

  const conv = conversationRepo.create(tenantId, `sess-1353-${seq}-own`);
  messageRepo.create({
    conversationId: conv.id, tenantId, role: 'user',
    content: 'I want to book an appointment', sequenceNumber: 1,
  } as any);
  messageRepo.create({
    conversationId: conv.id, tenantId, role: 'assistant',
    content: 'Sure, what day suits you?', sequenceNumber: 2,
  } as any);
  const foreignConv = conversationRepo.create(otherTenantId, `sess-1353-${seq}-foreign`);
  messageRepo.create({
    conversationId: foreignConv.id, otherTenantId, tenantId: otherTenantId, role: 'user',
    content: 'foreign secret transcript', sequenceNumber: 1,
  } as any);

  const mk = (key: string, status: string, extra: Record<string, unknown> = {}) =>
    leadRepo.create({
      tenantId, sessionId: `sess-1353-${seq}-${key}`, email: `${key}-${seq}@example.com`,
      name: key, qualificationStatus: status, leadScore: 50, buyingIntent: 'medium',
      source: 'chat', metadata: {}, ...extra,
    } as any);
  // Linked to own conversation (session matches too).
  mk('own', 'sales_qualified', { sessionId: conv.sessionId, conversationId: conv.id });
  // Planted cross-tenant link: must not leak foreign transcript/id.
  mk('planted', 'marketing_qualified', { conversationId: foreignConv.id });
  mk('disqualified', 'disqualified');

  const counts = { syncEnrich: 0, syncKind: 0, poolEnrich: 0, poolKind: 0 };
  for (const m of ['findByIds', 'findBySessions'] as const) {
    const orig = (conversationRepo as any)[m].bind(conversationRepo);
    (conversationRepo as any)[m] = (...args: any[]) => { counts.syncEnrich += 1; return orig(...args); };
  }
  const origList = (messageRepo as any).listByConversations.bind(messageRepo);
  (messageRepo as any).listByConversations = (...args: any[]) => { counts.syncEnrich += 1; return origList(...args); };
  const origPrepare = (db as any).prepare.bind(db);
  (db as any).prepare = (sql: string) => {
    if (typeof sql === 'string' && /onboarding_progress/.test(sql)) counts.syncKind += 1;
    return origPrepare(sql);
  };

  const asyncDb = new AsyncSqliteDatabase(db as any);
  const isEnrichSql = (sql: unknown) => typeof sql === 'string'
    && (/\bconversations\b/.test(sql) || /\bmessages\b/.test(sql));
  const isKindSql = (sql: unknown) => typeof sql === 'string' && /onboarding_progress/.test(sql);
  for (const m of ['get', 'query', 'run'] as const) {
    const orig = (asyncDb as any)[m].bind(asyncDb);
    (asyncDb as any)[m] = async (sql: string, params?: unknown[]) => {
      if (isEnrichSql(sql)) {
        counts.poolEnrich += 1;
        if (opts.failPoolEnrich) throw new Error('pool down');
      }
      if (isKindSql(sql)) counts.poolKind += 1;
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
      asyncDb: opts.partialPool
        ? ({ get: (asyncDb as any).get } as any)
        : opts.asyncPool || opts.failPoolEnrich ? asyncDb : undefined,
    },
  ));
  return { app, token, counts, conv, foreignConv };
}

describe('hunt1353 admin lead enrichment rides the async pool', () => {
  it('GET /leads: pool enrich+kind, zero sync, shape + cross-tenant link safe', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, '/api/admin/leads?limit=200&page=1', h.token);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.qualifiedTotal).toBe(2);
    const own = res.body.leads.find((l: any) => l.email?.startsWith('own-'));
    expect(own.sessionId).toBe(h.conv.id);
    expect(own.turnCount).toBeGreaterThan(0);
    const planted = res.body.leads.find((l: any) => l.email?.startsWith('planted-'));
    expect(planted.sessionId).not.toBe(h.foreignConv.id);
    expect(JSON.stringify(planted)).not.toContain('foreign secret');
    expect(h.counts.syncEnrich).toBe(0);
    // AsyncSqlite rides db.prepare underneath: sync kind reads = total - pool.
    expect(h.counts.syncKind - h.counts.poolKind).toBe(0);
    expect(h.counts.poolEnrich).toBeGreaterThan(0);
    expect(h.counts.poolKind).toBe(1);
  });

  it('GET /followups: pool enrich, kind resolved once (not per lead), zero sync', async () => {
    const h = buildHarness({ asyncPool: true });
    const res = await call(h.app, '/api/admin/followups?limit=50&page=1', h.token);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.followups).toHaveLength(2);
    expect(h.counts.syncEnrich).toBe(0);
    // AsyncSqlite rides db.prepare underneath: sync kind reads = total - pool.
    expect(h.counts.syncKind - h.counts.poolKind).toBe(0);
    expect(h.counts.poolEnrich).toBeGreaterThan(0);
    expect(h.counts.poolKind).toBe(1);
  });

  it('pool enrich failure: 500 on both routes, no sync retry', async () => {
    const h = buildHarness({ failPoolEnrich: true });
    const leads = await call(h.app, '/api/admin/leads', h.token);
    expect(leads.status).toBe(500);
    const followups = await call(h.app, '/api/admin/followups', h.token);
    expect(followups.status).toBe(500);
    expect(h.counts.syncEnrich).toBe(0);
    // AsyncSqlite rides db.prepare underneath: sync kind reads = total - pool.
    expect(h.counts.syncKind - h.counts.poolKind).toBe(0);
  });

  it('no pool: exact sync fallback, same results', async () => {
    const h = buildHarness();
    const leads = await call(h.app, '/api/admin/leads?limit=200&page=1', h.token);
    expect(leads.status).toBe(200);
    expect(leads.body.total).toBe(3);
    const own = leads.body.leads.find((l: any) => l.email?.startsWith('own-'));
    expect(own.sessionId).toBe(h.conv.id);
    expect(own.turnCount).toBeGreaterThan(0);
    const followups = await call(h.app, '/api/admin/followups?limit=50&page=1', h.token);
    expect(followups.status).toBe(200);
    expect(followups.body.total).toBe(2);
    expect(h.counts.syncEnrich).toBeGreaterThan(0);
    expect(h.counts.poolEnrich).toBe(0);
    expect(h.counts.poolKind).toBe(0);
  });

  it('partial pool (get only): sync fallback, same results', async () => {
    const h = buildHarness({ partialPool: true });
    const leads = await call(h.app, '/api/admin/leads?limit=200&page=1', h.token);
    expect(leads.status).toBe(200);
    expect(leads.body.total).toBe(3);
    const followups = await call(h.app, '/api/admin/followups?limit=50&page=1', h.token);
    expect(followups.status).toBe(200);
    expect(followups.body.total).toBe(2);
    expect(h.counts.syncEnrich).toBeGreaterThan(0);
    expect(h.counts.poolEnrich).toBe(0);
  });
});
