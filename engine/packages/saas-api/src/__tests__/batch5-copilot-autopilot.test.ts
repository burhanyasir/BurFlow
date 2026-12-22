import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import {
  createCopilotAutopilotRoutes, getAutopilotConfig, saveAutopilotConfig,
  runDueAutopilotForTenant, AutopilotDeps,
} from '../routes/copilot-autopilot';
import {
  PresenceStore, buildCopilotDrafts, buildRoiReport, computeSla,
  nextReportRun, planFollowups, renderRoiReportText, sanitizeAutopilotConfig, DEFAULT_AUTOPILOT_CONFIG,
} from '../services/copilot-autopilot';

const TEST_DB = join(__dirname, '__test_batch5_autopilot__.db');
const SECRET = 'batch5-test-secret';

let db: any;
let deps: AutopilotDeps;
let app: express.Express;
let tenantA: string;
let tenantB: string;
let tokenA: string;
let tokenB: string;
let viewerToken: string;
let convA: string;
let grantedLeadId: string;
let unknownLeadId: string;
const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  deps = {
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo,
    sendEmail: async (payload) => { sentEmails.push(payload); },
    whatsappConfiguredFor: () => false,
  };

  const ownerA = userRepo.create({ email: 'a@batch5.test', password: 'password123', name: 'Owner A' });
  const ownerB = userRepo.create({ email: 'b@batch5.test', password: 'password123', name: 'Owner B' });
  tenantA = tenantRepo.create({ name: 'Batch5 A', ownerId: ownerA.id }).id;
  tenantB = tenantRepo.create({ name: 'Batch5 B', ownerId: ownerB.id }).id;
  tokenA = jwt.sign({ sub: ownerA.id, email: ownerA.email, name: 'Owner A', tenantId: tenantA, role: 'owner' }, SECRET, { expiresIn: '1h' });
  tokenB = jwt.sign({ sub: ownerB.id, email: ownerB.email, name: 'Owner B', tenantId: tenantB, role: 'owner' }, SECRET, { expiresIn: '1h' });
  viewerToken = jwt.sign({ sub: 'not-a-member', email: 'v@batch5.test', tenantId: tenantA, role: 'owner' }, SECRET, { expiresIn: '1h' });

  const conv = conversationRepo.create(tenantA, 'web-session-1');
  convA = conv.id;
  messageRepo.create({ conversationId: conv.id, tenantId: tenantA, role: 'user', content: 'How much does the pro plan cost?', sequenceNumber: 1 });
  const wa = conversationRepo.create(tenantA, 'whatsapp:15551234567');
  messageRepo.create({ conversationId: wa.id, tenantId: tenantA, role: 'user', content: 'Can I book a demo tomorrow?', sequenceNumber: 1 });

  const granted = leadRepo.create({
    tenantId: tenantA, sessionId: 'web-session-1', conversationId: conv.id,
    email: 'granted@lead.test', name: 'Gina Granted', qualificationStatus: 'sales_qualified',
    leadScore: 85, buyingIntent: 'high', source: 'chat', metadata: { consent: true },
  });
  grantedLeadId = granted.id;
  unknownLeadId = leadRepo.create({
    tenantId: tenantA, sessionId: 'web-session-2', email: 'unknown@lead.test', name: 'Uma Unknown',
    qualificationStatus: 'marketing_qualified', leadScore: 70, buyingIntent: 'high', source: 'chat', metadata: {},
  }).id;
  leadRepo.create({
    tenantId: tenantA, sessionId: 'web-session-3', email: 'optout@lead.test',
    qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
    metadata: { optOut: true },
  });
  leadRepo.create({
    tenantId: tenantA, sessionId: 'web-session-4', email: 'dq@lead.test',
    qualificationStatus: 'disqualified', leadScore: 90, buyingIntent: 'high', source: 'chat', metadata: { consent: true },
  });

  widgetConfigRepo.upsert(tenantA, {
    companyName: 'Batch5 A',
    notificationEmail: 'ops@batch5.test',
    slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/SECRET',
  } as any);

  app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
});

