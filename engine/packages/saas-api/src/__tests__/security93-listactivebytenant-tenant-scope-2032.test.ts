/**
 * Security93 (sup-2032 Team6): listActiveByTenant last_message /
 * last_activity_at tenant scoping — bacha scope #1 from
 * hunt-1953-sec-queue.md (security92), same class security91
 * fixed for listByTenant.
 *
 * ConversationRepository.listActiveByTenant feeds the agent
 * inbox (agent-chat.ts GET /api/sessions: lastMessage,
 * lastActivityAt, last-activity ordering) and the owner tenant
 * detail (owner-admin.ts: active count). Its three message
 * subqueries (last_message content, last_activity_at, and the
 * ORDER BY activity) matched on conversation_id alone, so a
 * planted cross-tenant message row inside this tenant's active
 * conversation became its lastMessage in the agent inbox, set
 * its lastActivityAt, and floated it to the top of the inbox
 * ordering — another tenant's text shown to this tenant's
 * staff.
 *
 * Fix: tenant-scope all three subqueries
 * (m.tenant_id = c.tenant_id, the security91 pattern).
 * Legitimate data output is byte-identical: exact lastMessage,
 * lastActivityAt, ordering and counts pinned below.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  SessionHandoffService,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAgentChatRoutes } from '../routes/agent-chat';

const SECRET = 'security93-test-secret';
const MIN = 60_000;
const MARKER = 'PLANTED-CROSS-TENANT-MARKER-93';
const MARKER2 = 'PLANTED-ONLY-MARKER-93';

let db: any;
let server: any;
let base = '';
let tokenA = '';
let tenantAId = '';
let tenantBId = '';
let conversationRepo: ConversationRepository;

const now0 = Date.now();
const at = (minutesAgo: number) => new Date(now0 - minutesAgo * MIN).toISOString();

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const handoffReqRepo = new HandoffRequestRepository(db);
  const handoff = new SessionHandoffService(conversationRepo);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security93.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec93 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token;
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;

  const insertConv = db.prepare(
    `INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state, assigned_agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertMsg = db.prepare(
    `INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  type Msg = { content: string; minutesAgo: number; tenantId?: string; seq: number };
  const conv = (
    tenantId: string, id: string, msgs: Msg[] = [],
    opts: { startedMinutesAgo?: number; status?: string } = {},
  ) => {
    insertConv.run(
      id, tenantId, `sess-${id}`, at(opts.startedMinutesAgo ?? 1440),
      opts.status || 'active', 'ai_managed', null,
    );
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, m.tenantId || tenantId, 'user',
      m.content, m.seq, at(m.minutesAgo),
    ));
  };

  // Tenant A: planted cross-tenant row is the newest/highest-seq
  // message inside an otherwise legitimate active conversation.
  conv(tenantAId, 'conv-planted', [
    { content: 'own first message', minutesAgo: 120, seq: 1 },
    { content: 'own latest legit', minutesAgo: 60, seq: 2 },
    { content: MARKER, minutesAgo: 1, seq: 99, tenantId: tenantBId },
  ]);
  // Tenant A: legitimate conversation with genuinely newer
  // activity (30m) than conv-planted's own latest (60m) — it
  // must sort first; the planted row (1m) must not float
  // conv-planted above it.
  conv(tenantAId, 'conv-legit-newer', [
    { content: 'legit newer activity', minutesAgo: 30, seq: 1 },
  ]);
  // Tenant A: active conversation whose ONLY message row is
  // planted cross-tenant — no lastMessage/lastActivityAt, and
  // ordering falls back to its old started_at (last).
  conv(tenantAId, 'conv-only-planted', [
    { content: MARKER2, minutesAgo: 5, seq: 5, tenantId: tenantBId },
  ], { startedMinutesAgo: 2000 });
  // Tenant A: ended conversation stays excluded.
  conv(tenantAId, 'conv-ended', [
    { content: 'ended own latest', minutesAgo: 2, seq: 1 },
  ], { status: 'ended' });
  // Tenant B: its own legitimate active conversation.
  conv(tenantBId, 'conv-b', [
    { content: 'b own latest', minutesAgo: 10, seq: 1 },
  ]);

  const app = express();
  app.use(express.json());
  app.use(
    '/api/sessions',
    authMiddleware(SECRET),
    requireTenant(tenantRepo),
    createAgentChatRoutes(conversationRepo, messageRepo, handoff, leadRepo, handoffReqRepo),
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as any).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  try { db.close(); } catch {}
});

describe('security93 listActiveByTenant tenant scope', () => {
  it('planted cross-tenant row never becomes lastMessage/lastActivityAt', () => {
    const rows = conversationRepo.listActiveByTenant(tenantAId, 100);
    const planted = rows.find((r) => r.id === 'conv-planted')!;
    expect(planted.lastMessage).toBe('own latest legit');
    expect(planted.lastActivityAt).toBe(at(60));
    expect(JSON.stringify(rows)).not.toContain(MARKER);
    expect(JSON.stringify(rows)).not.toContain(MARKER2);
  });

  it('conversation with only a planted row has no last message/activity', () => {
    const rows = conversationRepo.listActiveByTenant(tenantAId, 100);
    const only = rows.find((r) => r.id === 'conv-only-planted')!;
    expect(only.lastMessage).toBeUndefined();
    expect(only.lastActivityAt).toBeUndefined();
  });

  it('ordering uses own activity only; legit output exact and unchanged', () => {
    const rows = conversationRepo.listActiveByTenant(tenantAId, 100);
    // Ended excluded; legit-newer (30m) > planted own (60m) >
    // only-planted (started_at fallback, 2000m).
    expect(rows.map((r) => r.id)).toEqual([
      'conv-legit-newer', 'conv-planted', 'conv-only-planted',
    ]);
    expect(rows[0].lastMessage).toBe('legit newer activity');
    expect(rows[0].lastActivityAt).toBe(at(30));
    // Owner-detail consumer reads only the count: unchanged.
    expect(conversationRepo.listActiveByTenant(tenantAId).length).toBe(3);
    // Limit still applies after ordering.
    expect(conversationRepo.listActiveByTenant(tenantAId, 1).map((r) => r.id))
      .toEqual(['conv-legit-newer']);
  });

  it('other tenant view unaffected', () => {
    const rows = conversationRepo.listActiveByTenant(tenantBId, 100);
    expect(rows.map((r) => r.id)).toEqual(['conv-b']);
    expect(rows[0].lastMessage).toBe('b own latest');
    expect(rows[0].lastActivityAt).toBe(at(10));
  });

  it('agent inbox route exposes own lastMessage only, marker absent', async () => {
    const res = await fetch(`${base}/api/sessions`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.total).toBe(3);
    expect(body.sessions.map((s: any) => s.id)).toEqual([
      'conv-legit-newer', 'conv-planted', 'conv-only-planted',
    ]);
    const planted = body.sessions.find((s: any) => s.id === 'conv-planted');
    expect(planted.lastMessage).toBe('own latest legit');
    expect(planted.lastActivityAt).toBe(at(60));
    const only = body.sessions.find((s: any) => s.id === 'conv-only-planted');
    expect(only.lastMessage).toBeUndefined();
    expect(only.lastActivityAt).toBe(at(2000)); // startedAt fallback
    expect(JSON.stringify(body)).not.toContain(MARKER);
    expect(JSON.stringify(body)).not.toContain(MARKER2);
  });
});
