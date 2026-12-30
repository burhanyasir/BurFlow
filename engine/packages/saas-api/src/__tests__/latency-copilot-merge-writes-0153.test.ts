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

// Hunt 0153 LATENCY: copilot/autopilot lead-metadata merge writes are the
// residual named by lat1553 + lat1632. loadEntries (1553) and the reminder
// claim/outcome merges (1632) ride the async pool, but every copilot
// mergeLeadMetadata write still ran sync on the Atomics.wait bridge:
// queueDueFollowups once per due lead (hourly scheduler tick for every
// tenant + manual followups/run), approve claim + outcome, reject and
// opt-out. Each sync CAS is read + CAS update + re-read (up to 3 attempts),
// so a queue run with N due leads froze the event loop behind N bridge
// round-trips for concurrent visitor chats during a Neon stall, though
// prod wires asyncDb into autopilotDeps and mergeLeadMetadataAsync exists
// since lat1632.
//
// Fix shape: one merge helper in the route module — pool complete
// (asyncDb get+run AND leadRepo.mergeLeadMetadataAsync) rides the pool,
// otherwise the exact sync mergeLeadMetadata arm (partial pool included).
// Pool error propagates (handler 500 / scheduler per-tenant catch), never
// a sync retry, and a failed approve claim sends nothing. Consent, claim
// guards, statuses and tenant isolation unchanged. Residuals not claimed:
// loadLead/config/settings/widget-config sync reads.

const SECRET = 'lat0153-test-secret';
const DAY = 86_400_000;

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
  const a = mkTenant('lat0153a');
  const b = mkTenant('lat0153b');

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
  // Due follow-up lead (same shape lat1553 proved queues) + tenant B twin.
  const dueLead = mkLead(a.tenantId, 'a-due', now - 60 * DAY, {
    sessionId: 'sess-a-breached',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
    metadata: { consent: true },
  });
  const bLead = mkLead(b.tenantId, 'b-due', now - 60 * DAY, {
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
    metadata: { consent: true },
  });
  const queuedMeta = {
    consent: true,
    autopilot: {
      status: 'queued', channel: 'email', draft: 'Hi there', subject: 'Following up',
      pendingTouch: 1, lastQueuedAt: iso(now - DAY),
    },
  };
  const queuedLead = mkLead(a.tenantId, 'a-queued', now - 30 * DAY, { metadata: queuedMeta });
  const rejectLead = mkLead(a.tenantId, 'a-reject', now - 30 * DAY, { metadata: queuedMeta });
  const optOutLead = mkLead(a.tenantId, 'a-optout', now - 30 * DAY, { metadata: queuedMeta });

  const breached = conversationRepo.create(a.tenantId, 'sess-a-breached');
  const msg = messageRepo.create({
    conversationId: breached.id, tenantId: a.tenantId, role: 'user',
    content: 'still waiting', sequenceNumber: 1,
  });
  db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?').run(iso(now - 2 * 60 * 60 * 1000), breached.id);
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(iso(now - 2 * 60 * 60 * 1000), msg.id);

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
      // Pool present, merge twin missing: exact sync fallback.
      (leadRepo as any).mergeLeadMetadataAsync = undefined;
    }
  }

  const sentEmails: any[] = [];
  const deps: any = {
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
    db, userRepo, asyncDb,
    sendEmail: async (payload: any) => { sentEmails.push(payload); return true; },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET, userRepo), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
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
    db, deps, a, b, dueLead, bLead, queuedLead, rejectLead, optOutLead,
    sentEmails, request, metaOf, syncMerges: () => syncMerges,
  };
}

