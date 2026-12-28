import { describe, it, expect } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, AsyncSqliteDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes, runDueAutopilotForTenant } from '../routes/copilot-autopilot';

// Hunt 1553 LATENCY: copilot/autopilot loadEntries is the residual named
// by hunt1153 + sup1432 — overview/SLA/channels/plan/run/ROI and the
// hourly scheduler tick page up to 5,000 conversations (10 pages) +
// 50,000 leads (50 pages) + batched message summaries/full loads, all
// sync on the Atomics.wait bridge, though prod wires asyncDb into
// autopilotDeps (only the role gates used it). Every hub load and every
// scheduler tick froze widget visitors behind the paging.
//
// Fix shape: exact async twins in saas-core (conversation
// listByTenant/listPeriodInWindow, message summarizeByConversations,
// lead findByTenant/findCandidatesForConversations/channelLeadSummary/
// roiLeadSummary; listByConversationsAsync exists since hunt1353) and
// loadEntries/loadRoiEntries/planFollowupsNarrowed/queueDueFollowups
// ride the pool only when it is complete (asyncDb get+query AND every
// twin), exact sync arms otherwise (partial pool included). Pool error
// -> handler 500 / scheduler per-tenant catch, never a sync retry,
// never a partial scan. Scan bounds, truncated flags, shapes and
// tenant isolation unchanged. Residuals not claimed: config/settings
// reads, mergeLeadMetadata queue writes, widget-config get, kindOf,
// listTenantIds, copilot draft read.

const SECRET = 'lat1553-test-secret';
const DAY = 86_400_000;

const SYNC_SCAN_METHODS: Array<[string, string]> = [
  ['conversationRepo', 'listByTenant'],
  ['conversationRepo', 'listPeriodInWindow'],
  ['leadRepo', 'findByTenant'],
  ['leadRepo', 'findCandidatesForConversations'],
  ['leadRepo', 'channelLeadSummary'],
  ['leadRepo', 'roiLeadSummary'],
  ['messageRepo', 'summarizeByConversations'],
  ['messageRepo', 'listByConversations'],
];

