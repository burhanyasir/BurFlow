/**
 * Security89 (sup1632 Team6): follow-up plan/queue message
 * candidate narrowing — ONE slice of the overview/plan/queue
 * message burn left by security88.
 *
 * security84 budgeted every loadEntries route; security85/86/87
 * candidate-narrowed leads for /sla, /channels and ROI;
 * security88 period-narrowed ROI conversations. Overview /
 * plan / queue still batch-load up to 500 messages for every
 * one of the newest 5,000 scanned conversations.
 *
 * The plan/queue consumers (GET /followups/plan, POST
 * /followups/run preview + queue, and the scheduler's
 * queueDueFollowups) read messages ONLY through
 * deriveFollowUpReason, and planFollowups reaches that call
 * only after every eligibility skip (disqualified, opted out,
 * snoozed/completed, below min score, already queued, max
 * touches, cooldown, not due yet, no reachable channel) —
 * eligibility is decided from the lead + rules alone, never
 * from messages. So those consumers must not load messages
 * for cold or excluded conversations at all: plan once with
 * no messages to find the due set, batch-load messages only
 * for the due leads' attached conversations (same first-500
 * window the full scan read), plan again for the exact
 * reasons. Due/excluded/reason/draft/scan output stays
 * byte-identical.
 *
 * Overview deliberately NOT narrowed here: its SLA / channel
 * hub / ROI panels read first-visitor, first-reply, last,
 * last-visitor and inbox preview over every scanned row, so
 * it keeps the full message scan (pinned below) — that is
 * the next message-summary slice, not this one.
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

const SECRET = 'security89-test-secret';
const DAY = 86_400_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
const stats = { msgRows: 0, msgChars: 0 };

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
          if (/^\s*SELECT \* FROM messages/.test(sql)) {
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
const resetStats = () => { stats.msgRows = 0; stats.msgChars = 0; };
const reasonsOf = (due: any[]) => Object.fromEntries(due.map((d) => [d.leadId, d.reason]));
const excludedOf = (excluded: any[]) => Object.fromEntries(excluded.map((e) => [e.leadId, e.reason]));

const EXPECTED_REASONS = {
  'lead-purchase': 'purchase_intent', // 12 messages -> turnCount 6
  'lead-eval11': 'needs_followup', // 11 messages -> turnCount 5, owner assigned
  'lead-booking': 'booking_requested',
  'lead-high': 'high_buying_intent',
  'lead-noconv': 'needs_followup',
  'lead-stale': 'stale_unassigned',
};
const EXPECTED_EXCLUDED = {
  'lead-low': 'below_min_lead_score',
  'lead-optout': 'opted_out',
  'lead-queued': 'already_queued',
  'lead-disq': 'disqualified',
};
// Due conversations carry 12+11+2+2+2 = 29 small messages.
const DUE_MSG_ROWS = 29;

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
      email: `${label}@security89.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec89 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const other = mkTenant('other');
  tokenA = a.token;

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, 'active', 'ai_managed', ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const conv = (
    tenantId: string, id: string, sessionId: string,
    msgs: Array<{ role: string; content?: string }> = [],
    assignedAgentId: string | null = null,
  ) => {
    insertConv.run(id, tenantId, sessionId, iso(now - DAY), assignedAgentId);
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, tenantId, m.role, m.content || 'hello', i + 1, iso(now - DAY + i * 60_000),
    ));
  };
  const small = (n: number) => Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
  }));
  const fat = 'x'.repeat(2000);
  const fatMsgs = (n: number) => Array.from({ length: n }, () => ({ role: 'user', content: fat }));

  // Due-lead conversations (small messages, exact counts matter).
  conv(a.tenantId, 'conv-purchase', 'sess-purchase', small(12));
  conv(a.tenantId, 'conv-eval11', 'sess-eval11', small(11), 'agent-1');
  conv(a.tenantId, 'conv-booking', 'sess-booking', small(2));
  conv(a.tenantId, 'conv-high', 'sess-high', small(2));
  conv(a.tenantId, 'conv-stale', 'sess-stale', small(2));
  // Excluded-lead conversations: fat, must never load for plan.
  conv(a.tenantId, 'conv-low', 'sess-low', fatMsgs(20));
  conv(a.tenantId, 'conv-optout', 'sess-optout', fatMsgs(20));
  conv(a.tenantId, 'conv-queued', 'sess-queued', fatMsgs(20));
  conv(a.tenantId, 'conv-disq', 'sess-disq', fatMsgs(20));
  // Cross-tenant: same session id as A's purchase lead, fat.
  conv(other.tenantId, 'conv-other', 'sess-purchase', fatMsgs(20));
  // 3000 cold conversations, one fat message each, no leads.
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    conv(a.tenantId, `conv-cold-${i}`, `sess-cold-${i}`, [{ role: 'user', content: fat }]);
  }
  db.exec('COMMIT');

  const insertLead = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'low', 'chat', ?, ?, ?)`,
  );
  const lead = (
    id: string, sessionId: string, conversationId: string | null, score: number,
    opts: { qualification?: string; metadata?: any; updatedMs?: number; tenantId?: string } = {},
  ) => insertLead.run(
    id, opts.tenantId || a.tenantId, sessionId, conversationId,
    `${id}@example.com`, id, opts.qualification || 'unqualified', score,
    JSON.stringify(opts.metadata || {}),
    iso(now - DAY), iso(opts.updatedMs ?? now - 3_600_000),
  );
  lead('lead-purchase', 'sess-purchase', 'conv-purchase', 40);
  lead('lead-eval11', 'sess-eval11', 'conv-eval11', 40);
  lead('lead-booking', 'sess-booking', 'conv-booking', 40, {
    metadata: { bookingRequests: [{ status: 'requested', kind: 'appointment' }] },
  });
  lead('lead-high', 'sess-high', 'conv-high', 70);
  lead('lead-noconv', 'sess-none', null, 40);
  lead('lead-stale', 'sess-stale', 'conv-stale', 40, { updatedMs: now - 5 * DAY });
  lead('lead-low', 'sess-low', 'conv-low', 10);
  lead('lead-optout', 'sess-optout', 'conv-optout', 50, { metadata: { optOut: true } });
  lead('lead-queued', 'sess-queued', 'conv-queued', 50, {
    metadata: { autopilot: { status: 'queued' } },
  });
  lead('lead-disq', 'sess-disq', 'conv-disq', 50, { qualification: 'disqualified' });
  lead('lead-other', 'sess-purchase', 'conv-other', 70, { tenantId: other.tenantId });
  // A expectations: due 6 (reasons above), excluded 4,
  // scan 3009/3009 conversations, 10/10 leads.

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

describe('security89 — plan/queue message candidate narrowing', () => {
  it('plan: exact due/excluded/reasons/scan, only due conversations\' messages load', async () => {
    resetStats();
    const res = await request('/api/autopilot/followups/plan', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.due).toHaveLength(6);
    expect(reasonsOf(res.body.due)).toEqual(EXPECTED_REASONS);
    expect(excludedOf(res.body.excluded)).toEqual(EXPECTED_EXCLUDED);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3009, totalConversations: 3009,
      scannedLeads: 10, totalLeads: 10, truncated: false,
    });
    expect(res.body.truncated).toBe(false);
    // The narrowing itself: 29 due messages, not 3000 cold +
    // 80 excluded fat messages.
    expect(stats.msgRows).toBeLessThanOrEqual(DUE_MSG_ROWS + 5);
    expect(stats.msgChars).toBeLessThan(2000);
  });

  it('preview agrees with plan and stays narrow', async () => {
    const plan = await request('/api/autopilot/followups/plan', tokenA);
    resetStats();
    const res = await request('/api/autopilot/followups/run', tokenA, {
      method: 'POST', body: JSON.stringify({ mode: 'preview' }),
    });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('preview');
    expect(res.body.queued).toEqual([]);
    expect(reasonsOf(res.body.due)).toEqual(EXPECTED_REASONS);
    expect(excludedOf(res.body.excluded)).toEqual(EXPECTED_EXCLUDED);
    expect(res.body.due).toEqual(plan.body.due);
    expect(res.body.scan).toEqual(plan.body.scan);
    expect(stats.msgRows).toBeLessThanOrEqual(DUE_MSG_ROWS + 5);
    expect(stats.msgChars).toBeLessThan(2000);
  });

  it('overview agrees on due/excluded counts without the full message scan', async () => {
    resetStats();
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.followups.dueTotal).toBe(6);
    expect(res.body.followups.excludedCount).toBe(4);
    expect(reasonsOf(res.body.followups.due)).toEqual(EXPECTED_REASONS);
    // security90 narrowed overview: SLA/hub/ROI panels read
    // per-conversation message summaries and the plan loads
    // only due conversations' messages (29 rows), so the
    // full message scan this slice retained is gone.
    expect(stats.msgRows).toBeLessThanOrEqual(DUE_MSG_ROWS + 5);
  });

  it('queue: exact due set queued, only due messages load', async () => {
    const config = await request('/api/autopilot/config', tokenA, {
      method: 'PUT', body: JSON.stringify({ followup: { enabled: true } }),
    });
    expect(config.status).toBe(200);
    resetStats();
    const res = await request('/api/autopilot/followups/run', tokenA, {
      method: 'POST', body: JSON.stringify({ mode: 'queue' }),
    });
    expect(res.status).toBe(200);
    expect(res.body.queued.map((q: any) => q.leadId).sort())
      .toEqual(Object.keys(EXPECTED_REASONS).sort());
    expect(reasonsOf(res.body.queued)).toEqual(EXPECTED_REASONS);
    expect(excludedOf(res.body.excluded)).toEqual(EXPECTED_EXCLUDED);
    expect(stats.msgRows).toBeLessThanOrEqual(DUE_MSG_ROWS + 5);
    expect(stats.msgChars).toBeLessThan(2000);
  });
});