describe('copilot merge writes ride async pool (hunt0153)', () => {
  it('followups/run queue: pool merges, zero sync CAS, due lead queued, tenant B untouched', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('POST', '/api/autopilot/followups/run', w.a.token, { mode: 'queue' });
    expect(res.status).toBe(200);
    expect(res.body.queued.map((q: any) => q.leadId)).toContain(w.dueLead.id);
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.dueLead.id).autopilot.status).toBe('queued');
    expect(w.metaOf(w.bLead.id).autopilot).toBeUndefined();
    expect(w.sentEmails).toHaveLength(0);
  });

  it('scheduler runDue: pool merges, zero sync CAS, due lead queued', async () => {
    const w = buildWorld({ pool: 'async' });
    const result: any = await runDueAutopilotForTenant(w.deps, w.a.tenantId);
    expect(result.followupsQueued).toBeGreaterThanOrEqual(1);
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.dueLead.id).autopilot.status).toBe('queued');
  });

  it('approve: claim + outcome pool merges, zero sync CAS, sent exactly once', async () => {
    const w = buildWorld({ pool: 'async' });
    const res = await w.request('POST', `/api/autopilot/followups/${w.queuedLead.id}/approve`, w.a.token, {});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect(w.syncMerges()).toBe(0);
    expect(w.sentEmails).toHaveLength(1);
    const meta = w.metaOf(w.queuedLead.id);
    expect(meta.autopilot.status).toBe('sent');
    expect(meta.autopilot.touchCount).toBe(1);
    const again = await w.request('POST', `/api/autopilot/followups/${w.queuedLead.id}/approve`, w.a.token, {});
    expect(again.status).toBe(409);
    expect(w.sentEmails).toHaveLength(1);
  });

  it('reject + opt-out: pool merges, zero sync CAS, statuses exact', async () => {
    const w = buildWorld({ pool: 'async' });
    const rej = await w.request('POST', `/api/autopilot/followups/${w.rejectLead.id}/reject`, w.a.token, {});
    expect(rej.status).toBe(200);
    expect(rej.body.status).toBe('rejected');
    const opt = await w.request('POST', `/api/autopilot/followups/${w.optOutLead.id}/opt-out`, w.a.token, {});
    expect(opt.status).toBe(200);
    expect(opt.body.status).toBe('opted_out');
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.rejectLead.id).autopilot.status).toBe('rejected');
    expect(w.metaOf(w.optOutLead.id).optOut).toBe(true);
    expect(w.metaOf(w.optOutLead.id).autopilot.status).toBe('rejected');
  });

  it('no pool: exact sync fallback queues and rejects', async () => {
    const w = buildWorld({ pool: 'none' });
    const res = await w.request('POST', '/api/autopilot/followups/run', w.a.token, { mode: 'queue' });
    expect(res.status).toBe(200);
    expect(res.body.queued.map((q: any) => q.leadId)).toContain(w.dueLead.id);
    expect(w.syncMerges()).toBeGreaterThanOrEqual(1);
    expect(w.metaOf(w.dueLead.id).autopilot.status).toBe('queued');
    const rej = await w.request('POST', `/api/autopilot/followups/${w.rejectLead.id}/reject`, w.a.token, {});
    expect(rej.status).toBe(200);
    expect(w.metaOf(w.rejectLead.id).autopilot.status).toBe('rejected');
  });

  it('partial pool (merge twin missing): exact sync fallback, no pool write', async () => {
    const w = buildWorld({ pool: 'partial' });
    const rej = await w.request('POST', `/api/autopilot/followups/${w.rejectLead.id}/reject`, w.a.token, {});
    expect(rej.status).toBe(200);
    expect(w.syncMerges()).toBe(1);
    expect(w.metaOf(w.rejectLead.id).autopilot.status).toBe('rejected');
  });

  it('pool error on approve claim: 500, nothing sent, still queued, no sync retry', async () => {
    const w = buildWorld({ pool: 'fail' });
    const res = await w.request('POST', `/api/autopilot/followups/${w.queuedLead.id}/approve`, w.a.token, {});
    expect(res.status).toBe(500);
    expect(w.sentEmails).toHaveLength(0);
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.queuedLead.id).autopilot.status).toBe('queued');
  });

  it('pool error on reject: 500 (no hang), status unchanged, no sync retry', async () => {
    const w = buildWorld({ pool: 'fail' });
    const res = await w.request('POST', `/api/autopilot/followups/${w.rejectLead.id}/reject`, w.a.token, {});
    expect(res.status).toBe(500);
    expect(w.syncMerges()).toBe(0);
    expect(w.metaOf(w.rejectLead.id).autopilot.status).toBe('queued');
  });
});
