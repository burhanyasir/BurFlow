import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';

// sup1432 (Team 2 dashboard, candidates from hunt-1353): verify the
// queued follow-up payload and the copilot draft message window.
// Both were real, in two different ways:
// 1. Overview shipped EVERY queued follow-up draft and EVERY due
//    plan item (full draft text) on each hub load — the lead scan
//    bound is 50k, so a busy owner got an unbounded payload and the
//    page rendered every queued card. The page only reads the due
//    COUNT. Fix: due + queuedItems cap at the top 50 like the
//    dash1353 inbox/SLA lists, dueTotal/queued carry the pre-cap
//    counts, page counts from the totals and says "Showing 50 of N".
// 2. Copilot read listByConversation(id, 1, 500) — page 1 is the
//    OLDEST 500 (sequence ASC). Past 500 messages the drafts,
//    topic and waitingOn came from message ~500, not the latest:
//    a visitor who just wrote "refund, broken" at message 602 got
//    pricing nudge drafts and waitingOn=visitor. Fix: latest-500
//    window (repo listLatestByConversation), messageWindow
//    {total, shown, truncated} on the response, page says so.

describe('autopilot overview payload cap + copilot latest window (sup1432)', () => {
  const SECRET = 'sup1432-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;
  let tenantId: string;
  let messageRepo: any;
  let longConvId: string;
  let smallConvId: string;

  async function request(method: string, path: string, body?: any) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
          },
        );
        if (body !== undefined) r.write(JSON.stringify(body));
        r.end();
      });
    });
  }

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const conversationRepo = new ConversationRepository(db);
    messageRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const widgetConfigRepo = new WidgetConfigRepository(db);

    const owner = userRepo.create({ email: 'sup1432@test.example', password: 'password123', name: 'Owner' });
    tenantId = tenantRepo.create({ name: 'Sup1432', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    // 60 queued drafts waiting for approval.
    for (let i = 1; i <= 60; i += 1) {
      leadRepo.create({
        tenantId, sessionId: `sess-queued-${i}`, email: `queued${i}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat',
        metadata: {
          consent: true,
          autopilot: { status: 'queued', channel: 'email', draft: `queued draft ${i}`, subject: 'Following up' },
        },
      } as any);
    }
    // 60 due (not yet queued) follow-ups, old enough to be due.
    for (let i = 1; i <= 60; i += 1) {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-due-${i}`, email: `due${i}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata: { consent: true },
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(now - 60 * DAY), iso(now - 60 * DAY), lead.id);
    }

    // Long chat: pricing at the start, refund complaint at 602.
    const longConv = conversationRepo.create(tenantId, 'sess-long');
    longConvId = longConv.id;
    messageRepo.create({
      conversationId: longConvId, tenantId, role: 'user',
      content: 'what is the price?', sequenceNumber: 1,
    });
    for (let seq = 2; seq <= 601; seq += 1) {
      messageRepo.create({
        conversationId: longConvId, tenantId, role: 'assistant',
        content: `filler ${seq}`, sequenceNumber: seq,
      });
    }
    messageRepo.create({
      conversationId: longConvId, tenantId, role: 'user',
      content: 'it is broken, I want a refund', sequenceNumber: 602,
    });

    const smallConv = conversationRepo.create(tenantId, 'sess-small');
    smallConvId = smallConv.id;
    messageRepo.create({
      conversationId: smallConvId, tenantId, role: 'user',
      content: 'hello, how much does it cost?', sequenceNumber: 1,
    });

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('overview caps queuedItems at 50 and queued carries the full count', async () => {
    const res = await request('GET', '/api/autopilot/overview');
    expect(res.status).toBe(200);
    expect(res.body.followups.queued).toBe(60);
    expect(res.body.followups.queuedItems.length).toBe(50);
  });

  it('overview caps due at 50 and dueTotal carries the full count', async () => {
    const res = await request('GET', '/api/autopilot/overview');
    expect(res.body.followups.dueTotal).toBe(60);
    expect(res.body.followups.due.length).toBe(50);
    // Scan honesty untouched: nothing past the scan bound here.
    expect(res.body.truncated).toBe(false);
  });

  it('copilot drafts come from the latest messages, not the oldest 500', async () => {
    const res = await request('POST', `/api/autopilot/copilot/${longConvId}`, { tone: 'friendly' });
    expect(res.status).toBe(200);
    expect(res.body.waitingOn).toBe('team');
    expect(res.body.topic).toBe('support');
    expect(res.body.messageWindow).toEqual({ total: 602, shown: 500, truncated: true });
  });

  it('copilot window is exact (not truncated) for a short chat', async () => {
    const res = await request('POST', `/api/autopilot/copilot/${smallConvId}`, { tone: 'friendly' });
    expect(res.status).toBe(200);
    expect(res.body.waitingOn).toBe('team');
    expect(res.body.messageWindow).toEqual({ total: 1, shown: 1, truncated: false });
  });

  it('repo listLatestByConversation returns the last N in sequence order with total', () => {
    expect(typeof messageRepo.listLatestByConversation).toBe('function');
    const { messages, total } = messageRepo.listLatestByConversation(longConvId, 3);
    expect(total).toBe(602);
    expect(messages.map((m: any) => m.sequenceNumber)).toEqual([600, 601, 602]);
  });

  it('hub page counts from totals and says showing-of for queued drafts', () => {
    const page = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx'),
      'utf8',
    );
    expect(page).toContain('dueTotal');
    expect(page).toMatch(/Showing \{queued\.length\} of \{/);
  });

  it('hub page says when copilot drafts cover only the latest messages', () => {
    const page = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx'),
      'utf8',
    );
    expect(page).toContain('messageWindow');
    expect(page).toMatch(/latest \{.*messageWindow/);
  });
});
