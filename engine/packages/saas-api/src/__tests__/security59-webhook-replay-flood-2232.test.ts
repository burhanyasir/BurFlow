/**
 * Security59 (supervisor round 2026-12-25 22:32, audit/activity/
 * row-growth hunt). Audit/activity writers are all authenticated
 * admin actions (webhook/api-key mutations, team changes) with
 * paginated lists and a 10k-capped export; refresh tokens are
 * hourly-pruned at expiry; support tickets are rate-limited. The
 * one unbounded growth+abuse surface left was webhook delivery
 * replay: every replay inserts a new delivery row (full payload
 * copy), queues an outbound HTTPS send to the admin-chosen URL
 * (up to maxAttempts tries from the delivery worker) and writes an
 * audit row — with no per-tenant bound at all, only the global
 * 100/min per-IP limiter, which IP rotation bypasses. One free
 * admin could loop replay to flood a victim URL from BurFlow's
 * worker and grow webhook_deliveries + audit_logs without limit
 * (the replay twin of the security58 fan-out class).
 * Fix: per-tenant replay budget of 30/hour (security43 invite
 * pattern), mounted after adminOnly so only admins consume it;
 * replay is a manual debugging action, so 30/hour is generous.
 * Other tenants are unaffected.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, AuditLogRepository,
} from '@conversation-engine/saas-core';
import { createWebhookRoutes } from '../routes/webhooks';

let db: any;
let app: express.Express;
let deliveryRepo: WebhookDeliveryRepository;
let auditRepo: AuditLogRepository;
let TENANT = '';
let OTHER = '';
let OWNER = '';
let HOOK = '';
let DELIVERY = '';
let OTHER_HOOK = '';
let OTHER_DELIVERY = '';

async function request(method: string, path: string, tenant = TENANT) {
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
      r.end();
    });
  });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({
    email: 'owner@sec59.example', password: 'password123', name: 'Sec59 Owner',
  });
  OWNER = owner.id;
  TENANT = tenantRepo.create({ name: 'Sec59 Co', ownerId: owner.id }).id;
  OTHER = tenantRepo.create({ name: 'Sec59 Other', ownerId: owner.id }).id;
  const webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);
  auditRepo = new AuditLogRepository(db);
  HOOK = webhookRepo.create(TENANT, 'https://hooks.example.com/burflow', ['lead.captured'], 's').id;
  DELIVERY = deliveryRepo.create(HOOK, TENANT, 'lead.captured', '{"synthetic":true}').id;
  OTHER_HOOK = webhookRepo.create(OTHER, 'https://other.example.com/burflow', ['lead.captured'], 's').id;
  OTHER_DELIVERY = deliveryRepo.create(OTHER_HOOK, OTHER, 'lead.captured', '{"synthetic":true}').id;
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = req.headers['x-test-tenant'] || TENANT;
    req.user = { sub: OWNER, role: 'owner', name: 'Sec59 Owner', tenantId: req.tenantId };
    next();
  });
  a.use('/api/webhooks', createWebhookRoutes(webhookRepo, deliveryRepo, auditRepo));
  app = a;
}, 120_000);

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security59 webhook replay per-tenant flood bound', () => {
  it('31st replay within the hour is refused 429 and writes no delivery/audit row; other tenant unaffected', async () => {
    for (let i = 0; i < 30; i++) {
      const ok = await request('POST', `/api/webhooks/${HOOK}/deliveries/${DELIVERY}/replay`);
      expect(ok.status).toBe(201);
    }
    const deliveriesBefore = deliveryRepo.listByWebhook(HOOK, 1, 100).total;
    const auditBefore = auditRepo.listByTenant(TENANT, { eventType: 'webhook.delivery_replayed' }, 1, 1).total;
    expect(deliveriesBefore).toBe(31); // original + 30 replays
    expect(auditBefore).toBe(30);

    const over = await request('POST', `/api/webhooks/${HOOK}/deliveries/${DELIVERY}/replay`);
    expect(over.status).toBe(429);
    expect(deliveryRepo.listByWebhook(HOOK, 1, 100).total).toBe(deliveriesBefore);
    expect(auditRepo.listByTenant(TENANT, { eventType: 'webhook.delivery_replayed' }, 1, 1).total)
      .toBe(auditBefore);

    const other = await request(
      'POST', `/api/webhooks/${OTHER_HOOK}/deliveries/${OTHER_DELIVERY}/replay`, OTHER,
    );
    expect(other.status).toBe(201);
  }, 120_000);
});