function buildWorld(opts: { pool?: 'async' | 'none' | 'partial' | 'fail' } = {}) {
  const db: any = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);

  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const mkTenant = (key: string) => {
    const owner = userRepo.create({ email: `${key}@test.example`, password: 'password123', name: key });
    const tenantId = tenantRepo.create({ name: key, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: key, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { owner, tenantId, token };
  };
  const a = mkTenant('lat1553a');
  const b = mkTenant('lat1553b');

  // Tenant A: one breached conversation (visitor waiting 2h) with a due
  // follow-up lead attached, plus fresh rows. Tenant B: lookalike rows
  // that must never surface in A's scans.
  const mkLead = (tenantId: string, key: string, createdMs: number, overrides: Record<string, unknown> = {}) => {
    const lead = leadRepo.create({
      tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
      qualificationStatus: 'marketing_qualified', leadScore: 10, buyingIntent: 'low',
      source: 'chat', metadata: {}, ...overrides,
    } as any);
    db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(iso(createdMs), iso(createdMs), lead.id);
    return lead;
  };
  const dueLead = mkLead(a.tenantId, 'a-due', now - 60 * DAY, {
    sessionId: 'sess-a-breached',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
    metadata: { consent: true },
  });
  mkLead(a.tenantId, 'a-fresh', now - 1000);
  const bLead = mkLead(b.tenantId, 'b-due', now - 60 * DAY, {
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
    metadata: { consent: true },
  });

  const breached = conversationRepo.create(a.tenantId, 'sess-a-breached');
  const msg = messageRepo.create({
    conversationId: breached.id, tenantId: a.tenantId, role: 'user',
    content: 'still waiting', sequenceNumber: 1,
  });
  db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?').run(iso(now - 2 * 60 * 60 * 1000), breached.id);
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(iso(now - 2 * 60 * 60 * 1000), msg.id);
  conversationRepo.create(a.tenantId, 'sess-a-fresh');
  conversationRepo.create(b.tenantId, 'sess-b-1');

  // Enable follow-up auto-queue for the scheduler test.
  const tenant = tenantRepo.findById(a.tenantId) as any;
  tenantRepo.update(a.tenantId, {
    settings: {
      ...(tenant.settings || {}),
      autopilot: {
        followup: { enabled: true, autoQueue: true },
        roi: { enabled: false, recipients: [] },
      },
    },
  } as any);

  const repos: Record<string, any> = { conversationRepo, leadRepo, messageRepo };
  const syncCounts: Record<string, number> = {};
  for (const [repo, method] of SYNC_SCAN_METHODS) {
    const orig = repos[repo][method].bind(repos[repo]);
    syncCounts[`${repo}.${method}`] = 0;
    repos[repo][method] = (...args: any[]) => {
      syncCounts[`${repo}.${method}`] += 1;
      return orig(...args);
    };
  }
  const syncTotal = () => Object.values(syncCounts).reduce((s, n) => s + n, 0);

  let asyncDb: any;
  const poolCalls = { get: 0, query: 0 };
  if (opts.pool === 'async' || opts.pool === 'fail') {
    asyncDb = new AsyncSqliteDatabase(db);
    for (const m of ['get', 'query'] as const) {
      const orig = asyncDb[m].bind(asyncDb);
      asyncDb[m] = async (sql: string, params?: unknown[]) => {
        poolCalls[m] += 1;
        // Fail only scan SQL: the role gates ride the same pool and
        // fail closed upstream, which would mask the scan seam.
        if (opts.pool === 'fail' && /FROM (conversations|leads|messages)\b/.test(sql)) {
          throw new Error('pool down');
        }
        return orig(sql, params);
      };
    }
  } else if (opts.pool === 'partial') {
    // Complete-looking pool, one twin missing: exact sync fallback.
    asyncDb = new AsyncSqliteDatabase(db);
    (conversationRepo as any).listByTenantAsync = undefined;
  }

  const deps: any = {
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
    db, userRepo, asyncDb,
  };
  const app = express();
  app.use(express.json());
  // Auth/tenant stay sync in the harness so a failing/partial scan pool
  // is exercised at the scan seam itself, not masked by a 503 upstream.
  app.use('/api/autopilot', authMiddleware(SECRET, userRepo), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
  // Global error shape stand-in: a sync throw in a handler lands here.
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

  return { db, deps, a, b, dueLead, bLead, breached, syncCounts, syncTotal, poolCalls, request };
}

describe('autopilot loadEntries rides async pool (hunt1553)', () => {
  it('overview: pool scan, zero sync scan calls, exact scan + breached row, tenant isolation', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('GET', '/api/autopilot/overview', w.a.token);
    expect(res.status).toBe(200);
    expect(w.syncTotal()).toBe(0);
    expect(w.poolCalls.query + w.poolCalls.get).toBeGreaterThan(0);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 2, totalConversations: 2,
      scannedLeads: 2, totalLeads: 2, truncated: false,
    });
    expect(JSON.stringify(res.body)).not.toContain(w.bLead.id);
    expect(res.body.sla.rows.some((r: any) => r.conversationId === w.breached.id)).toBe(true);
  });

  it('sla + channels + plan: pool scan, zero sync scan calls', async () => {
    const w = buildWorld({ pool: 'async' });
    for (const path of ['/api/autopilot/sla', '/api/autopilot/channels', '/api/autopilot/followups/plan']) {
      const res = await w.request('GET', path, w.a.token);
      expect(res.status, path).toBe(200);
      expect(res.body.scan.totalConversations, path).toBe(2);
    }
    expect(w.syncTotal()).toBe(0);
  });

  it('roi report: pool scan (period window + summaries), zero sync scan calls', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('GET', '/api/autopilot/reports/roi', w.a.token);
    expect(res.status).toBe(200);
    expect(res.body.scan.totalLeads).toBe(2);
    expect(w.syncTotal()).toBe(0);
  });

  it('followups/run queue: pool scan queues the due lead, zero sync scan calls', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('POST', '/api/autopilot/followups/run', w.a.token, { mode: 'queue' });
    expect(res.status).toBe(200);
    expect(res.body.queued.map((q: any) => q.leadId)).toContain(w.dueLead.id);
    expect(res.body.queued.map((q: any) => q.leadId)).not.toContain(w.bLead.id);
    expect(w.syncTotal()).toBe(0);
  });

  it('scheduler tick: pool scan queues due follow-ups, zero sync scan calls', async () => {
    const w = buildWorld({ pool: 'async' });
    const result: any = await runDueAutopilotForTenant(w.deps, w.a.tenantId);
    expect(result.followupsQueued).toBe(1);
    expect(w.syncTotal()).toBe(0);
  });

  it('no pool: exact sync fallback, same scan shape', async () => {
    const w = buildWorld({ pool: 'none' });
    const res = await w.request('GET', '/api/autopilot/overview', w.a.token);
    expect(res.status).toBe(200);
    expect(w.syncTotal()).toBeGreaterThan(0);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 2, totalConversations: 2,
      scannedLeads: 2, totalLeads: 2, truncated: false,
    });
  });

  it('partial pool: exact sync fallback, no pool scan', async () => {
    const w = buildWorld({ pool: 'partial' });
    const res = await w.request('GET', '/api/autopilot/sla', w.a.token);
    expect(res.status).toBe(200);
    expect(w.syncTotal()).toBeGreaterThan(0);
    expect(res.body.scan.totalConversations).toBe(2);
  });

  it('pool error: 500 on overview + sla, never a sync retry', async () => {
    const w = buildWorld({ pool: 'fail' });
    // The scan must not fall back to sync paging on a pool error.
    const overview = await w.request('GET', '/api/autopilot/overview', w.a.token);
    expect(overview.status).toBe(500);
    const sla = await w.request('GET', '/api/autopilot/sla', w.a.token);
    expect(sla.status).toBe(500);
    expect(w.syncTotal()).toBe(0);
  });
});
