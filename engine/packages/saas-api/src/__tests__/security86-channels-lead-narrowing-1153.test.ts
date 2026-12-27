/**
 * Security86 (hunt1153 Team6): GET /autopilot/channels lead
 * narrowing — ONE more loadEntries consumer narrowed DB-side;
 * overview/plan/ROI/queue/scheduler keep the full scan.
 *
 * security84 budgeted every loadEntries route; security85
 * candidate-narrowed /sla (discards the lead list). /channels
 * was next: buildChannelHub reads the lead list only for three
 * email-channel aggregates over the scanned newest-50k window
 * (count with email, count autopilot-queued, max updatedAt)
 * plus the attached lead's name/email for the inbox top-50 —
 * yet loadEntries paged 50k leads with metadata and JSON-parsed
 * every row in JS. A tenant with 50k cold leads made every
 * channels read transfer + parse 50k metadata blobs.
 *
 * Fix shape pinned here (security83/85 class): attachment
 * candidates (security85) + a DB aggregate over the SAME
 * newest-50k window. Email count / max updated_at are plain
 * columns (exact); queued lives in metadata JSON, so only
 * rows whose metadata text contains 'queued' cross (a true
 * queued status always carries that literal — app writes are
 * JSON.stringify, legacy spacing/key-order/nesting included)
 * and each candidate is verified by exact JSON parse, so
 * decoys (nested status, note text, capitalised) never count.
 * Window/truncated/scan and every channel/inbox field stay
 * byte-identical; a lead older than the window counts for
 * nothing, exactly as the full scan. Overview keeps the full
 * scan and must agree.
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

const SECRET = 'security86-test-secret';
const DAY = 86_400_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tokenBig = '';
let conv1 = '';
let convBig = '';
let expectedLastA = '';
let expectedLastBig = '';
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
const emailChannel = (body: any) => (body.channels || []).find((c: any) => c.id === 'email');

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
      email: `${label}@security86.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec86 ${label}`, ownerId: owner.id }).id;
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
    opts: {
      email?: string | null; name?: string; metadata?: string;
      createdMs: number; updatedMs?: number; score?: number;
    },
  ) => insertLead.run(
    id, tenantId, sessionId, null,
    opts.email === undefined ? `${id}@example.com` : opts.email,
    opts.name || id, opts.score ?? 5, opts.metadata || '{}',
    iso(opts.createdMs), iso(opts.updatedMs ?? opts.createdMs),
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

  conv1 = conv(a.tenantId, 'sess-a-1', now - 60 * 60 * 1000);
  // Attachment winner: oldest matching lead (map overwrite).
  lead(a.tenantId, 'lead-a1-old', 'sess-a-1', {
    name: 'Old Winner', email: 'old@example.com', createdMs: now - 10 * DAY,
  });
  lead(a.tenantId, 'lead-a1-new', 'sess-a-1', {
    name: 'New Loser', email: 'new@example.com', createdMs: now - 1 * DAY,
  });
  // Queued counting: 2 true (one legacy-spaced), 4 decoys.
  lead(a.tenantId, 'lead-q1', 'sess-q1', {
    metadata: JSON.stringify({ autopilot: { status: 'queued' } }),
    createdMs: now - 2 * DAY,
  });
  lead(a.tenantId, 'lead-q2', 'sess-q2', {
    email: null,
    metadata: '{ "autopilot" : { "status" : "queued" } }',
    createdMs: now - 2 * DAY,
  });
  lead(a.tenantId, 'lead-d1', 'sess-d1', {
    email: '',
    metadata: JSON.stringify({ other: { status: 'queued' }, autopilot: { status: 'sent' } }),
    createdMs: now - 2 * DAY,
  });
  lead(a.tenantId, 'lead-d2', 'sess-d2', {
    email: null,
    metadata: JSON.stringify({ autopilot: 'queued' }),
    createdMs: now - 2 * DAY,
  });
  lead(a.tenantId, 'lead-d3', 'sess-d3', {
    metadata: JSON.stringify({ note: 'queued up yesterday' }),
    createdMs: now - 2 * DAY,
  });
  lead(a.tenantId, 'lead-d4', 'sess-d4', {
    metadata: JSON.stringify({ autopilot: { status: 'Queued' } }),
    createdMs: now - 2 * DAY,
  });
  // Max updatedAt comes from an old-created, recently-updated lead.
  expectedLastA = iso(now - 30 * 60 * 1000);
  lead(a.tenantId, 'lead-recent', 'sess-recent', {
    email: null, createdMs: now - 20 * DAY, updatedMs: now - 30 * 60 * 1000,
  });
  // Cross-tenant queued+email must never count for A.
  lead(other.tenantId, 'lead-other-q', 'sess-a-1', {
    metadata: JSON.stringify({ autopilot: { status: 'queued' } }),
    createdMs: now - DAY, updatedMs: now,
  });
  // 3000 cold fat leads, all with email, none queued, old updates.
  const fat = JSON.stringify({ notes: 'x'.repeat(2000) });
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    lead(a.tenantId, `lead-cold-${i}`, `sess-cold-${i}`, {
      metadata: fat, createdMs: now - 5 * DAY - i * 1000,
    });
  }
  db.exec('COMMIT');
  // A totals: 3009 leads; email = 3000 cold + old + new + q1 + d3 + d4
  // = 3005 (q2/d2/recent null, d1 empty); queued = 2.

  // Big tenant past the 50k window: oldest lead is queued+email
  // with the newest updated_at of all — outside the window it
  // must count for nothing (full-scan semantics).
  convBig = conv(big.tenantId, 'sess-big-1', now - 60 * 60 * 1000);
  lead(big.tenantId, 'lead-big-outside', 'sess-outside', {
    metadata: JSON.stringify({ autopilot: { status: 'queued' } }),
    createdMs: now - 90 * DAY, updatedMs: now,
  });
  db.exec('BEGIN');
  for (let i = 0; i < 50_001; i += 1) {
    lead(big.tenantId, `lead-big-cold-${i}`, `sess-big-cold-${i}`, {
      email: null, createdMs: now - 80 * DAY + i * 1000,
    });
  }
  db.exec('COMMIT');
  expectedLastBig = iso(now - 2 * DAY);
  lead(big.tenantId, 'lead-big-in', 'sess-big-1', {
    name: 'Big In', email: 'bigin@example.com',
    metadata: JSON.stringify({ autopilot: { status: 'queued' } }),
    createdMs: now - DAY, updatedMs: now - 2 * DAY,
  });
  // Big window (newest 50k of 50003): email=1, queued=1,
  // lastActivity = in-window lead's updated (now-2d), not the
  // outside lead's `now`.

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

describe('security86 — /channels lead narrowing', () => {
  it('exact email aggregates/inbox/scan, only candidates cross into JS', async () => {
    stats.leadRows = 0;
    stats.metadataChars = 0;
    const res = await request('/api/autopilot/channels', tokenA);
    expect(res.status).toBe(200);
    expect(emailChannel(res.body)).toMatchObject({
      conversations: 3005, waiting: 2, breached: 0,
      lastActivityAt: expectedLastA,
    });
    const inboxRow = (res.body.inbox || []).find((r: any) => r.conversationId === conv1);
    expect(inboxRow?.visitorName).toBe('Old Winner');
    expect(inboxRow?.visitorEmail).toBe('old@example.com');
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 1, totalConversations: 1,
      scannedLeads: 3009, totalLeads: 3009,
      conversationsTruncated: false, leadsTruncated: false, truncated: false,
    });
    // The narrowing itself: attachment candidates + queued
    // candidates + 1 aggregate row, not 3009 rows of fat metadata.
    expect(stats.leadRows).toBeLessThanOrEqual(12);
    expect(stats.metadataChars).toBeLessThan(2000);
  });

  it('overview keeps the full lead scan and agrees on the email channel', async () => {
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({ scannedLeads: 3009, totalLeads: 3009, truncated: false });
    expect(emailChannel(res.body)).toMatchObject({
      conversations: 3005, waiting: 2, lastActivityAt: expectedLastA,
    });
  });

  it('past the 50k window: outside lead counts for nothing, truncated honest, rows still narrow', async () => {
    stats.leadRows = 0;
    const res = await request('/api/autopilot/channels', tokenBig);
    expect(res.status).toBe(200);
    expect(emailChannel(res.body)).toMatchObject({
      conversations: 1, waiting: 1, lastActivityAt: expectedLastBig,
    });
    const inboxRow = (res.body.inbox || []).find((r: any) => r.conversationId === convBig);
    expect(inboxRow?.visitorName).toBe('Big In');
    expect(res.body.truncated).toBe(true);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 1, totalConversations: 1,
      scannedLeads: 50_000, totalLeads: 50_003,
      conversationsTruncated: false, leadsTruncated: true, truncated: true,
    });
    expect(stats.leadRows).toBeLessThanOrEqual(6);
  });
});
