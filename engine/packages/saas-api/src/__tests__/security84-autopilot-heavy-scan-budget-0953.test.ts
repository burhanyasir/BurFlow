/**
 * Security84 (hunt0953 Team6): copilot/autopilot loadEntries routes
 * join the security82 heavy-scan budget.
 *
 * security82 budgeted the 50k-lead dashboard scans and explicitly
 * left the copilot/autopilot loadEntries routes for the next hunt:
 * every staff read there pages 5,000 conversations + 50,000 leads
 * and batch-loads up to 500 messages per conversation, bounded by
 * nothing except the global 100/min per-IP limiter (IP rotation
 * bypasses it). The overview is NOT polled (the hub page loads it
 * once per visit/action; only the cheap presence heartbeat polls
 * at 30s), so unlike the action-inbox bell (security83 candidate
 * narrowing) these routes can pay the existing budget without
 * breaking a legit owner: 120/15min per tenant shared with the
 * security82 scans (alternating autopilot/bookings/IPs cannot
 * multiply), platform ceiling in the service.
 *
 * Fix shape pinned here: claimHeavyScan after auth + role + cheap
 * validation, immediately before loadEntries, on every HTTP route
 * that scans — overview, sla, channels, followups/plan,
 * followups/run (preview + queue), reports/roi, reports/run
 * (dry-run exempt from the security60 send limit but not from the
 * scan; real run claims after the recipients check, before the
 * send claim, so a past-bound run emails nothing) and
 * reports/run-due only when the tenant config means it will
 * actually scan (auto-queue on, or ROI due) — a no-op run-due
 * stays free and exact. The hourly scheduler tick calls
 * runDueAutopilotForTenant directly and is untouched, like the
 * reminder scheduler in security82. Exact semantics/window inside
 * the bound: same 5k/50k scan, same truncated flags; past the
 * bound only the scan stops (429 + Retry-After, zero paging),
 * cheap surfaces (config, presence, copilot single-conversation)
 * and other tenants stay up.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  LeadRepository, ConversationRepository, MessageRepository,
  WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';
import { createLeadRoutes } from '../routes/leads';

const JWT_SECRET = 'security84-test-secret';
const TENANT_MAX = 120;

let server: any;
let base: string;
let tokenA: string;
let tokenB: string;
let viewerTokenA: string;
const sentEmails: any[] = [];

const paging = { calls: 0 };
function resetPaging() { paging.calls = 0; }

async function request(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body: parsed, headers: res.headers };
}

// Alternating scan routes so no single route can be special-cased.
const HEAVY: Array<[string, string, unknown?]> = [
  ['GET', '/api/autopilot/overview'],
  ['GET', '/api/autopilot/sla'],
  ['GET', '/api/autopilot/channels'],
  ['GET', '/api/autopilot/followups/plan'],
  ['GET', '/api/autopilot/reports/roi'],
  ['POST', '/api/autopilot/reports/run', { dryRun: true }],
  ['POST', '/api/autopilot/followups/run', { mode: 'preview' }],
  ['POST', '/api/autopilot/followups/run', { mode: 'queue' }],
];

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const leadRepo = new LeadRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);

  const origList = conversationRepo.listByTenant.bind(conversationRepo);
  (conversationRepo as any).listByTenant = (tenantId: string, page?: number, limit?: number) => {
    paging.calls += 1;
    return origList(tenantId, page, limit);
  };
  const origFind = leadRepo.findByTenant.bind(leadRepo);
  (leadRepo as any).findByTenant = (tenantId: string, page?: number, limit?: number) => {
    paging.calls += 1;
    return origFind(tenantId, page, limit);
  };

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security84.test`, password: 'password123', name: label,
    });
    const tenant = tenantRepo.create({ name: `Security84 ${label}`, ownerId: owner.id });
    const token = generateToken(
      { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
      JWT_SECRET,
    );
    return { owner, tenant, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token; tokenB = b.token;
  const viewer = userRepo.create({ email: 'viewer@security84.test', password: 'password123', name: 'Viewer' });
  viewerTokenA = generateToken(
    { sub: viewer.id, email: viewer.email, name: viewer.name, tenantId: a.tenant.id, role: 'viewer' },
    JWT_SECRET,
  );

  // Tenant A: follow-up auto-queue on (run-due scans) + ROI
  // recipient set (manual real run sends via the fake mailer).
  tenantRepo.update(a.tenant.id, {
    settings: {
      autopilot: {
        followup: { enabled: true, autoQueue: true },
        roi: { enabled: false, recipients: ['owner@security84.test'] },
      },
    } as any,
  });

  for (const [label, tenantId] of [['a', a.tenant.id], ['b', b.tenant.id]] as const) {
    const conv = conversationRepo.create(tenantId, `sess-${label}-84`);
    messageRepo.create({
      conversationId: conv.id, tenantId, role: 'user',
      content: 'hello', sequenceNumber: 1,
    });
    leadRepo.create({
      tenantId, sessionId: `sess-${label}-84`, email: `${label}@example.com`,
      name: label, qualificationStatus: 'marketing_qualified', leadScore: 10,
      buyingIntent: 'low', source: 'chat', metadata: {},
    } as any);
  }

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/autopilot', auth, tenantGuard, createCopilotAutopilotRoutes({
    tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo, db,
    sendEmail: async (payload: any) => { sentEmails.push(payload); return true; },
  }));
  app.use('/api/leads', auth, tenantGuard,
    createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo, db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security84 — autopilot loadEntries heavy-scan budget', () => {
  it('exact inside the bound, then the shared tenant bound stops every scan route', async () => {
    // First cycle: exactness of every scan surface (10 claims).
    const overview = await request('GET', '/api/autopilot/overview', tokenA);
    expect(overview.status).toBe(200);
    expect(overview.body.scan).toMatchObject({
      scannedConversations: 1, totalConversations: 1,
      scannedLeads: 1, totalLeads: 1, truncated: false,
    });
    expect((await request('GET', '/api/autopilot/sla', tokenA)).status).toBe(200);
    expect((await request('GET', '/api/autopilot/channels', tokenA)).status).toBe(200);
    expect((await request('GET', '/api/autopilot/followups/plan', tokenA)).status).toBe(200);
    const roi = await request('GET', '/api/autopilot/reports/roi', tokenA);
    expect(roi.status).toBe(200);
    expect(roi.body.scan.totalLeads).toBe(1);
    expect((await request('POST', '/api/autopilot/reports/run', tokenA, { dryRun: true })).status).toBe(200);
    expect(sentEmails.length).toBe(0);
    expect((await request('POST', '/api/autopilot/followups/run', tokenA, { mode: 'preview' })).status).toBe(200);
    expect((await request('POST', '/api/autopilot/followups/run', tokenA, { mode: 'queue' })).status).toBe(200);
    const realRun = await request('POST', '/api/autopilot/reports/run', tokenA, {});
    expect(realRun.status).toBe(200);
    expect(sentEmails.length).toBe(1);
    const runDue = await request('POST', '/api/autopilot/reports/run-due', tokenA, {});
    expect(runDue.status).toBe(200);
    expect(runDue.body.roiSkipped).toBe('schedule_disabled');

    // Cheap junk consumes nothing: viewer, unauthenticated,
    // non-object body, and a no-op run-due on a default-config
    // tenant. The exact fill below proves none of these claimed.
    expect((await request('GET', '/api/autopilot/overview', viewerTokenA)).status).toBe(403);
    expect((await request('GET', '/api/autopilot/overview')).status).toBe(401);
    expect((await request('POST', '/api/autopilot/followups/run', tokenA, [])).status).toBe(400);
    const noopDue = await request('POST', '/api/autopilot/reports/run-due', tokenB, {});
    expect(noopDue.status).toBe(200);
    expect(noopDue.body.roiSkipped).toBe('schedule_disabled');

    // 10 spent above; fill to the bound alternating scan routes.
    for (let i = 10; i < TENANT_MAX; i++) {
      const [method, path, body] = HEAVY[i % HEAVY.length];
      const res = await request(method, path, tokenA, body);
      expect(res.status, `heavy #${i + 1} ${method} ${path}`).toBe(200);
    }

    // Past the bound: every scan route 429 + Retry-After, zero
    // paging, and the real ROI run emails nothing.
    resetPaging();
    const emailsBefore = sentEmails.length;
    for (const [method, path, body] of [
      ...HEAVY,
      ['POST', '/api/autopilot/reports/run', {}],
      ['POST', '/api/autopilot/reports/run-due', {}],
      // Shared pool: the security82 bookings scan is spent too.
      ['GET', '/api/leads/bookings'],
    ] as Array<[string, string, unknown?]>) {
      const res = await request(method, path, tokenA, body);
      expect(res.status, `over ${method} ${path}`).toBe(429);
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    expect(paging.calls).toBe(0);
    expect(sentEmails.length).toBe(emailsBefore);

    // Cheap surfaces and the other tenant stay up and exact.
    expect((await request('GET', '/api/autopilot/config', tokenA)).status).toBe(200);
    expect((await request('POST', '/api/autopilot/presence', tokenA, { status: 'available' })).status).toBe(200);
    const overviewB = await request('GET', '/api/autopilot/overview', tokenB);
    expect(overviewB.status).toBe(200);
    expect(overviewB.body.scan).toMatchObject({ totalConversations: 1, totalLeads: 1, truncated: false });
  });
});
