/**
 * Security85 (sup1032 Team6): GET /autopilot/sla lead candidate
 * narrowing — ONE consumer of the copilot/autopilot loadEntries
 * scan, narrowed DB-side; every other consumer keeps the full
 * scan unchanged.
 *
 * security84 put every loadEntries route on the shared heavy-scan
 * budget, which bounds how often the burn happens but not the
 * burn itself: loadEntries pages the newest 50,000 leads WITH
 * metadata and JSON-parses every row in JS. The /sla consumer
 * discards the lead list entirely — computeSla reads only
 * leadScore off the lead attached to each scanned conversation
 * (attachment by conversation_id, else session_id). A tenant
 * with 50k cold leads therefore made every SLA read transfer +
 * parse 50k metadata blobs to attach scores to at most 5k
 * conversations, stalling the single process for other tenants.
 *
 * Fix shape pinned here (security83 class): candidate narrowing
 * inside the DB for /sla only, NOT a budget change (the
 * security84 claim stays, so the shared bound is unchanged).
 * Only leads that can attach to a scanned conversation cross
 * into JS — conversation_id IN scanned ids OR session_id IN
 * scanned sessions — drawn only from the same newest-50k lead
 * window the full scan read, so attachment, the oldest-matching
 * -lead winner (map overwrite over newest-first paging), scan
 * scanned/total/truncated and every SLA row stay byte-identical.
 * A matching lead older than the window still does not attach
 * and truncated still says so. Overview (and plan/ROI/channels/
 * queue) keep the full lead scan: they read the lead list.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';

const SECRET = 'security85-test-secret';
const DAY = 86_400_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tokenBig = '';
let conv1 = '';
let conv2 = '';
let conv3 = '';
let convBigOld = '';
let convBigNew = '';
const stats = { leadRows: 0, metadataChars: 0 };

function countingDb() {
  return {
    dialect: db.dialect,
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...p),
        run: (...p: unknown[]) => stmt.run(...p),
        all: (...p: unknown[]) => {
          const rows = stmt.all(...p);
          if (sql.includes('FROM leads')) {
            stats.leadRows += rows.length;
            for (const r of rows) {
              if (typeof r?.metadata === 'string') stats.metadataChars += r.metadata.length;
            }
          }
          return rows;
        },
      };
    },
  };
}

async function request(path: string, tok: string) {
  const res = await fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${tok}` },
  });
  return { status: res.status, body: await res.json() as any };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(countingDb() as any);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security85.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec85 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const other = mkTenant('other');
  const big = mkTenant('big');
  tokenA = a.token;
  tokenBig = big.token;

  const insertLead = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'unqualified', ?, 'low', 'chat', ?, ?, ?)`,
  );
  const lead = (
    tenantId: string, id: string, sessionId: string,
    conversationId: string | null, score: number, createdMs: number,
    metadata = '{}',
  ) => insertLead.run(
    id, tenantId, sessionId, conversationId, `${id}@example.com`, id,
    score, metadata, iso(createdMs), iso(createdMs),
  );
  const conv = (tenantId: string, sessionId: string, startedMs: number) => {
    const c = conversationRepo.create(tenantId, sessionId);
    db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?')
      .run(iso(startedMs), c.id);
    const msg = messageRepo.create({
      conversationId: c.id, tenantId, role: 'user',
      content: 'still waiting', sequenceNumber: 1,
    });
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(iso(startedMs), msg.id);
    return c.id;
  };

  // Tenant A conversations (all visitor-waiting).
  conv1 = conv(a.tenantId, 'sess-a-1', now - 2 * 60 * 60 * 1000);
  conv2 = conv(a.tenantId, 'sess-a-2', now - 60 * 60 * 1000);
  conv3 = conv(a.tenantId, 'sess-a-3', now - 30 * 60 * 1000);
  // conv1: two leads on its session — the full scan's map
  // overwrite over newest-first paging attaches the OLDEST (11),
  // not the newest (99). Narrowing must keep that winner.
  lead(a.tenantId, 'lead-a1-old', 'sess-a-1', null, 11, now - 10 * DAY);
  lead(a.tenantId, 'lead-a1-new', 'sess-a-1', null, 99, now - 1 * DAY);
  // conv2: conversation_id match (22) beats session match (33).
  lead(a.tenantId, 'lead-a2-conv', 'sess-elsewhere', conv2, 22, now - 9 * DAY);
  lead(a.tenantId, 'lead-a2-sess', 'sess-a-2', null, 33, now - 8 * DAY);
  // conv3: no lead at all. Cross-tenant same-session lead (77)
  // must never attach to tenant A.
  lead(other.tenantId, 'lead-other-1', 'sess-a-1', null, 77, now - 12 * DAY);
  // 3000 cold leads with fat metadata: never attachable.
  const fat = JSON.stringify({ notes: 'x'.repeat(2000) });
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    lead(a.tenantId, `lead-cold-${i}`, `sess-cold-${i}`, null, 5, now - i * 1000, fat);
  }
  db.exec('COMMIT');

  // Big tenant: past the newest-50k lead window. The matching
  // lead for convBigOld is the oldest row (outside the window:
  // must stay unattached + truncated, exactly as the full scan);
  // convBigNew's lead is the newest row (inside: attaches).
  convBigOld = conv(big.tenantId, 'sess-big-old', now - 3 * 60 * 60 * 1000);
  convBigNew = conv(big.tenantId, 'sess-big-new', now - 2 * 60 * 60 * 1000);
  lead(big.tenantId, 'lead-big-old', 'sess-big-old', null, 44, now - 90 * DAY);
  db.exec('BEGIN');
  for (let i = 0; i < 50_001; i += 1) {
    lead(big.tenantId, `lead-big-cold-${i}`, `sess-big-cold-${i}`, null, 5, now - 80 * DAY + i * 1000);
  }
  db.exec('COMMIT');
  lead(big.tenantId, 'lead-big-new', 'sess-big-new', null, 55, now);

  app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo),
    createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => {
  try { server?.close(); } catch { /* already closed */ }
  try { db.close(); } catch { /* already closed */ }
});