afterAll(() => {
  if (db) db.close();
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('pure builders', () => {
  it('copilot drafts flag pricing risk and quote no invented figure', () => {
    const result = buildCopilotDrafts(
      { id: 'c1', tenantId: 't', sessionId: 's', startedAt: new Date().toISOString(), messageCount: 1, status: 'active', sessionState: 'ai_managed' } as any,
      [{ id: 'm1', conversationId: 'c1', tenantId: 't', role: 'user', content: 'What is the price?', sequenceNumber: 1, createdAt: new Date().toISOString() }] as any,
      null,
    );
    expect(result.topic).toBe('pricing');
    expect(result.drafts).toHaveLength(3);
    expect(result.riskFlags.join(' ')).toMatch(/confirm the exact figure/);
    for (const draft of result.drafts) expect(draft.text).not.toMatch(/\$\d|\d+\s*(USD|dollars)/);
  });

  it('SLA marks old unanswered visitor messages breached', () => {
    const now = new Date('2026-12-16T12:00:00.000Z');
    const sla = computeSla([{
      conversation: { id: 'c1', tenantId: 't', sessionId: 'whatsapp:1', startedAt: '2026-12-16T10:00:00.000Z', messageCount: 1, status: 'active', sessionState: 'ai_managed' } as any,
      messages: [{ id: 'm1', conversationId: 'c1', tenantId: 't', role: 'user', content: 'hello?', sequenceNumber: 1, createdAt: '2026-12-16T11:00:00.000Z' }] as any,
      lead: null,
    }], { firstResponseMinutes: 15, resolutionMinutes: 240 }, now);
    expect(sla.rows[0].status).toBe('breached');
    expect(sla.rows[0].channel).toBe('whatsapp');
    expect(sla.summary.breached).toBe(1);
  });

  it('presence goes offline after the heartbeat TTL', () => {
    const store = new PresenceStore();
    const t0 = new Date('2026-12-16T12:00:00.000Z');
    store.heartbeat('t', 'agent-1', { name: 'Agent One', status: 'available' }, t0);
    expect(store.list('t', new Date(t0.getTime() + 30_000))[0].status).toBe('available');
    expect(store.list('t', new Date(t0.getTime() + 120_000))[0].status).toBe('offline');
    expect(store.list('other-tenant', t0)).toEqual([]);
  });

  it('follow-up plan excludes opt-out, disqualified and low-score leads with reasons', () => {
    const base = { tenantId: 't', sessionId: 's', qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high', source: 'chat', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as any;
    const plan = planFollowups([
      { lead: { ...base, id: 'l1', email: 'a@x.test', metadata: { optOut: true } }, conversation: null, messages: [] },
      { lead: { ...base, id: 'l2', email: 'b@x.test', qualificationStatus: 'disqualified', metadata: {} }, conversation: null, messages: [] },
      { lead: { ...base, id: 'l3', email: 'c@x.test', leadScore: 5, metadata: {} }, conversation: null, messages: [] },
      { lead: { ...base, id: 'l4', email: 'd@x.test', metadata: { consent: true } }, conversation: null, messages: [] },
    ], DEFAULT_AUTOPILOT_CONFIG.followup);
    expect(plan.due.map((d) => d.leadId)).toEqual(['l4']);
    expect(plan.due[0].requiresApproval).toBe(true);
    expect(plan.excluded.map((e) => e.reason)).toEqual(expect.arrayContaining(['opted_out', 'disqualified', 'below_min_lead_score']));
  });

  it('ROI money stays null without tenant inputs, computes with them', () => {
    const lead = {
      id: 'l1', tenantId: 't', sessionId: 's', qualificationStatus: 'sales_qualified', leadScore: 90,
      buyingIntent: 'high', source: 'chat', metadata: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as any;
    const bare = buildRoiReport({ entries: [], leads: [lead], periodDays: 7, avgDealValue: null, closeRatePct: null, monthlyCost: null, currency: 'USD' });
    expect(bare.qualifiedLeads).toBe(1);
    expect(bare.roiPct).toBeNull();
    expect(bare.missingInputs).toEqual(expect.arrayContaining(['avgDealValue', 'closeRatePct', 'monthlyCost']));
    const full = buildRoiReport({ entries: [], leads: [lead], periodDays: 30, avgDealValue: 1000, closeRatePct: 50, monthlyCost: 100, currency: 'USD' });
    expect(full.estimatedPipeline).toBe(1000);
    expect(full.expectedRevenue).toBe(500);
    expect(full.roiPct).toBe(400);
  });

  it('next report run is strictly after now for weekly and monthly', () => {
    const from = new Date('2026-12-16T09:00:00.000Z'); // Wednesday
    const weekly = nextReportRun({ cadence: 'weekly', hourUtc: 8, weekday: 1, dayOfMonth: 1 }, from);
    expect(weekly.getUTCDay()).toBe(1);
    expect(weekly.getTime()).toBeGreaterThan(from.getTime());
    const monthly = nextReportRun({ cadence: 'monthly', hourUtc: 8, weekday: 1, dayOfMonth: 1 }, from);
    expect(monthly.toISOString()).toBe('2027-01-01T08:00:00.000Z');
  });

  it('config sanitizer clamps and drops invalid recipients', () => {
    const config = sanitizeAutopilotConfig({
      sla: { firstResponseMinutes: 99999 },
      roi: { recipients: ['ok@x.test', 'not-an-email', 'ok@x.test'], hourUtc: 99, avgDealValue: -5 },
    });
    expect(config.sla.firstResponseMinutes).toBe(1440);
    expect(config.roi.recipients).toEqual(['ok@x.test']);
    expect(config.roi.hourUtc).toBe(23);
    expect(config.roi.avgDealValue).toBeNull();
  });
});

describe('autopilot API', () => {
  it('requires staff role from the database, not the token claim', async () => {
    const res = await request('GET', '/api/autopilot/overview', undefined, viewerToken);
    expect(res.status).toBe(403);
    const unauth = await request('GET', '/api/autopilot/overview');
    expect(unauth.status).toBe(401);
  });

  it('overview shows channels honestly and never leaks the Slack URL', async () => {
    const res = await request('GET', '/api/autopilot/overview', undefined, tokenA);
    expect(res.status).toBe(200);
    const channels = Object.fromEntries(res.body.channels.map((c: any) => [c.id, c]));
    expect(channels.website.status).toBe('live');
    expect(channels.whatsapp.status).toBe('needs_setup');
    expect(channels.whatsapp.conversations).toBe(1);
    expect(channels.slack.configured).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('hooks.slack.com');
    expect(res.body.inbox.length).toBeGreaterThan(0);
  });

  it('presence heartbeat registers the caller', async () => {
    const res = await request('POST', '/api/autopilot/presence', { status: 'busy', activeConversations: 2 }, tokenA);
    expect(res.status).toBe(200);
    expect(res.body.presence.status).toBe('busy');
    expect(res.body.team).toHaveLength(1);
  });

  it('copilot drafts are tenant-scoped', async () => {
    const ok = await request('POST', `/api/autopilot/copilot/${convA}`, { tone: 'friendly' }, tokenA);
    expect(ok.status).toBe(200);
    expect(ok.body.topic).toBe('pricing');
    expect(ok.body.drafts).toHaveLength(3);
    const cross = await request('POST', `/api/autopilot/copilot/${convA}`, {}, tokenB);
    expect(cross.status).toBe(404);
  });

  it('queueing needs autopilot enabled, then approval enforces consent', async () => {
    const blocked = await request('POST', '/api/autopilot/followups/run', { mode: 'queue' }, tokenA);
    expect(blocked.status).toBe(409);

    const config = await request('PUT', '/api/autopilot/config', {
      followup: { enabled: true, autoQueue: true, minLeadScore: 30 },
      roi: { enabled: true, cadence: 'weekly', recipients: ['owner@batch5.test'], avgDealValue: 1000, closeRatePct: 50, monthlyCost: 100 },
    }, tokenA);
    expect(config.status).toBe(200);
    expect(config.body.config.roi.nextRunAt).toBeTruthy();

    const run = await request('POST', '/api/autopilot/followups/run', { mode: 'queue' }, tokenA);
    expect(run.status).toBe(200);
    expect(run.body.queued.map((q: any) => q.leadId).sort()).toEqual([grantedLeadId, unknownLeadId].sort());
    expect(sentEmails).toHaveLength(0); // queueing never sends

    const noConsent = await request('POST', `/api/autopilot/followups/${unknownLeadId}/approve`, {}, tokenA);
    expect(noConsent.status).toBe(409);
    expect(noConsent.body.code).toBe('consent_required');
    expect(sentEmails).toHaveLength(0);

    const approved = await request('POST', `/api/autopilot/followups/${grantedLeadId}/approve`, {}, tokenA);
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('sent');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe('granted@lead.test');

    const again = await request('POST', `/api/autopilot/followups/${grantedLeadId}/approve`, {}, tokenA);
    expect(again.status).toBe(409);
  });

  it('ROI report dry-run, send, and scheduled run-due claim', async () => {
    const dry = await request('POST', '/api/autopilot/reports/run', { dryRun: true }, tokenA);
    expect(dry.status).toBe(200);
    expect(dry.body.report.qualifiedLeads).toBeGreaterThanOrEqual(1);
    expect(dry.body.text).toContain('ROI report');

    const notDue = await request('POST', '/api/autopilot/reports/run-due', {}, tokenA);
    expect(notDue.body.roiSkipped).toBe('not_due');

    // Force the schedule due and let the scheduler path send exactly once.
    const config = getAutopilotConfig(deps, tenantA);
    saveAutopilotConfig(deps, tenantA, {
      ...config,
      roi: { ...config.roi, nextRunAt: new Date(Date.now() - 60_000).toISOString() },
    });
    const before = sentEmails.length;
    const due = await runDueAutopilotForTenant(deps, tenantA);
    expect(due.roiSent).toBe(true);
    expect(sentEmails.length).toBe(before + 1);
    expect(sentEmails[sentEmails.length - 1].to).toBe('owner@batch5.test');
    const second = await runDueAutopilotForTenant(deps, tenantA);
    expect(second.roiSkipped).toBe('not_due');
    expect(sentEmails.length).toBe(before + 1);
    expect(getAutopilotConfig(deps, tenantA).roi.lastStatus).toBe('sent');
  });

  it('enabling a schedule without recipients is rejected', async () => {
    const res = await request('PUT', '/api/autopilot/config', { roi: { enabled: true, recipients: [] } }, tokenB);
    expect(res.status).toBe(400);
  });
});

describe('per-type booking signal server gate: copilot ROI report (dash0632)', () => {
  const strayBookingLead = {
    id: 'l-stray', tenantId: 't', sessionId: 's', qualificationStatus: 'sales_qualified',
    leadScore: 90, buyingIntent: 'high', source: 'chat',
    metadata: { bookingRequests: [{ id: 'bk-stray', status: 'requested', kind: 'demo' }] },
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as any;
  const roiInput = {
    entries: [], leads: [strayBookingLead], periodDays: 7,
    avgDealValue: null, closeRatePct: null, monthlyCost: null, currency: 'USD',
  };

  it('gated ROI report carries no booking count and its text omits the booking line', () => {
    const gated = buildRoiReport({ ...roiInput, includeBookings: false });
    expect(gated.bookingRequests).toBeNull();
    expect(renderRoiReportText(gated, 'Store')).not.toMatch(/Booking requests/);
    // Ungated (booking/SaaS/unknown rescue) keeps the measured count.
    const kept = buildRoiReport(roiInput);
    expect(kept.bookingRequests).toBe(1);
    expect(renderRoiReportText(kept, 'Clinic')).toContain('Booking requests: 1');
  });

  it('routes gate the ROI booking count for a known store, keep it for a clinic', async () => {
    const gateDb = createDatabase(':memory:');
    try {
      const users = new UserRepository(gateDb);
      const tenants = new TenantRepository(gateDb);
      const gateDeps: AutopilotDeps = {
        tenantRepo: tenants,
        conversationRepo: new ConversationRepository(gateDb),
        messageRepo: new MessageRepository(gateDb),
        leadRepo: new LeadRepository(gateDb),
        widgetConfigRepo: new WidgetConfigRepository(gateDb),
        db: gateDb,
      };
      const gateApp = express();
      gateApp.use(express.json());
      gateApp.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenants), createCopilotAutopilotRoutes(gateDeps));
      const gateRequest = (path: string, token: string) => new Promise<{ status: number; body: any }>((resolve) => {
        const http = require('http');
        const server = gateApp.listen(0, () => {
          const port = (server.address() as any).port;
          const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers: { Authorization: `Bearer ${token}` } }, (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
          });
          r.end();
        });
      });
      const mk = (email: string, name: string, businessType: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        const now = new Date().toISOString();
        gateDb.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
        gateDeps.leadRepo.create({
          tenantId, sessionId: `sess-${tenantId}`, email: `lead-${tenantId}@example.com`,
          qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
          metadata: { bookingRequests: [{ id: 'bk-stray', status: 'requested', kind: 'demo' }] },
        } as any);
        return jwt.sign({ sub: owner.id, email, name, tenantId, role: 'owner' }, SECRET, { expiresIn: '1h' });
      };

      const storeToken = mk('roi-gate-store@test.example', 'ROI Gate Store', 'ecommerce');
      const storeRoi = await gateRequest('/api/autopilot/reports/roi', storeToken);
      expect(storeRoi.status).toBe(200);
      expect(storeRoi.body.report.bookingRequests).toBeNull();
      expect(storeRoi.body.text).not.toMatch(/Booking requests/);
      const storeOverview = await gateRequest('/api/autopilot/overview', storeToken);
      expect(storeOverview.body.roi.bookingRequests).toBeNull();

      const clinicToken = mk('roi-gate-clinic@test.example', 'ROI Gate Clinic', 'clinic');
      const clinicRoi = await gateRequest('/api/autopilot/reports/roi', clinicToken);
      expect(clinicRoi.body.report.bookingRequests).toBe(1);
      expect(clinicRoi.body.text).toContain('Booking requests: 1');
    } finally {
      try { gateDb.close(); } catch { /* already closed */ }
    }
  });
});
