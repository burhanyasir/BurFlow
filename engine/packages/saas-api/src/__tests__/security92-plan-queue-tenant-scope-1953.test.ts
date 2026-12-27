/**
 * Security92 (hunt1953 Team C): plan/queue due-message loader
 * tenant scoping — the unscoped half security89/90/91 left.
 *
 * security89 narrowed plan/queue/overview message loads to due
 * leads' conversations via planFollowupsNarrowed, but that loader
 * calls MessageRepository.listByConversations with conversation
 * ids alone: the SQL matches conversation_id only, never
 * tenant_id. Conversation ids come from this tenant's scanned
 * entries, yet a planted cross-tenant message row INSIDE this
 * tenant's conversation (tenant_id = other tenant) still loads
 * and feeds deriveFollowUpReason — here it flips the queue
 * reason needs_followup -> purchase_intent by inflating the
 * turn count, and its content rides into plan/overview/queue
 * derivation. security90's summarizeByConversations and
 * security91's listByTenant last_message are already
 * tenant-scoped; listLatestByConversation gained an optional
 * tenantId in dash1832. This slice gives listByConversations
 * the same optional tenant scope and wires it through
 * planFollowupsNarrowed (all four callers: overview, plan,
 * run preview, queueDueFollowups) plus loadEntries' batch
 * fallback, with the structural-fake per-row fallback filtered
 * to the tenant in JS. Legitimate data output is byte-identical.
 *
 * Still unscoped after this slice (next hunts, not this one):
 * listActiveByTenant last_message/last_activity subqueries
 * (agent inbox / owner detail), admin.ts sessions + lead
 * summary batch loads, conversation-scan
 * messagesByConversationChunked consumers.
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

const SECRET = 'security92-test-secret';
const DAY = 86_400_000;
const MARKER = 'PLANTED-CROSS-TENANT-MARKER-92';
let db: any;
let server: any;
let server2: any;
let base = '';
let base2 = '';
let tokenA = '';
let tenantAId = '';
let messageRepo: any;

async function request(root: string, path: string, init?: RequestInit) {
  const res = await fetch(`${root}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
  });
  return { status: res.status, body: await res.json() as any };
}
const reasonsOf = (due: any[]) => Object.fromEntries(due.map((d) => [d.leadId, d.reason]));
const EXPECTED_REASONS = {
  // 11 own messages -> turnCount 5, owner assigned. The planted
  // 12th cross-tenant row must not inflate it to purchase_intent.
  'lead-planted': 'needs_followup',
  // 12 own messages -> turnCount 6, legitimate purchase_intent.
  'lead-legit': 'purchase_intent',
};

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security92.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec92 ${label}`, ownerId: owner.id }).id;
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

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, 'active', 'ai_managed', ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const conv = (id: string, sessionId: string, ownMsgs: number, assigned: string | null = null) => {
    insertConv.run(id, a.tenantId, sessionId, iso(now - DAY), assigned);
    for (let i = 0; i < ownMsgs; i += 1) {
      insertMsg.run(
        `${id}-m${i}`, id, a.tenantId, i % 2 === 0 ? 'user' : 'assistant',
        `own-${id}-${i}`, i + 1, iso(now - DAY + i * 60_000),
      );
    }
  };
  conv('conv-planted', 'sess-planted', 11, 'agent-1');
  conv('conv-legit', 'sess-legit', 12);
  // Window conversation: planted row first, then 500 own rows.
  // Scoped load fills the 500 window with own rows seq 2..501;
  // unscoped load would spend one slot on the planted row.
  insertConv.run('conv-window', a.tenantId, 'sess-window', iso(now - DAY), null);
  insertMsg.run('conv-window-planted', 'conv-window', other.tenantId, 'user', MARKER, 1, iso(now - DAY));
  for (let seq = 2; seq <= 501; seq += 1) {
    insertMsg.run(
      `conv-window-m${seq}`, 'conv-window', a.tenantId,
      seq % 2 === 0 ? 'user' : 'assistant', `own-window-${seq}`, seq, iso(now - DAY + seq * 1000),
    );
  }
  // The plant inside tenant A's due conversation.
  insertMsg.run('conv-planted-x', 'conv-planted', other.tenantId, 'user', MARKER, 12, iso(now - DAY + 12 * 60_000));

  const insertLead = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, name,
       qualification_status, lead_score, buying_intent, source,
       metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'unqualified', 40, 'low', 'chat', '{}', ?, ?)`,
  );
  insertLead.run('lead-planted', a.tenantId, 'sess-planted', 'conv-planted',
    'planted@example.com', 'lead-planted', iso(now - DAY), iso(now - 3_600_000));
  insertLead.run('lead-legit', a.tenantId, 'sess-legit', 'conv-legit',
    'legit@example.com', 'lead-legit', iso(now - DAY), iso(now - 3_600_000));

  const deps = {
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
    sendEmail: async () => undefined,
    whatsappConfiguredFor: () => false,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo),
    createCopilotAutopilotRoutes(deps));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // Structural fake without the batch method: planFollowupsNarrowed
  // falls back to per-row listByConversation, which must still
  // never surface the planted row.
  const fakeMessageRepo = new Proxy(messageRepo, {
    get(target, prop) {
      if (prop === 'listByConversations') return undefined;
      const value = (target as any)[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app2 = express();
  app2.use(express.json());
  app2.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo),
    createCopilotAutopilotRoutes({ ...deps, messageRepo: fakeMessageRepo }));
  await new Promise<void>((resolve) => {
    server2 = app2.listen(0, () => {
      base2 = `http://127.0.0.1:${server2.address().port}`;
      resolve();
    });
  });
});

afterAll(() => {
  try { server?.close(); } catch { /* already closed */ }
  try { server2?.close(); } catch { /* already closed */ }
  try { db.close(); } catch { /* already closed */ }
});

