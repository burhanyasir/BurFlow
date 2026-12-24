/**
 * Security39: webhook registration (POST/PUT /api/webhooks) was the
 * last URL write surface without the 2048-char cap every other URL
 * surface already has (widget slack/custom webhook, trust DPA,
 * agency branding, tenant website). An admin could store an
 * up-to-body-limit URL per webhook row, echoed forever by the
 * un-paginated GET list and handed to the delivery dispatcher on
 * every event. The events array was likewise unbounded (100k
 * duplicate entries accepted and deduped server-side), and the
 * create route reflected the invalid event value verbatim in its
 * 400 (`Invalid event type: ${e}`), so a 50k-char event string was
 * echoed back unbounded — the PUT route already returns a generic
 * error. A URL with surrounding/internal whitespace was stored raw
 * even though the URL parser silently strips it, so the stored
 * value was not the validated value. Legitimate webhook URLs are
 * well under 2048 chars and there are only 7 valid event types, so
 * these bounds cannot break a real integration. Invalid = 400 and
 * nothing is written; normal payloads unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, AuditLogRepository,
} from '@conversation-engine/saas-core';
import { createWebhookRoutes, validateWebhookUrl } from '../routes/webhooks';

let db: any;
let app: express.Express;
let webhookRepo: WebhookRepository;
let TENANT = '';

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any; raw: string }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed, raw: data });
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
    email: 'owner@sec39.example', password: 'password123', name: 'Sec39 Owner',
  });
  TENANT = tenantRepo.create({
    name: 'Sec39 Co', ownerId: owner.id, notificationEmail: owner.email,
  }).id;
  webhookRepo = new WebhookRepository(db);
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    req.tenantId = TENANT;
    req.user = { sub: owner.id, role: 'owner', name: 'Sec39 Owner' };
    next();
  });
  a.use('/api/webhooks', createWebhookRoutes(
    webhookRepo, new WebhookDeliveryRepository(db), new AuditLogRepository(db),
  ));
  app = a;
});

afterAll(() => { try { db.close(); } catch { /* already closed */ } });

describe('security39 webhook registration validation', () => {
  it('normal payload still works', async () => {
    const ok = await request('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/burflow?token=synthetic',
      events: ['lead.captured', 'lead.qualified'],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.url).toBe('https://hooks.example.com/burflow?token=synthetic');
    expect(validateWebhookUrl('https://hooks.example.com/lead')).toBeNull();
  });

  it('url length is capped at 2048 like every other URL surface', async () => {
    const before = webhookRepo.listByTenant(TENANT).length;
    const huge = `https://hooks.example.com/${'a'.repeat(50000)}`;
    const res = await request('POST', '/api/webhooks', { url: huge, events: ['lead.captured'] });
    expect(res.status).toBe(400);
    expect(webhookRepo.listByTenant(TENANT).length).toBe(before);
    expect(validateWebhookUrl(huge)).toBeTruthy();
    // Boundary: exactly 2048 stays legal.
    const base = 'https://hooks.example.com/';
    const exact = base + 'a'.repeat(2048 - base.length);
    expect(exact.length).toBe(2048);
    expect(validateWebhookUrl(exact)).toBeNull();
    expect(validateWebhookUrl(`${exact}a`)).toBeTruthy();
  });

  it('url with whitespace is rejected, not stored raw', async () => {
    const before = webhookRepo.listByTenant(TENANT).length;
    for (const url of [
      ' https://hooks.example.com/hook ',
      'https://hooks.example.com/ho ok',
      'https://hooks.example.com/hook\n',
    ]) {
      const res = await request('POST', '/api/webhooks', { url, events: ['lead.captured'] });
      expect(res.status).toBe(400);
    }
    expect(webhookRepo.listByTenant(TENANT).length).toBe(before);
  });

  it('events array is bounded and invalid values are not reflected', async () => {
    const before = webhookRepo.listByTenant(TENANT).length;
    const dupes = await request('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/hook',
      events: Array.from({ length: 100000 }, () => 'lead.captured'),
    });
    expect(dupes.status).toBe(400);

    const marker = `evil-${'x'.repeat(50000)}`;
    const reflected = await request('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/hook', events: [marker],
    });
    expect(reflected.status).toBe(400);
    expect(reflected.raw).not.toContain(marker);
    expect(reflected.raw.length).toBeLessThan(500);
    expect(webhookRepo.listByTenant(TENANT).length).toBe(before);
  });

  it('PUT enforces the same url/events bounds', async () => {
    const created = await request('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/put-target', events: ['lead.captured'],
    });
    expect(created.status).toBe(201);
    const id = created.body.id;

    const huge = await request('PUT', `/api/webhooks/${id}`, {
      url: `https://hooks.example.com/${'b'.repeat(50000)}`,
    });
    expect(huge.status).toBe(400);
    expect(webhookRepo.findById(id)?.url).toBe('https://hooks.example.com/put-target');

    const dupes = await request('PUT', `/api/webhooks/${id}`, {
      events: Array.from({ length: 100000 }, () => 'lead.captured'),
    });
    expect(dupes.status).toBe(400);

    const okPut = await request('PUT', `/api/webhooks/${id}`, {
      url: 'https://hooks.example.com/updated', events: ['conversation.created'],
    });
    expect(okPut.status).toBe(200);
    expect(okPut.body.url).toBe('https://hooks.example.com/updated');
  });
});
