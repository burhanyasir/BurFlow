import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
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
import { DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';

// Background-jobs hunt 2026-12-20 P1-4/P1-5: autopilot ROI CAS claim
// + idempotency, follow-up claim-before-send, merge-guarded queueing
// (opt-out / booking state recorded mid-tick is never resurrected).

const SECRET = 'bgjobs-test-secret';
let db: any;
let deps: AutopilotDeps;
let app: express.Express;
let tenantId: string;
let token: string;
let leadRepo: LeadRepository;
let sent: any[];
let sendImpl: (payload: any) => Promise<boolean | void>;

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function makeLead(metadata: Record<string, any> = {}, email = 'lead@bg.test') {
  return leadRepo.create({
    tenantId, sessionId: `s-${Math.random()}`, email,
    qualificationStatus: 'sales_qualified', leadScore: 85,
    buyingIntent: 'high', source: 'chat', metadata,
  });
}

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);
  sent = [];
  sendImpl = async (payload) => { sent.push(payload); };
  deps = {
    tenantRepo,
    conversationRepo: new ConversationRepository(db),
    messageRepo: new MessageRepository(db),
    leadRepo,
    widgetConfigRepo: new WidgetConfigRepository(db),
    sendEmail: (payload) => sendImpl(payload),
    whatsappConfiguredFor: () => false,
  };
  const owner = userRepo.create({ email: 'o@bg.test', password: 'password123', name: 'Owner' });
  tenantId = tenantRepo.create({ name: 'BG Co', ownerId: owner.id }).id;
  token = jwt.sign({ sub: owner.id, email: owner.email, tenantId, role: 'owner' }, SECRET, { expiresIn: '1h' });
  app = express();
  app.use(express.json());
  app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
});

describe('P1-4 ROI report claim', () => {
  it('concurrent due runs email each recipient exactly once, with idempotency keys', async () => {
    saveAutopilotConfig(deps, tenantId, {
      ...DEFAULT_AUTOPILOT_CONFIG,
      roi: {
        ...DEFAULT_AUTOPILOT_CONFIG.roi, enabled: true,
        recipients: ['a@bg.test', 'b@bg.test'],
        nextRunAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    // Slow send so both runs overlap.
    sendImpl = async (payload) => {
      await new Promise((r) => setTimeout(r, 30));
      sent.push(payload);
    };
    const [r1, r2] = await Promise.all([
      runDueAutopilotForTenant(deps, tenantId),
      runDueAutopilotForTenant(deps, tenantId),
    ]);
    expect([r1.roiSent, r2.roiSent].filter(Boolean)).toHaveLength(1);
    expect(sent).toHaveLength(2); // one per recipient, not four
    expect(sent.map((p) => p.to).sort()).toEqual(['a@bg.test', 'b@bg.test']);
    for (const p of sent) expect(p.idempotencyKey).toMatch(/^roi:/);
    expect(new Set(sent.map((p) => p.idempotencyKey)).size).toBe(2);
    const config = getAutopilotConfig(deps, tenantId);
    expect(config.roi.lastStatus).toBe('sent');
    expect(new Date(config.roi.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('P1-4 follow-up approve claim', () => {
  it('double approve sends once; loser gets 409', async () => {
    const lead = makeLead({
      consent: true,
      autopilot: {
        status: 'queued', channel: 'email', draft: 'Hi there', subject: 'Following up',
        pendingTouch: 1, touchCount: 0, lastQueuedAt: '2026-12-20T00:00:00.000Z',
      },
    });
    sendImpl = async (payload) => {
      await new Promise((r) => setTimeout(r, 30));
      sent.push(payload);
    };
    const [a, b] = await Promise.all([
      request('POST', `/api/autopilot/followups/${lead.id}/approve`, {}),
      request('POST', `/api/autopilot/followups/${lead.id}/approve`, {}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(sent).toHaveLength(1);
    expect(sent[0].idempotencyKey).toBe(`followup:${lead.id}:1:2026-12-20T00:00:00.000Z`);
    const after = leadRepo.findById(lead.id)!;
    expect((after.metadata as any).autopilot.status).toBe('sent');
    expect((after.metadata as any).autopilot.touchCount).toBe(1);
    expect((after.metadata as any).consent).toBe(true);
  });

  it('provider failure releases the claim back to queued for a safe retry', async () => {
    const lead = makeLead({
      consent: true,
      autopilot: { status: 'queued', channel: 'email', draft: 'Hi', pendingTouch: 1, lastQueuedAt: '2026-12-20T00:00:00.000Z' },
    });
    sendImpl = async () => false;
    const failed = await request('POST', `/api/autopilot/followups/${lead.id}/approve`, {});
    expect(failed.status).toBe(502);
    expect((leadRepo.findById(lead.id)!.metadata as any).autopilot.status).toBe('queued');

    sendImpl = async (payload) => { sent.push(payload); };
    const retried = await request('POST', `/api/autopilot/followups/${lead.id}/approve`, {});
    expect(retried.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].idempotencyKey).toBe(`followup:${lead.id}:1:2026-12-20T00:00:00.000Z`);
  });
});

describe('P1-5 merge-guarded queueing', () => {
  function enableAutoQueue() {
    saveAutopilotConfig(deps, tenantId, {
      ...DEFAULT_AUTOPILOT_CONFIG,
      followup: { ...DEFAULT_AUTOPILOT_CONFIG.followup, enabled: true, autoQueue: true },
    });
  }

  it('opt-out recorded during the tick is not resurrected into queued', async () => {
    enableAutoQueue();
    const lead = makeLead({ consent: true });
    // Simulate a STOP landing after the tick snapshot was loaded:
    // findByTenant returns the snapshot, then the opt-out writes.
    const realFind = leadRepo.findByTenant.bind(leadRepo);
    let armed = true;
    (leadRepo as any).findByTenant = (...args: any[]) => {
      const result = (realFind as any)(...args);
      if (armed) {
        armed = false;
        leadRepo.mergeLeadMetadata(lead.id, tenantId, (m) => {
          m.optOut = true;
          m.autopilot = { ...(m.autopilot || {}), status: 'rejected', optOut: true };
          return m;
        });
      }
      return result;
    };
    const result = await runDueAutopilotForTenant(deps, tenantId);
    expect(result.followupsQueued).toBe(0);
    const after = leadRepo.findById(lead.id)!.metadata as any;
    expect(after.optOut).toBe(true);
    expect(after.autopilot.status).toBe('rejected');
  });

  it('booking recorded during the tick survives queueing', async () => {
    enableAutoQueue();
    const lead = makeLead({ consent: true });
    const realFind = leadRepo.findByTenant.bind(leadRepo);
    let armed = true;
    (leadRepo as any).findByTenant = (...args: any[]) => {
      const result = (realFind as any)(...args);
      if (armed) {
        armed = false;
        leadRepo.mergeLeadMetadata(lead.id, tenantId, (m) => {
          m.booking = { id: 'bk-1', status: 'confirmed' };
          return m;
        });
      }
      return result;
    };
    const result = await runDueAutopilotForTenant(deps, tenantId);
    expect(result.followupsQueued).toBe(1);
    const after = leadRepo.findById(lead.id)!.metadata as any;
    expect(after.booking).toEqual({ id: 'bk-1', status: 'confirmed' });
    expect(after.autopilot.status).toBe('queued');
    expect(after.consent).toBe(true);
  });
});
