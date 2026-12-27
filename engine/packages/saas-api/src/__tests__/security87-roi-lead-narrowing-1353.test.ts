/**
 * Security87 (hunt1353 Team6): ROI lead narrowing — the ROI
 * consumers of loadEntries (GET /reports/roi, dry-run, scheduled/
 * manual send) narrowed DB-side; overview/plan/queue keep the
 * full scan.
 *
 * security84 budgeted every loadEntries route; security85
 * candidate-narrowed /sla, security86 /channels. ROI was next:
 * buildRoiReport reads the lead list only for period-cohort
 * counts (created in period, sales-qualified, per-source) plus
 * three metadata arms over the scanned newest-50k window
 * (booking requested in period, autopilot-queued now, follow-up
 * sent in period) — yet every ROI read paged 50k leads with
 * metadata and JSON-parsed every row, even for a 7-day report
 * on a tenant whose leads are all cold.
 *
 * Fix shape pinned here (security83/85/86 class): attachment
 * candidates for entries (security85) + a DB summary over the
 * SAME newest-50k window. Period/qualified/source are plain
 * columns (exact aggregate); the metadata arms narrow by
 * literal superset ('booking' / 'queued' / 'lastSentAt' — a
 * true hit always carries the literal, app writes are
 * JSON.stringify, legacy spacing included) and each candidate
 * is verified by exact JSON parse replicating buildRoiReport,
 * so nested decoys, note text, declined/cancelled and
 * pre-period requests never count. Window/truncated/scan and
 * every report field stay byte-identical; a lead older than
 * the window counts for nothing, exactly as the full scan.
 * Overview keeps the full scan and must agree.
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

const SECRET = 'security87-test-secret';
const DAY = 86_400_000;
let db: any;
let app: express.Express;
let server: any;
let base = '';
let tokenA = '';
let tokenBig = '';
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

async function request(path: string, tok: string, init?: RequestInit) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
  });
  return { status: res.status, body: await res.json() as any };
}
const stripTime = (r: any) => ({ ...r, generatedAt: 'T' });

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
      email: `${label}@security87.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec87 ${label}`, ownerId: owner.id }).id;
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
     VALUES (?, ?, ?, ?, ?, ?, ?, 5, 'low', ?, ?, ?, ?)`,
  );
  const lead = (
    tenantId: string, id: string,
    opts: {
      metadata?: string; createdMs: number;
      qualification?: string; source?: string; sessionId?: string;
    },
  ) => insertLead.run(
    id, tenantId, opts.sessionId || `sess-${id}`, null,
    `${id}@example.com`, id,
    opts.qualification || 'unqualified', opts.source || 'chat',
    opts.metadata || '{}', iso(opts.createdMs), iso(opts.createdMs),
  );
  const conv = (tenantId: string, sessionId: string, startedMs: number) => {
    const c = conversationRepo.create(tenantId, sessionId);
    db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?')
      .run(iso(startedMs), c.id);
    const msg = messageRepo.create({
      conversationId: c.id, tenantId, role: 'user',
      content: 'hello', sequenceNumber: 1,
    });
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(iso(startedMs), msg.id);
    return c.id;
  };

  // Period = 7 days. Conversations: 2 in period (1 whatsapp), 1 old.
  conv(a.tenantId, 'sess-a-web', now - 1 * DAY);
  conv(a.tenantId, 'whatsapp:+100', now - 2 * DAY);
  conv(a.tenantId, 'sess-a-old', now - 30 * DAY);
  // Period cohort: 3 leads, 2 qualified, sources whatsapp/chat/chat.
  lead(a.tenantId, 'lead-p1', { createdMs: now - 1 * DAY, qualification: 'sales_qualified', source: 'whatsapp', sessionId: 'whatsapp:+100' });
  lead(a.tenantId, 'lead-p2', { createdMs: now - 2 * DAY, qualification: 'sales_qualified', sessionId: 'sess-a-web' });
  lead(a.tenantId, 'lead-p3', { createdMs: now - 3 * DAY });
  // Booking arm: old lead, confirmed request in period -> counts.
  lead(a.tenantId, 'lead-b1', {
    createdMs: now - 60 * DAY,
    metadata: JSON.stringify({ bookingRequests: [{ status: 'confirmed', requestedAt: iso(now - 1 * DAY) }] }),
  });
  // Legacy single booking, completed, no requestedAt, lead in
  // period -> fallback to lead creation -> counts (also cohort).
  lead(a.tenantId, 'lead-b2', {
    createdMs: now - 1 * DAY,
    metadata: JSON.stringify({ booking: { status: 'completed' } }),
  });
  // Never count: declined in period; confirmed pre-period on a
  // period lead; no_show pre-period; nested decoy; note text.
  lead(a.tenantId, 'lead-b3', {
    createdMs: now - 1 * DAY,
    metadata: JSON.stringify({ bookingRequests: [{ status: 'declined', requestedAt: iso(now - 1 * DAY) }] }),
  });
  lead(a.tenantId, 'lead-b4', {
    createdMs: now - 1 * DAY,
    metadata: JSON.stringify({ bookingRequests: [{ status: 'confirmed', requestedAt: iso(now - 20 * DAY) }] }),
  });
  lead(a.tenantId, 'lead-b5', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ booking: { status: 'no_show', requestedAt: iso(now - 20 * DAY) } }),
  });
  lead(a.tenantId, 'lead-b6', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ other: { bookingRequests: [{ status: 'confirmed', requestedAt: iso(now - 1 * DAY) }] } }),
  });
  lead(a.tenantId, 'lead-note', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ note: 'booking queued lastSentAt yesterday' }),
  });
  // Queued arm: 1 true (old lead, legacy spacing), decoys nested
  // + capitalised. Sent arm: 1 in period, 1 pre-period, 1 nested.
  lead(a.tenantId, 'lead-q1', {
    createdMs: now - 40 * DAY,
    metadata: '{ "autopilot" : { "status" : "queued" } }',
  });
  lead(a.tenantId, 'lead-q2', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ other: { status: 'queued' }, autopilot: { status: 'sent' } }),
  });
  lead(a.tenantId, 'lead-q3', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ autopilot: { status: 'Queued' } }),
  });
  lead(a.tenantId, 'lead-s1', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ autopilot: { status: 'sent', lastSentAt: iso(now - 1 * DAY) } }),
  });
  lead(a.tenantId, 'lead-s2', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ autopilot: { status: 'sent', lastSentAt: iso(now - 20 * DAY) } }),
  });
  lead(a.tenantId, 'lead-s3', {
    createdMs: now - 40 * DAY,
    metadata: JSON.stringify({ other: { autopilot: { lastSentAt: iso(now - 1 * DAY) } } }),
  });
  // Cross-tenant period qualified + booking + queued + sent.
  lead(other.tenantId, 'lead-other', {
    createdMs: now - 1 * DAY, qualification: 'sales_qualified',
    metadata: JSON.stringify({
      bookingRequests: [{ status: 'confirmed', requestedAt: iso(now - 1 * DAY) }],
      autopilot: { status: 'queued', lastSentAt: iso(now - 1 * DAY) },
    }),
  });
  // 3000 cold fat leads, created pre-period, no arm literals.
  const fat = JSON.stringify({ notes: 'x'.repeat(2000) });
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i += 1) {
    lead(a.tenantId, `lead-cold-${i}`, {
      metadata: fat, createdMs: now - 30 * DAY - i * 1000,
    });
  }
  db.exec('COMMIT');
  // A expectations (7d): conversations 2, cohort leads = p1,p2,p3,
  // b2,b3,b4 = 6; qualified 2; bookingRequests 2 (b1,b2);
  // queued 1; sent 1; channel leads website 5 / whatsapp 1.

  // Big tenant past the 50k window: oldest lead is period
  // qualified + booking + queued + sent — outside the window it
  // counts for nothing (full-scan semantics).
  conv(big.tenantId, 'sess-big-1', now - 1 * DAY);
  lead(big.tenantId, 'lead-big-outside', {
    createdMs: now - 1 * DAY, qualification: 'sales_qualified',
    metadata: JSON.stringify({
      bookingRequests: [{ status: 'confirmed', requestedAt: iso(now - 1 * DAY) }],
      autopilot: { status: 'queued', lastSentAt: iso(now - 1 * DAY) },
    }),
  });
  // Make it the OLDEST by created_at despite the recent stamps
  // above: window order is created_at, so re-stamp it oldest and
  // give the cold fillers in-between stamps. Its booking/sent
  // stamps stay in-period; only its window position excludes it.
  db.prepare('UPDATE leads SET created_at = ? WHERE id = ?')
    .run(iso(now - 90 * DAY), 'lead-big-outside');
  db.exec('BEGIN');
  for (let i = 0; i < 50_001; i += 1) {
    lead(big.tenantId, `lead-big-cold-${i}`, {
      createdMs: now - 80 * DAY + i * 1000,
    });
  }
  db.exec('COMMIT');
  lead(big.tenantId, 'lead-big-in', {
    createdMs: now - 1 * DAY, qualification: 'sales_qualified', sessionId: 'sess-big-1',
  });
  // Big window (newest 50k of 50003): cohort 1, qualified 1,
  // booking 0, queued 0, sent 0, truncated honest.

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

describe('security87 — ROI lead narrowing', () => {
  it('exact report/scan, only candidates cross into JS', async () => {
    stats.leadRows = 0;
    stats.metadataChars = 0;
    const res = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      periodDays: 7, conversations: 2, leads: 6, qualifiedLeads: 2,
      bookingRequests: 2, followupsQueued: 1, followupsSent: 1,
      truncated: false,
    });
    expect(res.body.report.channelBreakdown).toEqual([
      { channel: 'website', conversations: 1, leads: 5 },
      { channel: 'whatsapp', conversations: 1, leads: 1 },
    ]);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 3, totalConversations: 3,
      scannedLeads: 3016, totalLeads: 3016,
      conversationsTruncated: false, leadsTruncated: false, truncated: false,
    });
    // The narrowing itself: attachment candidates + metadata-arm
    // candidates + 1 aggregate row, not 3016 rows of fat metadata.
    expect(stats.leadRows).toBeLessThanOrEqual(24);
    expect(stats.metadataChars).toBeLessThan(4000);
  });

  it('dry-run agrees and stays narrow', async () => {
    stats.leadRows = 0;
    stats.metadataChars = 0;
    const roi = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    stats.leadRows = 0;
    stats.metadataChars = 0;
    const dry = await request('/api/autopilot/reports/run', tokenA, {
      method: 'POST', body: JSON.stringify({ dryRun: true }),
    });
    expect(dry.status).toBe(200);
    // Default config period is 7 days: same report as /reports/roi.
    expect(stripTime(dry.body.report)).toEqual(stripTime(roi.body.report));
    expect(dry.body.text).toContain('Booking requests: 2');
    expect(stats.leadRows).toBeLessThanOrEqual(24);
    expect(stats.metadataChars).toBeLessThan(4000);
  });

  it('overview keeps the full lead scan and agrees on the ROI report', async () => {
    const roi = await request('/api/autopilot/reports/roi?periodDays=7', tokenA);
    const res = await request('/api/autopilot/overview', tokenA);
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({ scannedLeads: 3016, totalLeads: 3016, truncated: false });
    expect(stripTime(res.body.roi)).toEqual(stripTime(roi.body.report));
  });

  it('past the 50k window: outside lead counts for nothing, truncated honest, rows still narrow', async () => {
    stats.leadRows = 0;
    const res = await request('/api/autopilot/reports/roi?periodDays=7', tokenBig);
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      conversations: 1, leads: 1, qualifiedLeads: 1,
      bookingRequests: 0, followupsQueued: 0, followupsSent: 0,
      truncated: true,
    });
    expect(res.body.text).toContain('Partial report');
    expect(res.body.truncated).toBe(true);
    expect(res.body.scan).toMatchObject({
      scannedConversations: 1, totalConversations: 1,
      scannedLeads: 50_000, totalLeads: 50_003,
      conversationsTruncated: false, leadsTruncated: true, truncated: true,
    });
    expect(stats.leadRows).toBeLessThanOrEqual(8);
  });
});