describe('security85 — /sla lead candidate narrowing', () => {
  it('exact SLA rows/scan, only attachable leads cross into JS', async () => {
    stats.leadRows = 0;
    stats.metadataChars = 0;
    const res = await request('/api/autopilot/sla', tokenA);
    expect(res.status).toBe(200);
    const byConv = new Map(res.body.rows.map((r: any) => [r.conversationId, r]));
    expect(byConv.get(conv1)?.leadScore).toBe(11);
    expect(byConv.get(conv2)?.leadScore).toBe(22);
    expect(byConv.get(conv3)?.leadScore).toBeNull();
    expect(res.body.summary.total).toBe(3);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3, totalConversations: 3,
      scannedLeads: 3004, totalLeads: 3004,
      conversationsTruncated: false, leadsTruncated: false, truncated: false,
    });
    // The narrowing itself: 4 attachable leads, not 3004 rows of
    // fat metadata.
    expect(stats.leadRows).toBeLessThanOrEqual(4);
    expect(stats.metadataChars).toBeLessThan(1000);
  });

  it('overview keeps the full lead scan and agrees on leadScore', async () => {
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({ scannedLeads: 3004, totalLeads: 3004, truncated: false });
    const byConv = new Map(res.body.sla.rows.map((r: any) => [r.conversationId, r]));
    expect(byConv.get(conv1)?.leadScore).toBe(11);
    expect(byConv.get(conv2)?.leadScore).toBe(22);
    expect(byConv.get(conv3)?.leadScore).toBeNull();
  });

  it('past the 50k window: outside lead stays unattached, truncated honest, rows still narrow', async () => {
    stats.leadRows = 0;
    const res = await request('/api/autopilot/sla', tokenBig);
    expect(res.status).toBe(200);
    const byConv = new Map(res.body.rows.map((r: any) => [r.conversationId, r]));
    expect(byConv.get(convBigOld)?.leadScore).toBeNull();
    expect(byConv.get(convBigNew)?.leadScore).toBe(55);
    expect(res.body.truncated).toBe(true);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 2, totalConversations: 2,
      scannedLeads: 50_000, totalLeads: 50_003,
      conversationsTruncated: false, leadsTruncated: true, truncated: true,
    });
    expect(stats.leadRows).toBeLessThanOrEqual(2);
  });
});
