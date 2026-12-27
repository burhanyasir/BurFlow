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

// sup1632 (dashboard): GET /autopilot/sla spread computeSla(...)
// whole — every SLA row up to the 5k conversation scan bound,
// while overview already capped sla.rows at the top 50 +
// rowsTotal (dash1353) and hunt1553 capped followups plan/run
// the same way. No frontend consumer calls /sla (hub reads
// overview sla.summary only), so capping rows cannot undercount
// a page. Fix: same top-50 cap + rowsTotal + explicit
// rowsCapped on /sla, and rowsCapped beside overview's existing
// cap. computeSla sorts breached/at-risk first, so the capped
// list keeps the most urgent rows; summary counts and scan
// truncated/scan honesty are computed pre-cap and unchanged —
// a capped list never poses as complete.

describe('sla rows payload cap (sup1632)', () => {
  const SECRET = 'sup1632-test-secret';
  let db: any;
  let app: express.Express;
  let token: string;
  let smallToken: string;

  async function request(path: string, tok: string) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method: 'GET',
            headers: { Authorization: `Bearer ${tok}` },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
          },
        );
        r.end();
      });
    });
  }

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const conversationRepo = new ConversationRepository(db);
    const messageRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const widgetConfigRepo = new WidgetConfigRepository(db);
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();

    const mkTenant = (label: string) => {
      const owner = userRepo.create({ email: `${label}@sup1632.test`, password: 'password123', name: label });
      const tenantId = tenantRepo.create({ name: `Sup1632 ${label}`, ownerId: owner.id }).id;
      const tok = jwt.sign(
        { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
        SECRET, { expiresIn: '1h' },
      );
      return { tenantId, tok };
    };
    // Visitor-waiting conversation; waitingMinutes grows with age.
    const seedWaiting = (tenantId: string, sessionId: string, ageMinutes: number) => {
      const c = conversationRepo.create(tenantId, sessionId);
      const msg = messageRepo.create({
        conversationId: c.id, tenantId, role: 'user',
        content: 'still waiting', sequenceNumber: 1,
      });
      db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
        .run(iso(now - ageMinutes * 60_000), msg.id);
      return c.id;
    };

    const big = mkTenant('big');
    token = big.tok;
    // 60 waiting conversations, ages 61..120 minutes: all past a
    // typical first-response target, oldest = most urgent.
    for (let i = 1; i <= 60; i += 1) seedWaiting(big.tenantId, `sess-big-${i}`, 60 + i);

    const small = mkTenant('small');
    smallToken = small.tok;
    seedWaiting(small.tenantId, 'sess-small-1', 90);
    seedWaiting(small.tenantId, 'sess-small-2', 30);

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('GET /sla caps rows at 50 with rowsTotal + rowsCapped', async () => {
    const res = await request('/api/autopilot/sla', token);
    expect(res.status).toBe(200);
    expect(res.body.rows.length).toBe(50);
    expect(res.body.rowsTotal).toBe(60);
    expect(res.body.rowsCapped).toBe(true);
  });

  it('summary + scan honesty stay pre-cap and unchanged', async () => {
    const res = await request('/api/autopilot/sla', token);
    expect(res.status).toBe(200);
    // Summary counts every scanned row, not just the capped list.
    expect(res.body.summary.total).toBe(60);
    expect(res.body.summary.breached + res.body.summary.atRisk + res.body.summary.waiting).toBe(60);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan.scannedConversations).toBe(60);
    expect(res.body.scan.totalConversations).toBe(60);
    // Most urgent first: capped list is the longest-waiting rows.
    const waits = res.body.rows.map((r: any) => r.waitingMinutes);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(70);
  });

  it('small tenant stays exact and uncapped', async () => {
    const res = await request('/api/autopilot/sla', smallToken);
    expect(res.status).toBe(200);
    expect(res.body.rows.length).toBe(2);
    expect(res.body.rowsTotal).toBe(2);
    expect(res.body.rowsCapped).toBe(false);
    expect(res.body.summary.total).toBe(2);
  });

  it('overview sla carries rowsCapped beside its existing cap', async () => {
    const res = await request('/api/autopilot/overview', token);
    expect(res.status).toBe(200);
    expect(res.body.sla.rows.length).toBe(50);
    expect(res.body.sla.rowsTotal).toBe(60);
    expect(res.body.sla.rowsCapped).toBe(true);
    expect(res.body.sla.summary.total).toBe(60);
  });
});
