/**
 * Security91 (sup-1832 Team6): listByTenant last_message
 * conversation-side narrowing — the burn security89/90 left
 * explicitly next (their counting wrappers note the
 * last_message subquery "rides the conversations query and
 * is a separate (conversation-side) burn").
 *
 * ConversationRepository.listByTenant always selects the
 * full content of each row's latest message. The heavy
 * consumers never read it: autopilot loadEntries pages the
 * newest 5,000 conversations for overview/plan/queue/SLA/
 * channels/ROI (their message facts come from
 * summarizeByConversations / the due-only loader), the
 * analytics/insights scan pages 5,000, admin /sessions
 * rebuilds intel from the transcript, and the count-only
 * callers read only `total`. Each of those dragged up to
 * 5,000 fat last-message bodies into JS per request.
 *
 * Worse, the subquery (and the q-search EXISTS) matched on
 * conversation_id alone: a planted cross-tenant message row
 * inside this tenant's conversation became its lastMessage
 * in the staff conversation list / export, and made the
 * conversation match a search for the other tenant's text.
 *
 * So listByTenant gains an opt-out
 * ({ includeLastMessage: false }) wired into the scan /
 * count / sessions consumers, and the default path
 * tenant-scopes both message subqueries. The staff list
 * and export keep lastMessage byte-identical for
 * legitimate data.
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
import { scanTenantConversations } from '../services/conversation-scan';

const SECRET = 'security91-test-secret';
const MIN = 60_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tenantAId = '';
let tenantBId = '';
let conversationRepo: any;
const stats = { convRows: 0, lastMessageChars: 0 };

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
          if (/FROM conversations c\b/.test(sql)) {
            stats.convRows += rows.length;
            for (const r of rows) {
              if (typeof r?.last_message === 'string') {
                stats.lastMessageChars += r.last_message.length;
              }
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
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
  });
  return { status: res.status, body: await res.json() as any };
}
const resetStats = () => { stats.convRows = 0; stats.lastMessageChars = 0; };

const now0 = Date.now();
const at = (minutesAgo: number) => new Date(now0 - minutesAgo * MIN).toISOString();

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  conversationRepo = new ConversationRepository(countingDb() as any);
  const messageRepo = new MessageRepository(countingDb() as any);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security91.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec91 ${label}`, ownerId: owner.id }).id;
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
    opts: { startedMinutesAgo?: number; status?: string } = {},
  ) => {
    insertConv.run(
      id, tenantId, sessionId, at(opts.startedMinutesAgo ?? 1440),
      opts.status || 'active', 'ai_managed', null,
    );
    msgs.forEach((m, i) => insertMsg.run(
      `${id}-m${i}`, id, m.tenantId || tenantId, m.role,
      m.content || 'hello', m.seq ?? i + 1, at(m.minutesAgo),
    ));
  };

  // Functional conversation: real last message, then a planted
  // cross-tenant row at a higher sequence with secret text.
  conv(a.tenantId, 'conv-real', 'sess-real', [
    { role: 'user', content: 'price of the cooling vest?', minutesAgo: 60 },
    { role: 'assistant', content: 'real last answer', minutesAgo: 50 },
    { role: 'assistant', content: 'OTHER-TENANT-SECRET', minutesAgo: 1, tenantId: other.tenantId, seq: 99 },
  ]);
  conv(a.tenantId, 'conv-waiting', 'sess-waiting', [
    { role: 'user', content: 'still there?', minutesAgo: 5 },
  ]);
  conv(a.tenantId, 'conv-empty', 'sess-empty', []);
  conv(a.tenantId, 'conv-ended', 'sess-ended', [
    { role: 'user', minutesAgo: 90 },
    { role: 'assistant', content: 'bye', minutesAgo: 80 },
  ], { status: 'ended' });
  // Cross-tenant conversation, same session id.
  conv(other.tenantId, 'conv-other', 'sess-real', [
    { role: 'user', content: fat, minutesAgo: 3 },
  ]);
  // 1,200 cold conversations, one fat message each: the scan
  // pages them all and used to drag every fat body along.
  db.exec('BEGIN');
  for (let i = 0; i < 1200; i += 1) {
    conv(a.tenantId, `conv-cold-${i}`, `sess-cold-${i}`,
      [{ role: 'assistant', content: fat, minutesAgo: 2880 }],
      { startedMinutesAgo: 2880 });
  }
  db.exec('COMMIT');
  // A expectations: 1,204 conversations.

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

describe('security91 — listByTenant last_message narrowing', () => {
  it('autopilot overview scans 1,204 conversations with zero last_message chars', async () => {
    resetStats();
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 1204, totalConversations: 1204, truncated: false,
    });
    expect(stats.convRows).toBeGreaterThanOrEqual(1204);
    expect(stats.lastMessageChars).toBe(0);
    // Output unchanged: waiting conversation still in the inbox
    // with its summary preview.
    expect(res.body.inboxTotal).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(res.body)).not.toContain('OTHER-TENANT-SECRET');
  });

  it('analytics scan pages every conversation with zero last_message chars', () => {
    resetStats();
    const scan = scanTenantConversations(conversationRepo, tenantAId);
    expect(scan.total).toBe(1204);
    expect(scan.conversations).toHaveLength(1204);
    expect(scan.truncated).toBe(false);
    expect(stats.lastMessageChars).toBe(0);
    expect(scan.conversations.every((c: any) => c.lastMessage === undefined)).toBe(true);
    expect(scan.conversations.some((c) => c.id === 'conv-other')).toBe(false);
  });

  it('default list keeps lastMessage, tenant-scoped: planted row never surfaces', () => {
    const { conversations, total } = conversationRepo.listByTenant(tenantAId, 1, 10);
    expect(total).toBe(1204);
    const real = conversations.find((c: any) => c.id === 'conv-real');
    expect(real.lastMessage).toBe('real last answer');
    const empty = conversations.find((c: any) => c.id === 'conv-empty');
    expect(empty.lastMessage).toBeUndefined();
    expect(JSON.stringify(conversations)).not.toContain('OTHER-TENANT-SECRET');
  });

  it('q-search is tenant-scoped: other tenant text matches nothing, own text matches', () => {
    const secret = conversationRepo.listByTenant(tenantAId, 1, 10, undefined, 'OTHER-TENANT-SECRET');
    expect(secret.total).toBe(0);
    expect(secret.conversations).toHaveLength(0);
    const own = conversationRepo.listByTenant(tenantAId, 1, 10, undefined, 'cooling vest');
    expect(own.total).toBe(1);
    expect(own.conversations[0].id).toBe('conv-real');
    expect(own.conversations[0].lastMessage).toBe('real last answer');
    // Session-id search still works.
    const bySession = conversationRepo.listByTenant(tenantAId, 1, 10, undefined, 'sess-waiting');
    expect(bySession.total).toBe(1);
    expect(bySession.conversations[0].id).toBe('conv-waiting');
  });

  it('opt-out keeps paging/status/total exact and drops only lastMessage', () => {
    resetStats();
    const page = conversationRepo.listByTenant(
      tenantAId, 1, 500, undefined, undefined, { includeLastMessage: false },
    );
    expect(page.total).toBe(1204);
    expect(page.conversations).toHaveLength(500);
    expect(page.conversations.every((c: any) => c.lastMessage === undefined)).toBe(true);
    expect(stats.lastMessageChars).toBe(0);
    const ended = conversationRepo.listByTenant(
      tenantAId, 1, 10, 'ended', undefined, { includeLastMessage: false },
    );
    expect(ended.total).toBe(1);
    expect(ended.conversations[0].id).toBe('conv-ended');
    const searched = conversationRepo.listByTenant(
      tenantAId, 1, 10, undefined, 'cooling vest', { includeLastMessage: false },
    );
    expect(searched.total).toBe(1);
    expect(searched.conversations[0].lastMessage).toBeUndefined();
    // Tenant B sees only its own conversation, with its own text.
    const bList = conversationRepo.listByTenant(tenantBId, 1, 10);
    expect(bList.total).toBe(1);
    expect(bList.conversations[0].id).toBe('conv-other');
    expect(bList.conversations[0].lastMessage).toBe('x'.repeat(2000));
  });
});