describe('security92 — plan/queue due-message tenant scoping', () => {
  it('repo: scoped batch load returns own rows only, window fills with own data', () => {
    const scoped = messageRepo.listByConversations(
      ['conv-planted', 'conv-legit', 'conv-window'], 500, tenantAId);
    expect(scoped.get('conv-planted')).toHaveLength(11);
    expect(scoped.get('conv-planted').every((m: any) => m.tenantId === tenantAId)).toBe(true);
    expect(scoped.get('conv-legit')).toHaveLength(12);
    const window = scoped.get('conv-window');
    expect(window).toHaveLength(500);
    expect(window[0].sequenceNumber).toBe(2);
    expect(window[499].sequenceNumber).toBe(501);
    expect(JSON.stringify([...scoped.values()])).not.toContain(MARKER);
  });

  it('plan: planted row never flips the reason or surfaces', async () => {
    const res = await request(base, '/api/autopilot/followups/plan');
    expect(res.status).toBe(200);
    expect(res.body.due).toHaveLength(2);
    expect(reasonsOf(res.body.due)).toEqual(EXPECTED_REASONS);
    expect(JSON.stringify(res.body)).not.toContain(MARKER);
  });

  it('preview + overview agree, marker absent', async () => {
    const preview = await request(base, '/api/autopilot/followups/run', {
      method: 'POST', body: JSON.stringify({ mode: 'preview' }),
    });
    expect(preview.status).toBe(200);
    expect(reasonsOf(preview.body.due)).toEqual(EXPECTED_REASONS);
    expect(JSON.stringify(preview.body)).not.toContain(MARKER);

    const overview = await request(base, '/api/autopilot/overview');
    expect(overview.status).toBe(200);
    expect(reasonsOf(overview.body.followups.due)).toEqual(EXPECTED_REASONS);
    expect(JSON.stringify(overview.body)).not.toContain(MARKER);
  });

  it('structural-fake fallback: per-row load stays tenant-scoped', async () => {
    const res = await request(base2, '/api/autopilot/followups/plan');
    expect(res.status).toBe(200);
    expect(reasonsOf(res.body.due)).toEqual(EXPECTED_REASONS);
    expect(JSON.stringify(res.body)).not.toContain(MARKER);
  });

  it('queue: exact due set/reasons queued, marker never persisted', async () => {
    const config = await request(base, '/api/autopilot/config', {
      method: 'PUT', body: JSON.stringify({ followup: { enabled: true } }),
    });
    expect(config.status).toBe(200);
    const res = await request(base, '/api/autopilot/followups/run', {
      method: 'POST', body: JSON.stringify({ mode: 'queue' }),
    });
    expect(res.status).toBe(200);
    expect(reasonsOf(res.body.queued)).toEqual(EXPECTED_REASONS);
    expect(JSON.stringify(res.body)).not.toContain(MARKER);
    const rows = db.prepare(
      "SELECT metadata FROM leads WHERE tenant_id = ?").all(tenantAId) as any[];
    expect(JSON.stringify(rows)).not.toContain(MARKER);
  });
});
