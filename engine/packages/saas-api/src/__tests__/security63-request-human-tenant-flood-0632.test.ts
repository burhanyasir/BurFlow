/**
 * Security63 (supervisor round 2026-12-26 06:32, next unchecked
 * surface: invite/support). Invite emails (security43), support
 * tickets (security43) and payment confirmations (security50) are
 * already bounded per account/recipient, but the support router's
 * widget entry point was not: POST /api/support/request-human was
 * bounded only per IP (10/min). Every unique sessionId creates a
 * conversation + pending handoff + message and fires the tenant
 * alert (email/Slack/custom webhook, threshold bypassed), so
 * rotating IPs past the per-IP limiter floods one tenant's agent
 * inbox and alert channels and grows the DB unbounded. The twin
 * entry point POST /api/widget/handoff already carries a per-tenant
 * 30/min bound; request-human must share that same tenant budget so
 * switching endpoints does not double it. Invalid/mismatched tokens
 * are rejected before the tenant budget is consumed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, SubscriptionRepository,
  WidgetConfigRepository, TeamMemberRepository,
} from '@conversation-engine/saas-core';
import { createSupportRoutes } from '../routes/support';

const WIDGET_SECRET = 'security63-synthetic-widget-secret';
const JWT_SECRET = 'security63-synthetic-jwt-secret';

let db: any;
let app: express.Express;
let tenantA: any;
let tenantB: any;
let ipCounter = 0;
const alertSends: any[] = [];

function makeWidgetToken(tenantId: string): string {
  const payload = {
    tenantId, type: 'widget',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', WIDGET_SECRET).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

function post(body: any, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = JSON.stringify(body);
      // Rotating source IPs: the per-IP limiter must not be the bound.
      ipCounter += 1;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/support/request-human', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(data)),
            'X-Forwarded-For': `198.51.100.${(ipCounter % 250) + 1}`,
            ...headers,
          },
        },
        (res) => {
          let out = '';
          res.on('data', (c) => { out += c; });
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode || 0, body: out ? JSON.parse(out) : null });
          });
        },
      );
      r.on('error', reject);
      r.end(data);
    });
  });
}

function handoffCount(tenantId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM handoff_requests WHERE tenant_id = ?').get(tenantId) as any;
  return Number(row.c);
}

beforeAll(() => {
  process.env.WIDGET_SECRET = WIDGET_SECRET;
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const ownerA = userRepo.create({ email: 'owner-a@synthetic.example', password: 'password123', name: 'Owner A' });
  const ownerB = userRepo.create({ email: 'owner-b@synthetic.example', password: 'password123', name: 'Owner B' });
  tenantA = tenantRepo.create({ name: 'Tenant A', ownerId: ownerA.id });
  tenantB = tenantRepo.create({ name: 'Tenant B', ownerId: ownerB.id });

  app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db),
    new SubscriptionRepository(db), new WidgetConfigRepository(db),
    new TeamMemberRepository(db), db, JWT_SECRET,
    {
      isConfigured: true,
      sendLeadAlert: async (recipients: string[], payload: any) => {
        alertSends.push({ recipients, payload });
      },
    } as any,
  ));
});

afterAll(() => {
  delete process.env.WIDGET_SECRET;
  try { db.close(); } catch { /* already closed */ }
});

describe('security63: POST /api/support/request-human per-tenant bound', () => {
  it('rejects invalid and mismatched tokens without creating handoffs', async () => {
    const bad = await post(
      { sessionId: 'sess-bad-token', message: 'human please' },
      { 'x-widget-token': 'not-a-real-token' },
    );
    expect(bad.status).toBe(401);
    const mismatch = await post(
      { sessionId: 'sess-mismatch', tenantId: tenantB.id, message: 'human please' },
      { 'x-widget-token': makeWidgetToken(tenantA.id) },
    );
    expect(mismatch.status).toBe(403);
    expect(handoffCount(tenantA.id)).toBe(0);
    expect(handoffCount(tenantB.id)).toBe(0);
  });

  it('bounds rotating-IP unique-session floods at 30/min per tenant', async () => {
    const token = makeWidgetToken(tenantA.id);
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      const res = await post(
        { sessionId: `sess-flood-${i}`, message: 'human please' },
        { 'x-widget-token': token },
      );
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(30);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
    expect(handoffCount(tenantA.id)).toBe(30);
    // Alert emails ride the same bound (owner fallback recipient).
    await new Promise((r) => setTimeout(r, 75));
    expect(alertSends.length).toBeLessThanOrEqual(30);
  });

  it('leaves other tenants unaffected', async () => {
    const res = await post(
      { sessionId: 'sess-tenant-b', message: 'human please' },
      { 'x-widget-token': makeWidgetToken(tenantB.id) },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(handoffCount(tenantB.id)).toBe(1);
  });
});
