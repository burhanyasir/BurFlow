/**
 * Security58 (supervisor round 2026-12-25 20:32, storage-bound sweep
 * remainder). KB/documents/data-sources/team seats are plan-capped,
 * but webhooks and API keys had no per-tenant count cap at all: one
 * free admin account could register unbounded webhook rows, and the
 * dispatcher fans every lead/conversation event out to ALL active
 * matching webhooks (one delivery row + one outbound HTTPS send
 * each, all parsed on every event and echoed by the un-paginated
 * list) — pointing them at one victim URL turns a single visitor
 * event into an N-way flood from BurFlow's delivery worker, and
 * pointing them anywhere grows storage without limit. API keys were
 * the same unbounded-row class (un-paginated list, never-expiring
 * credentials minted without limit).
 * Fix: 20 webhooks per tenant and 20 non-revoked API keys per
 * tenant, enforced in the repository create() choke point and
 * surfaced by the routes as a 400 (delete/revoke frees a slot;
 * other tenants unaffected). 20 is far above any real integration
 * count (7 webhook event types exist).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, AuditLogRepository,
  EnhancedApiKeyRepository,
} from '@conversation-engine/saas-core';
import { createWebhookRoutes } from '../routes/webhooks';
import { createApiKeyRoutes } from '../routes/api-keys';

let db: any;
let app: express.Express;
let webhookRepo: WebhookRepository;
let apiKeyRepo: EnhancedApiKeyRepository;
let TENANT = '';
let OTHER = '';
let OWNER = '';

async function request(method: string, path: string, body?: any, tenant = TENANT) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method,
          headers: { 'Content-Type': 'application/json', 'x-test-tenant': tenant },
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
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({
    email: 'owner@sec58.example', password: 'password123', name: 'Sec58 Owner',
  });
  OWNER = owner.id;
  TENANT = tenantRepo.create({ name: 'Sec58 Co', ownerId: owner.id }).id;
  OTHER = tenantRepo.create({ name: 'Sec58 Other', ownerId: owner.id }).id;
  webhookRepo = new WebhookRepository(db);
  apiKeyRepo = new EnhancedApiKeyRepository(db);
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'] || TENANT;
    req.user = { sub: OWNER, role: 'owner', name: 'Sec58 Owner', tenantId: req.tenantId };
    next();
  });
  a.use('/api/webhooks', createWebhookRoutes(
    webhookRepo, new WebhookDeliveryRepository(db), new AuditLogRepository(db),
  ));
  a.use('/api/api-keys', createApiKeyRoutes(apiKeyRepo, tenantRepo, new AuditLogRepository(db)));
  app = a;
}, 120_000);

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security58 webhook + api-key per-tenant count cap', () => {
  it('21st webhook is refused 400, nothing written; delete frees a slot; other tenant unaffected', async () => {
    for (let i = 0; i < 20; i++) {
      const ok = await request('POST', '/api/webhooks', {
        url: `https://hooks${i}.example.com/burflow`, events: ['lead.captured'],
      });
      expect(ok.status).toBe(201);
    }
    const over = await request('POST', '/api/webhooks', {
      url: 'https://hooks-over.example.com/burflow', events: ['lead.captured'],
    });
    expect(over.status).toBe(400);
    expect(webhookRepo.listByTenant(TENANT)).toHaveLength(20);

    // Repository choke point: a direct caller cannot bypass the cap.
    expect(() => webhookRepo.create(TENANT, 'https://direct.example.com/x', ['lead.captured'], 's'))
      .toThrow(/at most 20/);
    expect(webhookRepo.listByTenant(TENANT)).toHaveLength(20);

    const other = await request('POST', '/api/webhooks', {
      url: 'https://other.example.com/burflow', events: ['lead.captured'],
    }, OTHER);
    expect(other.status).toBe(201);

    const first = webhookRepo.listByTenant(TENANT)[0];
    const del = await request('DELETE', `/api/webhooks/${first.id}`);
    expect(del.status).toBe(204);
    const again = await request('POST', '/api/webhooks', {
      url: 'https://hooks-again.example.com/burflow', events: ['lead.captured'],
    });
    expect(again.status).toBe(201);
    expect(webhookRepo.listByTenant(TENANT)).toHaveLength(20);
  }, 120_000);

  it('21st active API key is refused 400; revoke frees a slot', async () => {
    for (let i = 0; i < 20; i++) {
      const ok = await request('POST', '/api/api-keys', { label: `key-${i}`, role: 'service' });
      expect(ok.status).toBe(201);
    }
    const over = await request('POST', '/api/api-keys', { label: 'key-over', role: 'service' });
    expect(over.status).toBe(400);
    expect(apiKeyRepo.findByTenant(TENANT)).toHaveLength(20);

    expect(() => apiKeyRepo.create(TENANT, 'direct', 'service', OWNER)).toThrow(/at most 20/);
    expect(apiKeyRepo.findByTenant(TENANT)).toHaveLength(20);

    const first = apiKeyRepo.findByTenant(TENANT)[0];
    const del = await request('DELETE', `/api/api-keys/${first.id}`);
    expect(del.status).toBe(200);
    const again = await request('POST', '/api/api-keys', { label: 'key-again', role: 'service' });
    expect(again.status).toBe(201);
    expect(apiKeyRepo.findByTenant(TENANT)).toHaveLength(20);
  }, 120_000);
});
