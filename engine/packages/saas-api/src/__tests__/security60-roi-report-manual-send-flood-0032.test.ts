/**
 * Security60 (supervisor round 2026-12-26 00:32, next unchecked
 * outbound-email surface after security59 webhook replay). Manual
 * ROI report run (POST /api/autopilot/reports/run, non-dry) emails
 * up to 10 admin-chosen recipients from BurFlow's own mailer on
 * every call: the claim only blocks while a send is in flight, and
 * each manual run mints a fresh idempotency scope
 * (manual:<timestamp>), so a completed run can be repeated
 * immediately. The only bound was per-IP (global 100/min +
 * autopilot 300/min), which IP rotation bypasses — one free admin
 * could loop the run to flood victim inboxes from BurFlow's sender
 * and burn the shared email quota/reputation (the email twin of
 * the security59 replay class). Follow-up approve is claim-once
 * per queued lead, data-source sync has a per-source cooldown,
 * suggestions generate is storage-capped, knowledge routes sit
 * behind the 30/min mount limiter — this was the unbounded one.
 * Fix: per-tenant manual-send budget of 10/hour (security43/59
 * pattern), mounted after admin so only admins consume it;
 * dry-run previews send nothing and stay exempt. Other tenants
 * are unaffected.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import {
  createCopilotAutopilotRoutes, saveAutopilotConfig, AutopilotDeps,
} from '../routes/copilot-autopilot';
import { DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';

const SECRET = 'sec60-test-secret';
let db: any;
let app: express.Express;
let tenantId = '';
let otherTenantId = '';
let token = '';
let otherToken = '';
const sent: any[] = [];

async function request(path: string, body: any, tok = token) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
        },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const deps: AutopilotDeps = {
    tenantRepo,
    conversationRepo: new ConversationRepository(db),
    messageRepo: new MessageRepository(db),
    leadRepo: new LeadRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    sendEmail: async (payload) => { sent.push(payload); },
    whatsappConfiguredFor: () => false,
  };
  const owner = userRepo.create({ email: 'owner@sec60.example', password: 'password123', name: 'Sec60 Owner' });
  tenantId = tenantRepo.create({ name: 'Sec60 Co', ownerId: owner.id }).id;
  otherTenantId = tenantRepo.create({ name: 'Sec60 Other', ownerId: owner.id }).id;
  for (const tid of [tenantId, otherTenantId]) {
    saveAutopilotConfig(deps, tid, {
      ...DEFAULT_AUTOPILOT_CONFIG,
      roi: { ...DEFAULT_AUTOPILOT_CONFIG.roi, recipients: ['victim@sec60.example'] },
    });
  }
  token = jwt.sign(
    { sub: owner.id, email: owner.email, name: owner.name, role: 'owner', tenantId },
    SECRET, { expiresIn: '1h' },
  );
  otherToken = jwt.sign(
    { sub: owner.id, email: owner.email, name: owner.name, role: 'owner', tenantId: otherTenantId },
    SECRET, { expiresIn: '1h' },
  );
  const a = express();
  a.use(express.json());
  a.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes(deps));
  app = a;
}, 120_000);

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security60 manual ROI report send per-tenant flood bound', () => {
  it('11th manual send within the hour is refused 429 and emails nothing; dry-run exempt; other tenant unaffected', async () => {
    for (let i = 0; i < 10; i++) {
      const ok = await request('/api/autopilot/reports/run', {});
      expect(ok.status).toBe(200);
      expect(ok.body.sent).toBe(true);
    }
    expect(sent).toHaveLength(10);

    const over = await request('/api/autopilot/reports/run', {});
    expect(over.status).toBe(429);
    expect(sent).toHaveLength(10);

    // Dry-run sends nothing, so it must not be throttled by the
    // send budget even after the budget is exhausted.
    const dry = await request('/api/autopilot/reports/run', { dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(sent).toHaveLength(10);

    const other = await request('/api/autopilot/reports/run', {}, otherToken);
    expect(other.status).toBe(200);
    expect(other.body.sent).toBe(true);
    expect(sent).toHaveLength(11);
  }, 120_000);
});
