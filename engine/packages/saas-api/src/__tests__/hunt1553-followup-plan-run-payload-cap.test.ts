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

// hunt1553 (dashboard): sup1432 capped the overview followups
// payload (due/queuedItems top 50 + dueTotal/queued), but the two
// sibling surfaces that build the same plan shipped it whole:
// GET /followups/plan spread planFollowups verbatim (every due
// draft + every excluded row) and POST /followups/run returned
// due/excluded (preview) or queued/excluded (queue) unbounded.
// The lead scan bound is 50k, so a busy owner got tens of
// thousands of full draft texts in one response, with no total
// to tell a capped list from a complete one. Fix: same top-50
// cap + pre-cap totals + explicit capped flags on both routes.
// The queue ACTION is not capped — every due draft is still
// queued; only the response list is. The hub page counted
// res.queued.length, so it now counts queuedTotal.

describe('followups plan/run payload caps (hunt1553)', () => {
  const SECRET = 'hunt1553-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;
  let smallToken: string;

  async function request(method: string, path: string, tok: string, body?: any) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method,
            headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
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
    const messageRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const widgetConfigRepo = new WidgetConfigRepository(db);

    const owner = userRepo.create({ email: 'hunt1553@test.example', password: 'password123', name: 'Owner' });
    const tenantId = tenantRepo.create({ name: 'Hunt1553', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const seedDue = (tid: string, i: number) => {
      const lead = leadRepo.create({
        tenantId: tid, sessionId: `sess-due-${tid}-${i}`, email: `due${i}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata: { consent: true },
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(now - 60 * DAY), iso(now - 60 * DAY), lead.id);
    };
    const seedExcluded = (tid: string, i: number) => {
      leadRepo.create({
        tenantId: tid, sessionId: `sess-excl-${tid}-${i}`, email: `excl${i}@example.com`,
        qualificationStatus: 'disqualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata: { consent: true },
      } as any);
    };
    // 60 due + 60 excluded: both lists past the top-50 cap.
    for (let i = 1; i <= 60; i += 1) { seedDue(tenantId, i); seedExcluded(tenantId, i); }

    // Small tenant: under the cap, lists must stay exact.
    const smallOwner = userRepo.create({ email: 'hunt1553-small@test.example', password: 'password123', name: 'Small' });
    const smallTenantId = tenantRepo.create({ name: 'Hunt1553Small', ownerId: smallOwner.id }).id;
    smallToken = jwt.sign(
      { sub: smallOwner.id, email: smallOwner.email, name: 'Small', tenantId: smallTenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    seedDue(smallTenantId, 1); seedDue(smallTenantId, 2); seedExcluded(smallTenantId, 1);

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('GET /followups/plan caps due/excluded at 50 with totals + capped flags', async () => {
    const res = await request('GET', '/api/autopilot/followups/plan', token);
    expect(res.status).toBe(200);
    expect(res.body.due.length).toBe(50);
    expect(res.body.dueTotal).toBe(60);
    expect(res.body.dueCapped).toBe(true);
    expect(res.body.excluded.length).toBe(50);
    expect(res.body.excludedTotal).toBe(60);
    expect(res.body.excludedCapped).toBe(true);
    // Scan honesty untouched: nothing past the scan bound here.
    expect(res.body.truncated).toBe(false);
  });

  it('POST /followups/run preview caps due/excluded the same way', async () => {
    const res = await request('POST', '/api/autopilot/followups/run', token, { mode: 'preview' });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('preview');
    expect(res.body.queued).toEqual([]);
    expect(res.body.queuedTotal).toBe(0);
    expect(res.body.due.length).toBe(50);
    expect(res.body.dueTotal).toBe(60);
    expect(res.body.dueCapped).toBe(true);
    expect(res.body.excluded.length).toBe(50);
    expect(res.body.excludedTotal).toBe(60);
    expect(res.body.excludedCapped).toBe(true);
  });

  it('small tenant plan stays exact and uncapped', async () => {
    const res = await request('GET', '/api/autopilot/followups/plan', smallToken);
    expect(res.status).toBe(200);
    expect(res.body.due.length).toBe(2);
    expect(res.body.dueTotal).toBe(2);
    expect(res.body.dueCapped).toBe(false);
    expect(res.body.excluded.length).toBe(1);
    expect(res.body.excludedTotal).toBe(1);
    expect(res.body.excludedCapped).toBe(false);
  });

  it('queue run caps the response list but still queues every due draft', async () => {
    const config = await request('PUT', '/api/autopilot/config', token, {
      followup: { enabled: true, autoQueue: true, minLeadScore: 30 },
    });
    expect(config.status).toBe(200);

    const res = await request('POST', '/api/autopilot/followups/run', token, { mode: 'queue' });
    expect(res.status).toBe(200);
    expect(res.body.queued.length).toBe(50);
    expect(res.body.queuedTotal).toBe(60);
    expect(res.body.queuedCapped).toBe(true);
    expect(res.body.excluded.length).toBe(50);
    expect(res.body.excludedTotal).toBe(60);
    expect(res.body.excludedCapped).toBe(true);

    // The action itself was not capped: all 60 are really queued.
    const overview = await request('GET', '/api/autopilot/overview', token);
    expect(overview.status).toBe(200);
    expect(overview.body.followups.queued).toBe(60);
    expect(overview.body.followups.dueTotal).toBe(0);
  });

  it('hub page counts the queue run from queuedTotal, not the capped list', () => {
    const page = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx'),
      'utf8',
    );
    expect(page).toContain('queuedTotal');
    expect(page).not.toContain('res.queued.length');
  });
});
