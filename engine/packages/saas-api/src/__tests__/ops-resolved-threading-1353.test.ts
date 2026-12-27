import { describe, it, expect, afterAll, afterEach } from 'vitest';
import * as http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { postWebhookJson } from '../services/safe-webhook';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';

// Ops 1353: safe-webhook and the webhook delivery worker resolved DNS
// twice per hop (assertPublicUrl, then fetchPublicUrl's internal
// resolve) — ops 1153 threaded `resolved` only in the route
// fetchers. The worker additionally had no DNS seam at all, so its
// default pinned path could not be exercised without real DNS.

let server: http.Server;
let port = 0;
let hits: string[] = [];

async function startServer() {
  if (server) return;
  server = http.createServer((req, res) => {
    hits.push(req.url || '');
    req.resume();
    if (req.url === '/hook') {
      res.writeHead(307, { location: '/hook2' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as any).port;
}
afterAll(() => { server?.close(); });
afterEach(() => { delete process.env.ALLOW_PRIVATE_WEBHOOK_URLS; });

function countingLookup(answer: Array<{ address: string; family: number }>) {
  const seen: string[] = [];
  const impl = async (host: string) => { seen.push(host); return answer; };
  return { seen, impl };
}

describe('ops 1353 safe-webhook resolved threading', () => {
  it('one DNS lookup per hop, same-origin 307 hop included', async () => {
    await startServer();
    hits = [];
    const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
    const res = await postWebhookJson(`http://pinned.example:${port}/hook`, { a: 1 }, {
      allowPrivateHosts: true, lookupImpl: impl,
    });
    expect(res).toEqual({ ok: true, status: 200, bodyText: 'ok' });
    expect(hits).toEqual(['/hook', '/hook2']);
    // Base: assert + fetch resolve per hop = 4 lookups for 2 hops.
    expect(seen).toEqual(['pinned.example', 'pinned.example']);
  });

  it('private DNS answer still blocks before any fetch', async () => {
    await startServer();
    hits = [];
    const { impl } = countingLookup([{ address: '10.0.0.5', family: 4 }]);
    await expect(postWebhookJson('https://sneaky.example/hook', {}, {
      lookupImpl: impl,
    })).rejects.toThrow(/private/i);
    expect(hits).toEqual([]);
  });
});

describe('ops 1353 webhook-delivery-worker resolved threading', () => {
  it('default pinned path resolves once per hop via the DNS seam', async () => {
    await startServer();
    hits = [];
    process.env.ALLOW_PRIVATE_WEBHOOK_URLS = 'true';
    const db = createDatabase(':memory:');
    try {
      const owner = new UserRepository(db).create({ email: 'o1353@unit.test', password: 'password123', name: 'Owner' });
      const tenantId = new TenantRepository(db).create({ name: 'Tenant', ownerId: owner.id }).id;
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      const wh = webhookRepo.create(tenantId, `http://pinned.example:${port}/hook`, ['lead.captured'], 'test-signing-secret');
      const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ event: 'lead.captured' }));
      const { seen, impl } = countingLookup([{ address: '127.0.0.1', family: 4 }]);
      const summary = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo, lookupImpl: impl,
      } as any);
      expect(summary.delivered).toBe(1);
      expect(deliveryRepo.findById(delivery.id)!.status).toBe('delivered');
      expect(hits).toEqual(['/hook', '/hook2']);
      // Base: no lookup seam (real DNS for pinned.example fails) and
      // assert + fetch would resolve twice per hop anyway.
      expect(seen).toEqual(['pinned.example', 'pinned.example']);
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  });
});
