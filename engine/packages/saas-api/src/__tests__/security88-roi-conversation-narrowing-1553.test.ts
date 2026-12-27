/**
 * Security88 (hunt1553 Team6): ROI conversation period-window
 * narrowing — the conversation twin of security87's lead
 * narrowing. The ROI consumers of loadEntries (GET /reports/roi,
 * dry-run, scheduled/manual send) narrow DB-side; overview /
 * plan / queue / SLA / channels keep the full scan (they read
 * waiting/inbox/follow-up state over every scanned row, so a
 * period window would change their output).
 *
 * security84 budgeted every loadEntries route; security85
 * candidate-narrowed /sla leads, security86 /channels leads,
 * security87 ROI leads. The conversation side was still whole:
 * buildRoiReport filters entries to conversations started in
 * the period FIRST and reads nothing outside it (count,
 * handoffs, channel split, SLA summary over period entries),
 * yet every ROI read paged the newest 5,000 conversations and
 * batch-loaded up to 500 messages for each — even for a 7-day
 * report on a tenant whose conversations are all cold.
 *
 * Fix shape pinned here (security83/85/86/87 class): the ROI
 * consumers read only period-started conversations drawn from
 * the SAME newest-5,000 window the paged scan read (window
 * join, started_at >= the report's exact cutoff; started_at
 * is written as ISO text by the only insert path, so the
 * string cutoff is the JS Date cutoff buildRoiReport applies
 * again exact). Scan scanned/total/truncated and every report
 * field stay byte-identical; a conversation older than the
 * window counts for nothing, exactly as the full scan.
 * Overview keeps the full scan and must agree on the ROI
 * report.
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

const SECRET = 'security88-test-secret';
const DAY = 86_400_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tokenBig = '';
let tenantA = '';
const stats = { convRows: 0, msgRows: 0, msgChars: 0 };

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
          if (sql.includes('FROM conversations')) stats.convRows += rows.length;
          if (sql.includes('FROM messages')) {
            stats.msgRows += rows.length;
            for (const r of rows) {
              if (typeof r?.content === 'string') stats.msgChars += r.content.length;
            }
          }
          return rows;
        },
      };
    },
  };
}

async function request(path: string, tok: string, init?: RequestInit) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
  });
  return { status: res.status, body: await res.json() as any };
}
const stripTime = (r: any) => ({ ...r, generatedAt: 'T' });
const resetStats = () => { stats.convRows = 0; stats.msgRows = 0; stats.msgChars = 0; };

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(countingDb() as any);
  const messageRepo = new MessageRepository(countingDb() as any);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security88.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec88 ${label}`, ownerId: owner.id }).id;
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
  tenantA = a.tenantId;

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, takeover_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const conv = (
    tenantId: string, id: string, sessionId: string, startedMs: number,
    msgs: Array<{ role: string; atMs: number; content?: string }> = [],
    sessionState = 'ai_managed',
  ) => {
    insertConv.run(id, tenantId, sessionId, iso(startedMs), sessionState,
      sessionState === 'human_takeover' ? iso(startedMs) : null);
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, tenantId, m.role, m.content || 'hello', i + 1, iso(m.atMs),
    ));
  };

  // Period = 7 days. A period conversations (3):
  //  web answered in 30m; whatsapp waiting since 2d (breached);
  //  web human_takeover answered in 5m (handoff).
  conv(a.tenantId, 'conv-a-web', 'sess-a-web', now - 1 * DAY, [
    { role: 'user', atMs: now - 1 * DAY },
    { role: 'assistant', atMs: now - 1 * DAY + 30 * 60_000 },
  ]);
  conv(a.tenantId, 'conv-a-wa', 'whatsapp:+100', now - 2 * DAY, [
    { role: 'user', atMs: now - 2 * DAY },
  ]);
  conv(a.tenantId, 'conv-a-takeover', 'sess-a-takeover', now - 3 * DAY, [
    { role: 'user', atMs: now - 3 * DAY },
    { role: 'assistant', atMs: now - 3 * DAY + 5 * 60_000 },
  ], 'human_takeover');
  // Pre-period: would breach + hand off if wrongly counted.
  conv(a.tenantId, 'conv-a-old', 'sess-a-old', now - 30 * DAY, [
    { role: 'user', atMs: now - 30 * DAY },
  ], 'human_takeover');
  // Cross-tenant period conversation: never counts for A.
  conv(other.tenantId, 'conv-other', 'sess-other', now - 1 * DAY, [
    { role: 'user', atMs: now - 1 * DAY },
  ], 'human_takeover');
  // 3000 cold conversations, each with one fat message.
  const fat = 'x'.repeat(2000);
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    conv(a.tenantId, `conv-cold-${i}`, `sess-cold-${i}`, now - 30 * DAY - i * 1000, [
      { role: 'user', atMs: now - 30 * DAY - i * 1000, content: fat },
    ]);
  }
  db.exec('COMMIT');
  // Two period leads (1 qualified) so lead fields are non-trivial.
  const insertLead = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 5, 'low', 'chat', '{}', ?, ?)`,
  );
  insertLead.run('lead-a1', a.tenantId, 'sess-a-web', 'conv-a-web',
    'a1@example.com', 'a1', 'sales_qualified', iso(now - 1 * DAY), iso(now - 1 * DAY));
  insertLead.run('lead-a2', a.tenantId, 'sess-a-wa', null,
    'a2@example.com', 'a2', 'unqualified', iso(now - 2 * DAY), iso(now - 2 * DAY));
  // A expectations (7d): conversations 3 (website 2, whatsapp 1),
  // handoffs 1, avgFirstResponse (30+5)/2 = 17.5, slaBreaches 1,
  // leads 2, qualified 1; scan 3004/3004 conversations, 2/2 leads.

  // Big tenant past the 5k window: 5005 period conversations, so
  // the window reads the newest 5000 and truncated stays honest.
  db.exec('BEGIN');
  for (let i = 0; i < 5005; i += 1) {
    conv(big.tenantId, `conv-big-${i}`, `sess-big-${i}`, now - 1 * DAY - i * 1000, [
      { role: 'user', atMs: now - 1 * DAY - i * 1000 },
    ]);
  }
  db.exec('COMMIT');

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

describe('security88 — ROI conversation period-window narrowing', () => {
  it('exact report/scan, only period conversations + their messages cross into JS', async () => {
    resetStats();
    const res = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      periodDays: 7, conversations: 3, leads: 2, qualifiedLeads: 1,
      handoffs: 1, avgFirstResponseMinutes: 17.5, slaBreaches: 1,
      truncated: false,
    });
    expect(res.body.report.channelBreakdown).toEqual([
      { channel: 'website', conversations: 2, leads: 2 },
      { channel: 'whatsapp', conversations: 1, leads: 0 },
    ]);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3004, totalConversations: 3004,
      scannedLeads: 2, totalLeads: 2,
      conversationsTruncated: false, leadsTruncated: false, truncated: false,
    });
    // The narrowing itself: 3 period conversations and their 5
    // messages, not 3004 conversations / 3005 fat messages.
    expect(stats.convRows).toBeLessThanOrEqual(8);
    expect(stats.msgRows).toBeLessThanOrEqual(8);
    expect(stats.msgChars).toBeLessThan(2000);
  });

  it('dry-run agrees and stays narrow', async () => {
    const roi = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    resetStats();
    const dry = await request('/api/autopilot/reports/run', tokenA, {
      method: 'POST', body: JSON.stringify({ dryRun: true }),
    });
    expect(dry.status).toBe(200);
    // Default config period is 7 days: same report as /reports/roi.
    expect(stripTime(dry.body.report)).toEqual(stripTime(roi.body.report));
    expect(dry.body.text).toContain('Conversations: 3');
    expect(stats.convRows).toBeLessThanOrEqual(8);
    expect(stats.msgRows).toBeLessThanOrEqual(8);
    expect(stats.msgChars).toBeLessThan(2000);
  });

  it('overview keeps the full conversation scan and agrees on the ROI report', async () => {
    const roi = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    resetStats();
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3004, totalConversations: 3004, truncated: false,
    });
    expect(stripTime(res.body.roi)).toEqual(stripTime(roi.body.report));
    // Overview panels read every scanned row: full scan retained.
    expect(stats.convRows).toBeGreaterThanOrEqual(3004);
  });

  it('past the 5k window: newest 5000 counted, truncated honest', async () => {
    const res = await request('/api/autopilot/reports/roi?periodDays=7', tokenBig);
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({ conversations: 5000, truncated: true });
    expect(res.body.text).toContain('Partial report');
    expect(res.body.truncated).toBe(true);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 5000, totalConversations: 5005,
      conversationsTruncated: true, truncated: true,
    });
  });

  it('repo window: exact cutoff boundary, window cap, tenant isolation', () => {
    const repo = new ConversationRepository(db) as any;
    expect(typeof repo.listPeriodInWindow).toBe('function');
    const cutoff = new Date(Date.now() - 7 * DAY).toISOString();
    // Boundary rows on a fresh tenant via direct inserts.
    const owner = new UserRepository(db).create({
      email: 'edge@security88.test', password: 'password123', name: 'edge',
    });
    const tenantId = new TenantRepository(db).create({ name: 'Sec88 edge', ownerId: owner.id }).id;
    const insertConv = db.prepare(
      `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state)
       VALUES (?, ?, ?, ?, 'active', 'ai_managed')`,
    );
    const cutoffMs = new Date(cutoff).getTime();
    insertConv.run('edge-at', tenantId, 'sess-edge-at', cutoff);
    insertConv.run('edge-before', tenantId, 'sess-edge-before',
      new Date(cutoffMs - 1).toISOString());
    insertConv.run('edge-after', tenantId, 'sess-edge-after',
      new Date(cutoffMs + 1).toISOString());
    // Same session ids under tenant A must not leak in.
    const out = repo.listPeriodInWindow(tenantId, 5000, cutoff);
    expect(out.total).toBe(3);
    expect(out.scanned).toBe(3);
    expect(out.conversations.map((c: any) => c.id).sort())
      .toEqual(['edge-after', 'edge-at']);
    // Window cap: newest 2 of A's 3004 are period rows; scanned
    // reports the window size, not the returned row count.
    const capped = repo.listPeriodInWindow(tenantA, 2, cutoff);
    expect(capped.total).toBe(3004);
    expect(capped.scanned).toBe(2);
    expect(capped.conversations).toHaveLength(2);
  });
});
