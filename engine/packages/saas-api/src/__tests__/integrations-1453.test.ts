import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, AuditLogRepository,
  WhatsAppClient, chunkWhatsAppText, MailerService,
} from '@conversation-engine/saas-core';
import { dispatchLeadAlerts } from '../services/lead-notifier';
import { enqueueWebhookEvent } from '../services/webhook-dispatcher';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';
import { createWebhookRoutes } from '../routes/webhooks';

// The SSRF-guarded poster is covered by safe-webhook.test.ts; delegate
// to global fetch here so dispatch assertions need no DNS.
vi.mock('../services/safe-webhook', () => ({
  postWebhookJson: async (url: string, payload: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, status: res.status, bodyText: await res.text() };
  },
}));

const lead: any = {
  id: 'lead-1', tenantId: 'tenant-1', sessionId: 's1', conversationId: 'c1',
  email: 'jane@acme.com', name: 'Jane', leadScore: 80,
  qualificationStatus: 'sales_qualified', buyingIntent: 'high',
  source: 'chat', createdAt: '2026-12-17T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z',
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('integrations hunt 1453', () => {
  it('dispatchLeadAlerts actually POSTs the custom webhook (was silently dropped)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', fetchMock);
    const mailer = new MailerService({ transport: { sendEmail: async () => {} }, fromEmail: 'noreply@example.com' } as any);
    const dispatched = dispatchLeadAlerts(mailer, {
      config: { customWebhookUrl: 'https://crm.example.com/hook', notifyThreshold: 'all' },
      lead,
    });
    await new Promise(r => setTimeout(r, 20));
    expect(dispatched).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://crm.example.com/hook');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('lead.alert');
    expect(body.email).toBe('jane@acme.com');
  });

  it('enqueueWebhookEvent returns actually-enqueued count, not matching count', () => {
    const db = createDatabase(':memory:');
    try {
      const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
      const tenantId = new TenantRepository(db).create({ name: 'T', ownerId: owner.id }).id;
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      webhookRepo.create(tenantId, 'https://a.example.com/hook', ['lead.captured'], 's1');
      webhookRepo.create(tenantId, 'https://b.example.com/hook', ['lead.captured'], 's2');
      const realCreate = deliveryRepo.create.bind(deliveryRepo);
      let calls = 0;
      deliveryRepo.create = ((...args: any[]) => {
        calls++;
        if (calls === 2) throw new Error('insert failed');
        return (realCreate as any)(...args);
      }) as any;
      const n = enqueueWebhookEvent(webhookRepo, deliveryRepo, tenantId, 'lead.captured', { x: 1 });
      expect(n).toBe(1);
    } finally { db.close(); }
  });

  it('worker reports final-attempt retryable failure as terminal, not retryScheduled', async () => {
    const db = createDatabase(':memory:');
    try {
      const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
      const tenantId = new TenantRepository(db).create({ name: 'T', ownerId: owner.id }).id;
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      const wh = webhookRepo.create(tenantId, 'https://example.com/hook', ['lead.captured'], 'secret');
      const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', '{}', 1);
      const summary = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo,
        fetchImpl: (async () => new Response('err', { status: 503 })) as any,
        assertUrlImpl: async (u: string) => new URL(u),
      });
      expect(summary.retryScheduled).toBe(0);
      expect(summary.terminalFailed).toBe(1);
      expect(deliveryRepo.findById(delivery.id)!.nextRetryAt).toBeFalsy();
    } finally { db.close(); }
  });

  it('worker treats a malformed redirect Location as terminal, not retryable', async () => {
    const db = createDatabase(':memory:');
    try {
      const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
      const tenantId = new TenantRepository(db).create({ name: 'T', ownerId: owner.id }).id;
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      const wh = webhookRepo.create(tenantId, 'https://example.com/hook', ['lead.captured'], 'secret');
      const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', '{}');
      const summary = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo,
        fetchImpl: (async () => new Response(null, {
          status: 307, headers: { location: 'http://[invalid' },
        })) as any,
        assertUrlImpl: async (u: string) => new URL(u),
      });
      expect(summary.terminalFailed).toBe(1);
      expect(summary.retryScheduled).toBe(0);
      const row = deliveryRepo.findById(delivery.id)!;
      expect(row.attempt).toBeGreaterThan(row.maxAttempts);
    } finally { db.close(); }
  });

  it('WhatsApp client returns ok:false (not throw) when unconfigured', async () => {
    const savedId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const savedToken = process.env.WHATSAPP_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_TOKEN;
    try {
      const client = new WhatsAppClient({});
      const result = await client.sendWhatsAppMessage('12345', 'hello');
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/not configured/);
    } finally {
      if (savedId !== undefined) process.env.WHATSAPP_PHONE_NUMBER_ID = savedId;
      if (savedToken !== undefined) process.env.WHATSAPP_TOKEN = savedToken;
    }
  });

  it('WhatsApp client chunks text over the 4096 limit and reports partial failure honestly', async () => {
    expect(chunkWhatsAppText('a'.repeat(9000)).every(c => c.length <= 4096)).toBe(true);
    expect(chunkWhatsAppText('short')).toEqual(['short']);

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '' })
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'bad' });
    vi.stubGlobal('fetch', fetchMock);
    const client = new WhatsAppClient({ phoneNumberId: '123', token: 'tok' });
    const result = await client.sendWhatsAppMessage('999', 'word '.repeat(2000));
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    for (const call of fetchMock.mock.calls) {
      expect(JSON.parse(call[1].body).text.body.length).toBeLessThanOrEqual(4096);
    }
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already delivered/);
  });

  it('webhook PUT rejects empty events / non-boolean isActive; replay is audited', async () => {
    const db = createDatabase(':memory:');
    const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
    const tenantId = new TenantRepository(db).create({ name: 'T', ownerId: owner.id }).id;
    const webhookRepo = new WebhookRepository(db);
    const deliveryRepo = new WebhookDeliveryRepository(db);
    const auditRepo = new AuditLogRepository(db);
    const wh = webhookRepo.create(tenantId, 'https://example.com/hook', ['lead.captured'], 'secret');
    const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', '{}');

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = tenantId;
      req.user = { sub: owner.id, name: 'Owner', role: 'owner' };
      next();
    });
    app.use('/api/webhooks', createWebhookRoutes(webhookRepo, deliveryRepo, auditRepo));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as any).port}`;
      const put = (body: unknown) => fetch(`${base}/api/webhooks/${wh.id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect((await put({ events: [] })).status).toBe(400);
      expect((await put({ isActive: 'yes' })).status).toBe(400);
      const okPut = await put({ events: ['lead.captured', 'lead.captured'] });
      expect(okPut.status).toBe(200);
      expect((await okPut.json()).events).toEqual(['lead.captured']);

      const replay = await fetch(`${base}/api/webhooks/${wh.id}/deliveries/${delivery.id}/replay`, { method: 'POST' });
      expect(replay.status).toBe(201);
      const { entries } = auditRepo.listByTenant(tenantId) as any;
      const types = (entries || []).map((e: any) => e.eventType);
      expect(types).toContain('webhook.delivery_replayed');
    } finally {
      server.close();
      db.close();
    }
  });
});
