/**
 * Security90 (hunt1753 Team6): overview/SLA/channels/ROI
 * message-summary narrowing — the slice security89 left next.
 *
 * security84 budgeted every loadEntries route; security85/86/87
 * candidate-narrowed leads for /sla, /channels and ROI;
 * security88 period-narrowed ROI conversations; security89
 * candidate-narrowed plan/queue messages. Overview, /sla,
 * /channels and the ROI consumers still batch-loaded up to
 * 500 full messages (fat content included) for every one of
 * the newest 5,000 scanned conversations, yet they read only
 * summary facts per conversation: first-visitor time,
 * first-reply time (first non-visitor message at/after the
 * first visitor message, sequence order), last role,
 * last-visitor time + 140-char preview, max message time
 * (channel last activity), and — via computeSla inside the
 * ROI report — the same SLA facts. Overview's follow-up plan
 * reads messages only for due leads' reasons, which
 * security89's narrowed planner already loads exactly.
 *
 * So those consumers load one summary row per conversation
 * (same first-500 sequence window the batch load read,
 * tenant-scoped in both the conversation join and the
 * message rows) and overview plans through
 * planFollowupsNarrowed. SLA/hub/ROI/plan output stays
 * byte-identical for legitimate data; a planted cross-tenant
 * message row inside this tenant's conversation (which the
 * old unscoped batch load silently counted) never counts.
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

const SECRET = 'security90-test-secret';
const DAY = 86_400_000;
const MIN = 60_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tenantAId = '';
let tenantBId = '';
let messageRepo: any;
const stats = { fullRows: 0, summaryRows: 0, chars: 0 };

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
          // Message-table reads only; listByTenant's last_message
          // subquery rides the conversations query and is a
          // separate (conversation-side) burn, not this slice.
          const isFull = /^\s*SELECT \* FROM messages/.test(sql);
          const isSummary = sql.includes('message_summary');
          if (isFull || isSummary) {
            if (isFull) stats.fullRows += rows.length;
            if (isSummary) stats.summaryRows += rows.length;
            for (const r of rows) {
              if (typeof r?.content === 'string') stats.chars += r.content.length;
              if (typeof r?.last_visitor_preview === 'string') {
                stats.chars += r.last_visitor_preview.length;
              }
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
const resetStats = () => { stats.fullRows = 0; stats.summaryRows = 0; stats.chars = 0; };
const reasonsOf = (due: any[]) => Object.fromEntries(due.map((d) => [d.leadId, d.reason]));

const now0 = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const at = (minutesAgo: number) => iso(now0 - minutesAgo * MIN);

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(countingDb() as any);
  messageRepo = new MessageRepository(countingDb() as any);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security90.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec90 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const other = mkTenant('other');
  tokenA = a.token;
  tenantAId = a.tenantId;
  tenantBId = other.tenantId;

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const fat = 'x'.repeat(2000);
  type Msg = { role: string; content?: string; minutesAgo: number; tenantId?: string; seq?: number };
  const conv = (
    tenantId: string, id: string, sessionId: string, msgs: Msg[] = [],
    opts: { startedMinutesAgo?: number; status?: string; sessionState?: string; assignedAgentId?: string | null } = {},
  ) => {
    insertConv.run(
      id, tenantId, sessionId, at(opts.startedMinutesAgo ?? 1440),
      opts.status || 'active', opts.sessionState || 'ai_managed',
      opts.assignedAgentId ?? null,
    );
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, m.tenantId || tenantId, m.role,
      m.content || 'hello', m.seq ?? i + 1, at(m.minutesAgo),
    ));
  };

  // Breached: greeting before the visitor message must not count
  // as the first reply; planted cross-tenant assistant row at
  // seq 99 must never flip it to answered.
  conv(a.tenantId, 'conv-breached', 'sess-breached', [
    { role: 'assistant', content: 'hi there', minutesAgo: 130 },
    { role: 'user', content: 'B'.repeat(2000), minutesAgo: 120 },
    { role: 'assistant', content: fat, minutesAgo: 1, tenantId: other.tenantId, seq: 99 },
  ]);
  conv(a.tenantId, 'conv-answered', 'whatsapp:+61000000000', [
    { role: 'user', content: 'price?', minutesAgo: 60 },
    { role: 'assistant', minutesAgo: 50 },
    { role: 'user', content: 'thanks', minutesAgo: 40 },
    { role: 'assistant', minutesAgo: 30 },
  ], { sessionState: 'human_takeover' });
  conv(a.tenantId, 'conv-atrisk', 'sess-atrisk', [
    { role: 'user', content: 'still there?', minutesAgo: 12 },
  ]);
  conv(a.tenantId, 'conv-waiting', 'sess-waiting', [
    { role: 'user', content: 'hello?', minutesAgo: 5 },
  ]);
  conv(a.tenantId, 'conv-closed', 'sess-closed', [
    { role: 'user', minutesAgo: 90 },
    { role: 'assistant', minutesAgo: 80 },
  ], { status: 'ended', sessionState: 'closed' });
  conv(a.tenantId, 'conv-empty', 'sess-empty', []);
  // First-500 window: seq 501 is beyond it and must not move
  // last role / last visitor / preview / last activity.
  const windowMsgs: Msg[] = [
    { role: 'user', content: 'window first', minutesAgo: 300 },
    { role: 'assistant', minutesAgo: 290 },
  ];
  for (let seq = 3; seq <= 499; seq += 1) {
    windowMsgs.push({ role: 'assistant', minutesAgo: 290 - (seq - 2) * 0.1 });
  }
  windowMsgs.push({ role: 'user', content: 'W'.repeat(2000), minutesAgo: 200 });
  windowMsgs.push({ role: 'user', content: 'beyond window', minutesAgo: 1 });
  conv(a.tenantId, 'conv-window', 'sess-window', windowMsgs);
  // Due-lead conversations for the overview plan.
  conv(a.tenantId, 'conv-purchase', 'sess-purchase',
    Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant', minutesAgo: 40 - i,
    })));
  conv(a.tenantId, 'conv-eval11', 'sess-eval11',
    Array.from({ length: 11 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant', minutesAgo: 18 - i,
    })), { assignedAgentId: 'agent-1' });
  // Cross-tenant: same session id as A's purchase conversation.
  conv(other.tenantId, 'conv-other', 'sess-purchase',
    Array.from({ length: 20 }, () => ({ role: 'user', content: fat, minutesAgo: 3 })));
  // 3000 cold conversations, one fat assistant message each.
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    conv(a.tenantId, `conv-cold-${i}`, `sess-cold-${i}`,
      [{ role: 'assistant', content: fat, minutesAgo: 2880 }],
      { startedMinutesAgo: 2880 });
  }
  db.exec('COMMIT');

  const insertLead = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'unqualified', ?, 'low', 'chat', '{}', ?, ?)`,
  );
  const lead = (id: string, sessionId: string, conversationId: string, score: number) =>
    insertLead.run(id, a.tenantId, sessionId, conversationId,
      `${id}@example.com`, id, score, at(1440), at(60));
  lead('lead-breached', 'sess-breached', 'conv-breached', 55);
  lead('lead-purchase', 'sess-purchase', 'conv-purchase', 40);
  lead('lead-eval11', 'sess-eval11', 'conv-eval11', 40);
  lead('lead-low', 'sess-waiting', 'conv-waiting', 10);
  // A expectations: 3009 conversations, 4 leads; SLA breached 2
  // (window, breached), at-risk 1, waiting 2 (eval11, waiting),
  // answered 3003, closed 1; due 3, excluded 1.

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

describe('security90 — overview/SLA/channels/ROI message-summary narrowing', () => {
  it('overview: exact SLA/hub/plan/ROI, summary rows only plus due-plan messages', async () => {
    resetStats();
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3009, totalConversations: 3009,
      scannedLeads: 4, totalLeads: 4, truncated: false,
    });
    expect(res.body.sla.summary).toEqual({
      total: 3009, breached: 2, atRisk: 1, waiting: 2, answered: 3003,
      unassignedWaiting: 4, avgFirstResponseMinutes: 6.4,
      firstResponseWithinTargetPct: 100,
    });
    expect(res.body.sla.rowsTotal).toBe(3009);
    const [windowRow, breachedRow] = res.body.sla.rows;
    expect(windowRow).toMatchObject({
      conversationId: 'conv-window', status: 'breached',
      firstResponseMinutes: 10, lastVisitorMessageAt: at(200),
    });
    expect(windowRow.waitingMinutes).toBeGreaterThanOrEqual(199);
    expect(windowRow.waitingMinutes).toBeLessThanOrEqual(202);
    expect(breachedRow).toMatchObject({
      conversationId: 'conv-breached', status: 'breached',
      firstResponseMinutes: null, leadScore: 55, lastVisitorMessageAt: at(120),
    });
    expect(res.body.inboxTotal).toBe(3008);
    expect(res.body.inbox[0]).toMatchObject({ conversationId: 'conv-window' });
    expect(res.body.inbox[0].preview).toBe('W'.repeat(140));
    expect(res.body.inbox[1]).toMatchObject({
      conversationId: 'conv-breached', visitorName: 'lead-breached',
      visitorEmail: 'lead-breached@example.com',
    });
    expect(res.body.inbox[1].preview).toBe('B'.repeat(140));
    const website = res.body.channels.find((c: any) => c.id === 'website');
    const whatsapp = res.body.channels.find((c: any) => c.id === 'whatsapp');
    expect(website).toMatchObject({
      conversations: 3008, waiting: 5, breached: 2, lastActivityAt: at(5),
    });
    expect(whatsapp).toMatchObject({
      conversations: 1, waiting: 0, breached: 0, lastActivityAt: at(30),
    });
    expect(res.body.followups.dueTotal).toBe(3);
    expect(res.body.followups.excludedCount).toBe(1);
    expect(reasonsOf(res.body.followups.due)).toEqual({
      'lead-breached': 'needs_followup',
      'lead-purchase': 'purchase_intent',
      'lead-eval11': 'needs_followup',
    });
    expect(res.body.roi).toMatchObject({
      conversations: 3009, leads: 4, qualifiedLeads: 0, bookingRequests: 0,
      handoffs: 1, avgFirstResponseMinutes: 6.4, slaBreaches: 2,
      followupsQueued: 0, followupsSent: 0,
    });
    expect(res.body.roi.channelBreakdown).toEqual([
      { channel: 'website', conversations: 3008, leads: 4 },
      { channel: 'whatsapp', conversations: 1, leads: 0 },
    ]);
    // The narrowing itself: one summary row per conversation
    // with messages (3008), full message rows only for the
    // three due leads' conversations (2 + 12 + 11, plus the
    // planted row the plan loader still reads), preview chars
    // capped at 140 per conversation.
    expect(stats.summaryRows).toBeLessThanOrEqual(3009);
    expect(stats.fullRows).toBeLessThanOrEqual(30);
    expect(stats.chars).toBeLessThan(6000);
  });

  it('/sla agrees with overview and loads no full messages', async () => {
    resetStats();
    const res = await request('/api/autopilot/sla', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      total: 3009, breached: 2, atRisk: 1, waiting: 2, answered: 3003,
      avgFirstResponseMinutes: 6.4,
    });
    expect(res.body.rows[0]).toMatchObject({ conversationId: 'conv-window', status: 'breached' });
    expect(res.body.rows[1]).toMatchObject({ conversationId: 'conv-breached', status: 'breached' });
    expect(stats.fullRows).toBe(0);
    expect(stats.summaryRows).toBeLessThanOrEqual(3009);
    expect(stats.chars).toBeLessThan(6000);
  });

  it('/channels agrees with overview hub and loads no full messages', async () => {
    resetStats();
    const res = await request('/api/autopilot/channels', tokenA);
    expect(res.status).toBe(200);
    const website = res.body.channels.find((c: any) => c.id === 'website');
    const whatsapp = res.body.channels.find((c: any) => c.id === 'whatsapp');
    expect(website).toMatchObject({
      conversations: 3008, waiting: 5, breached: 2, lastActivityAt: at(5),
    });
    expect(whatsapp).toMatchObject({ conversations: 1, lastActivityAt: at(30) });
    expect(res.body.inboxTotal).toBe(3008);
    expect(res.body.inbox[0].preview).toBe('W'.repeat(140));
    expect(res.body.inbox[1].preview).toBe('B'.repeat(140));
    expect(stats.fullRows).toBe(0);
    expect(stats.summaryRows).toBeLessThanOrEqual(3009);
    expect(stats.chars).toBeLessThan(6000);
  });

  it('/reports/roi agrees with overview ROI and loads no full messages', async () => {
    resetStats();
    const res = await request('/api/autopilot/reports/roi', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      conversations: 3009, leads: 4, handoffs: 1,
      avgFirstResponseMinutes: 6.4, slaBreaches: 2,
    });
    expect(stats.fullRows).toBe(0);
    expect(stats.summaryRows).toBeLessThanOrEqual(3009);
    expect(stats.chars).toBeLessThan(6000);
  });

  it('repo summary: window, first-reply threshold, tenant isolation, preview slice', () => {
    expect(typeof messageRepo.summarizeByConversations).toBe('function');
    const summaries = messageRepo.summarizeByConversations(
      tenantAId,
      ['conv-breached', 'conv-answered', 'conv-empty', 'conv-window', 'conv-other'],
      500,
    );
    expect(summaries.get('conv-breached')).toEqual({
      messageCount: 2,
      firstVisitorAt: at(120),
      firstReplyAt: null,
      lastRole: 'user',
      lastVisitorAt: at(120),
      lastVisitorPreview: 'B'.repeat(140),
      maxCreatedAt: at(120),
      // dash0153: unanswered run start rides the summary.
      waitingSinceAt: at(120),
    });
    expect(summaries.get('conv-answered')).toMatchObject({
      messageCount: 4, firstVisitorAt: at(60), firstReplyAt: at(50),
      lastRole: 'assistant', lastVisitorAt: at(40),
      lastVisitorPreview: 'thanks', maxCreatedAt: at(30),
      waitingSinceAt: null,
    });
    expect(summaries.has('conv-empty')).toBe(false);
    expect(summaries.get('conv-window')).toMatchObject({
      messageCount: 500, firstVisitorAt: at(300), firstReplyAt: at(290),
      lastRole: 'user', lastVisitorAt: at(200), maxCreatedAt: at(200),
    });
    expect(summaries.get('conv-window').lastVisitorPreview).toBe('W'.repeat(140));
    // Another tenant's conversation id under tenant A: nothing.
    expect(summaries.has('conv-other')).toBe(false);
    expect(tenantBId).not.toBe(tenantAId);
  });
});
