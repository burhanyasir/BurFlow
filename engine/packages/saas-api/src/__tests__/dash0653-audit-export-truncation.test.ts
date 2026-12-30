/**
 * dash0653: GET /api/audit/export silently caps at the newest
 * 10,000 rows (AuditLogRepository.exportByTenant LIMIT 10000) with
 * no disclosure. The leads and conversations exports ship
 * X-Export-Total/Returned/Truncated headers; the audit export
 * shipped none, so an owner downloading the audit log as their
 * record could not tell the oldest entries were missing — the
 * file read as the complete log.
 *
 * The export must disclose total/returned/truncated exactly like
 * the other bulk exports, with the total honouring the same
 * eventType/from/to filters as the rows.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  AuditLogRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuditRoutes } from '../routes/audit';

const JWT_SECRET = 'dash0653-test-secret';

let server: any;
let base: string;
let bigToken: string;
let smallToken: string;

async function request(path: string, token: string) {
  const res = await fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

beforeAll(async () => {
  const db: any = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const auditRepo = new AuditLogRepository(db);

  const owner = userRepo.create({ email: 'owner@dash0653.test', password: 'password123', name: 'Owner' });
  const big = tenantRepo.create({ name: 'Dash0653 Big', ownerId: owner.id });
  const small = tenantRepo.create({ name: 'Dash0653 Small', ownerId: owner.id });
  bigToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: big.id, role: 'owner' },
    JWT_SECRET,
  );
  smallToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: small.id, role: 'owner' },
    JWT_SECRET,
  );

  // 10,001 rows for the big tenant: one past the export cap. The
  // oldest row is the one the capped export drops.
  const insert = db.prepare(
    'INSERT INTO audit_logs (id, tenant_id, user_id, user_name, event_type, resource_type, resource_id, details, ip_address, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const seed = db.transaction((rows: any[][]) => { for (const r of rows) insert.run(...r); });
  const rows: any[][] = [];
  for (let i = 0; i < 10001; i++) {
    const ts = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    rows.push([`audit-${i}`, big.id, owner.id, 'Owner', 'api_key.created', 'api_key', null, `entry ${i}`, null, null, ts]);
  }
  seed(rows);

  auditRepo.record(small.id, {
    userId: owner.id, userName: 'Owner', eventType: 'api_key.created',
    resourceType: 'api_key', details: 'API key created',
  });
  auditRepo.record(small.id, {
    userId: owner.id, userName: 'Owner', eventType: 'webhook.created',
    resourceType: 'webhook', details: 'Webhook created for host: example.com',
  });

  const app = express();
  app.use(express.json());
  app.use('/api/audit', authMiddleware(JWT_SECRET), requireTenant(tenantRepo), createAuditRoutes(auditRepo));
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => { await new Promise<void>((resolve) => server.close(resolve)); });

describe('dash0653 audit export truncation honesty', () => {
  it('discloses the cut past 10,000 rows instead of posing as the complete log', async () => {
    const res = await request('/api/audit/export', bigToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-total')).toBe('10001');
    expect(res.headers.get('x-export-returned')).toBe('10000');
    expect(res.headers.get('x-export-truncated')).toBe('true');
    // Header row + 10,000 newest; the oldest entry is the dropped one.
    const lines = res.text.trim().split('\n');
    expect(lines).toHaveLength(10001);
    expect(res.text).not.toContain('entry 0,');
    expect(res.text).toContain('entry 10000');
  });

  it('reports an uncut export as exact (guard)', async () => {
    const res = await request('/api/audit/export', smallToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-total')).toBe('2');
    expect(res.headers.get('x-export-returned')).toBe('2');
    expect(res.headers.get('x-export-truncated')).toBe('false');
  });

  it('total honours the eventType filter, not the whole tenant log', async () => {
    const res = await request('/api/audit/export?eventType=webhook.created', smallToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-total')).toBe('1');
    expect(res.headers.get('x-export-returned')).toBe('1');
    expect(res.headers.get('x-export-truncated')).toBe('false');
    expect(res.text).toContain('webhook.created');
    expect(res.text).not.toContain('api_key.created');
  });
});
