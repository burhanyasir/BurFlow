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
import { buildRoiReport, renderRoiReportText } from '../services/copilot-autopilot';

// hunt0353 (Team 2 dashboard): loadEntries read only page 1 at
// MAX_CONVERSATIONS/MAX_LEADS = 500 (newest-first) and discarded the
// repo totals, so plan/ROI/SLA/channels were computed over the newest
// 500 with no truncated flag. Past 500 leads the oldest due follow-ups
// (the ones most overdue) vanished from the plan; past 500
// conversations the oldest breached SLA rows vanished and ROI period
// counts undercounted — all presented as exact. Same class sup0232
// fixed for the follow-up queue (scan paged + truncated flag).
describe('autopilot loadEntries scan past newest 500 (hunt0353)', () => {
  const SECRET = 'hunt0353-test-secret';
  const DAY = 86_400_000;
  let db: any;
  let app: express.Express;
  let token: string;
  let smallToken: string;
  let bigToken: string;
  const oldDueLeadIds: string[] = [];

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

    const owner = userRepo.create({ email: 'hunt0353@test.example', password: 'password123', name: 'Owner' });
    const tenantId = tenantRepo.create({ name: 'Hunt0353', ownerId: owner.id }).id;
    token = jwt.sign(
      { sub: owner.id, email: owner.email, name: 'Owner', tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const mkLead = (key: string, createdMs: number, overrides: Record<string, unknown> = {}) => {
      const lead = leadRepo.create({
        tenantId, sessionId: `sess-${key}`, email: `${key}@example.com`, name: key,
        qualificationStatus: 'marketing_qualified', leadScore: 10, buyingIntent: 'low',
        source: 'chat', metadata: {}, ...overrides,
      } as any);
      db.prepare('UPDATE leads SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(iso(createdMs), iso(createdMs), lead.id);
      return lead;
    };

    // Oldest rows are the ones the owner most needs: 3 due follow-ups.
    for (let i = 1; i <= 3; i += 1) {
      const lead = mkLead(`old-due-${i}`, now - 60 * DAY, {
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        metadata: { consent: true },
      });
      oldDueLeadIds.push(lead.id);
    }
    // 505 fresh low-score leads (in the 7-day ROI period, not due)
    // push the old due leads out of a newest-500 scan.
    for (let i = 1; i <= 505; i += 1) {
      mkLead(`fresh-${String(i).padStart(4, '0')}`, now - i * 1000);
    }

    // 3 oldest conversations breached SLA (visitor waiting 2h, no reply).
    for (let i = 1; i <= 3; i += 1) {
      const conv = conversationRepo.create(tenantId, `sess-breached-${i}`);
      const msg = messageRepo.create({
        conversationId: conv.id, tenantId, role: 'user',
        content: 'still waiting', sequenceNumber: 1,
      });
      db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?')
        .run(iso(now - 2 * 60 * 60 * 1000), conv.id);
      db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
        .run(iso(now - 2 * 60 * 60 * 1000), msg.id);
    }
    // 505 fresh conversations push the breached ones out of newest-500.
    for (let i = 1; i <= 505; i += 1) {
      const conv = conversationRepo.create(tenantId, `sess-fresh-${i}`);
      db.prepare('UPDATE conversations SET started_at = ? WHERE id = ?')
        .run(iso(now - i * 1000), conv.id);
    }

    // Small tenant neighbour: exact counts, truncated=false.
    const smallOwner = userRepo.create({ email: 'small0353@test.example', password: 'password123', name: 'Small' });
    const smallTenantId = tenantRepo.create({ name: 'Small0353', ownerId: smallOwner.id }).id;
    smallToken = jwt.sign(
      { sub: smallOwner.id, email: smallOwner.email, name: 'Small', tenantId: smallTenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    leadRepo.create({
      tenantId: smallTenantId, sessionId: 'sess-small', email: 'small@example.com',
      qualificationStatus: 'marketing_qualified', leadScore: 10, buyingIntent: 'low',
      source: 'chat', metadata: {},
    } as any);
    conversationRepo.create(smallTenantId, 'sess-small');

    // Past-bound tenant: more conversations than the scan bound, so
    // truncated must say so instead of posing as complete.
    const bigOwner = userRepo.create({ email: 'big0353@test.example', password: 'password123', name: 'Big' });
    const bigTenantId = tenantRepo.create({ name: 'Big0353', ownerId: bigOwner.id }).id;
    bigToken = jwt.sign(
      { sub: bigOwner.id, email: bigOwner.email, name: 'Big', tenantId: bigTenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    for (let i = 1; i <= 5001; i += 1) {
      conversationRepo.create(bigTenantId, `sess-big-${i}`);
    }

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('overview plan includes due follow-ups older than the newest 500 leads', async () => {
    const res = await request('GET', '/api/autopilot/overview', token);
    expect(res.status).toBe(200);
    const dueIds = res.body.followups.due.map((d: any) => d.leadId);
    for (const id of oldDueLeadIds) expect(dueIds).toContain(id);
    expect(res.body.truncated).toBe(false);
    expect(res.body.scan.totalLeads).toBe(508);
    expect(res.body.scan.scannedLeads).toBe(508);
    expect(res.body.scan.totalConversations).toBe(508);
    expect(res.body.scan.scannedConversations).toBe(508);
  });

  it('overview SLA + ROI count conversations/leads past the newest 500', async () => {
    const res = await request('GET', '/api/autopilot/overview', token);
    expect(res.body.sla.summary.total).toBe(508);
    expect(res.body.sla.summary.breached).toBe(3);
    expect(res.body.roi.conversations).toBe(508);
    expect(res.body.roi.leads).toBe(505);
    expect(res.body.roi.truncated).toBe(false);
    const website = res.body.channels.find((c: any) => c.id === 'website');
    expect(website.conversations).toBe(508);
  });

  it('/sla, /channels, /followups/plan and preview carry the same scan honesty', async () => {
    const sla = await request('GET', '/api/autopilot/sla', token);
    expect(sla.body.summary.total).toBe(508);
    expect(sla.body.summary.breached).toBe(3);
    expect(sla.body.truncated).toBe(false);

    const channels = await request('GET', '/api/autopilot/channels', token);
    expect(channels.body.channels.find((c: any) => c.id === 'website').conversations).toBe(508);
    expect(channels.body.truncated).toBe(false);

    const plan = await request('GET', '/api/autopilot/followups/plan', token);
    for (const id of oldDueLeadIds) {
      expect(plan.body.due.map((d: any) => d.leadId)).toContain(id);
    }
    expect(plan.body.truncated).toBe(false);

    const preview = await request('POST', '/api/autopilot/followups/run', token, { mode: 'preview' });
    for (const id of oldDueLeadIds) {
      expect(preview.body.due.map((d: any) => d.leadId)).toContain(id);
    }
    expect(preview.body.truncated).toBe(false);
  });

  it('/reports/roi counts past 500 and flags truncation honestly', async () => {
    const res = await request('GET', '/api/autopilot/reports/roi', token);
    expect(res.body.report.conversations).toBe(508);
    expect(res.body.report.leads).toBe(505);
    expect(res.body.report.truncated).toBe(false);
    expect(res.body.truncated).toBe(false);
  });

  it('small tenant stays exact with truncated=false', async () => {
    const res = await request('GET', '/api/autopilot/overview', smallToken);
    expect(res.status).toBe(200);
    expect(res.body.truncated).toBe(false);
    expect(res.body.sla.summary.total).toBe(1);
    expect(res.body.roi.leads).toBe(1);
    expect(res.body.scan.totalLeads).toBe(1);
    expect(res.body.scan.totalConversations).toBe(1);
  });

  it('past the scan bound, truncated=true with scanned/total surfaced', async () => {
    const res = await request('GET', '/api/autopilot/overview', bigToken);
    expect(res.status).toBe(200);
    expect(res.body.truncated).toBe(true);
    expect(res.body.scan.conversationsTruncated).toBe(true);
    expect(res.body.scan.totalConversations).toBe(5001);
    expect(res.body.scan.scannedConversations).toBe(5000);
    expect(res.body.roi.truncated).toBe(true);
    expect(res.body.sla.truncated).toBe(true);
  });

  it('ROI report text says partial when truncated, silent when complete', () => {
    const base = {
      entries: [], leads: [], periodDays: 7, avgDealValue: null,
      closeRatePct: null, monthlyCost: null, currency: 'USD',
    };
    const partial = buildRoiReport({ ...base, truncated: true });
    expect(partial.truncated).toBe(true);
    expect(renderRoiReportText(partial, 'Acme')).toMatch(/partial|newest/i);
    const complete = buildRoiReport({ ...base });
    expect(complete.truncated).toBe(false);
    expect(renderRoiReportText(complete, 'Acme')).not.toMatch(/partial/i);
  });
});
