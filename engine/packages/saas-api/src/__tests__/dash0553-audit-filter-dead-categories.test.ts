/**
 * dash0553: the Settings > Audit Logs category filter offered
 * Workspace / Team / Billing / Security, but the only audit rows
 * the system ever records are api_key and webhook actions (the
 * sole auditRepo.record callers are routes/api-keys.ts and
 * routes/webhooks.ts). Picking Billing/Team/Security/Workspace
 * therefore always rendered "No audit logs found" — reading as
 * "nothing happened" for categories the log never captures, a
 * dead/fake dashboard control. The twin surface, GET
 * /api/audit/events, listed login/logout/knowledge/user/
 * role.changed/billing.updated/widget.changed events that no
 * writer emits either.
 *
 * The filter and the events list must name only what is actually
 * recorded: api_key.created/rotated/deleted and
 * webhook.created/updated/deleted/secret_regenerated/
 * delivery_replayed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createDatabase, UserRepository, TenantRepository,
  AuditLogRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuditRoutes } from '../routes/audit';

const JWT_SECRET = 'dash0553-audit-secret';

/** Every event type a writer in this codebase actually records. */
const RECORDED_EVENTS = [
  'api_key.created', 'api_key.rotated', 'api_key.deleted',
  'webhook.created', 'webhook.updated', 'webhook.deleted',
  'webhook.secret_regenerated', 'webhook.delivery_replayed',
];
/** Every resourceType a writer actually records (filter values). */
const RECORDED_RESOURCE_TYPES = ['api_key', 'webhook'];

let server: any;
let base: string;
let ownerToken: string;

async function request(path: string, token?: string) {
  const res = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body };
}

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const auditRepo = new AuditLogRepository(db);

  const owner = userRepo.create({ email: 'owner@dash0553.test', password: 'password123', name: 'Owner' });
  const tenant = tenantRepo.create({ name: 'Dash0553 Co', ownerId: owner.id });
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );

  auditRepo.record(tenant.id, {
    userId: owner.id, userName: 'Owner', eventType: 'api_key.created',
    resourceType: 'api_key', details: 'API key created',
  });
  auditRepo.record(tenant.id, {
    userId: owner.id, userName: 'Owner', eventType: 'webhook.created',
    resourceType: 'webhook', details: 'Webhook created for host: example.com',
  });

  const app = express();
  app.use(express.json());
  app.use('/api/audit', authMiddleware(JWT_SECRET), requireTenant(tenantRepo), createAuditRoutes(auditRepo));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('dash0553 audit log filter honesty', () => {
  it('recorded categories filter to their rows (guard)', async () => {
    for (const resourceType of RECORDED_RESOURCE_TYPES) {
      const res = await request(`/api/audit?resourceType=${resourceType}`, ownerToken);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.entries[0].resourceType).toBe(resourceType);
    }
  });

  it('GET /api/audit/events names only events a writer records', async () => {
    const res = await request('/api/audit/events', ownerToken);
    expect(res.status).toBe(200);
    expect([...res.body].sort()).toEqual([...RECORDED_EVENTS].sort());
  });

  it('Settings audit filter offers only recorded categories, both of them', () => {
    const settings = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/settings/SettingsPage.tsx'),
      'utf8',
    );
    const block = settings.match(/const EVENT_TYPE_OPTIONS = \[([\s\S]*?)\];/);
    expect(block).toBeTruthy();
    const values = [...block![1].matchAll(/value:\s*'([^']+)'/g)].map(m => m[1]);
    const categories = values.filter(v => v !== 'all');
    // No dead category: every offered filter can match a real row.
    for (const category of categories) {
      expect(RECORDED_RESOURCE_TYPES).toContain(category);
    }
    // And every recorded category is reachable from the filter.
    expect([...categories].sort()).toEqual([...RECORDED_RESOURCE_TYPES].sort());
  });
});
