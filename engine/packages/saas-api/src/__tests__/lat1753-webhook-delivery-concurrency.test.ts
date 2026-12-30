import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';

// lat1753: the delivery pass walked the due batch (50) strictly
// serially, so ONE slow endpoint (10s timeout per hop, up to 4 hops)
// head-of-line blocked every other tenant's deliveries behind it for
// minutes; the 15s poll skipped while the pass ran, so the queue
// drained at the slowest receiver's pace. Deliveries to DIFFERENT
// webhooks are independent and must proceed concurrently (bounded);
// deliveries to the SAME webhook keep their order.

let db: any;
let tenantId: string;
let webhookRepo: WebhookRepository;
let deliveryRepo: WebhookDeliveryRepository;

beforeEach(() => {
  db = createDatabase(':memory:');
  const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
  tenantId = new TenantRepository(db).create({ name: 'Tenant', ownerId: owner.id }).id;
  webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);
});
afterEach(() => { try { db.close(); } catch { /* already closed */ } });

const okUrl = async (u: string) => new URL(u);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function enqueue(url: string) {
  const wh = webhookRepo.create(tenantId, url, ['lead.captured'], 'test-signing-secret');
  const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ event: 'lead.captured' }));
  return { wh, delivery };
}

describe('lat1753 webhook delivery concurrency', () => {
  it('a blocked endpoint does not stall deliveries to other webhooks', async () => {
    const slow = enqueue('https://slow1753.example.com/hook');
    const fast = Array.from({ length: 5 }, (_, i) => enqueue(`https://fast1753-${i}.example.com/hook`));
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => { releaseSlow = r; });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('slow1753')) await slowGate;
      return new Response('ok', { status: 200 });
    });
    const pass = processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    try {
      // Give the pass ample time to deliver the fast five while the
      // slow endpoint is still hanging.
      for (let i = 0; i < 100 && fast.some((f) => deliveryRepo.findById(f.delivery.id)!.status !== 'delivered'); i++) {
        await sleep(10);
      }
      for (const f of fast) {
        expect(deliveryRepo.findById(f.delivery.id)!.status).toBe('delivered');
      }
      expect(deliveryRepo.findById(slow.delivery.id)!.status).not.toBe('delivered');
    } finally {
      releaseSlow();
    }
    const summary = await pass;
    expect(summary).toMatchObject({ claimed: 6, delivered: 6 });
  });

  it('concurrency is bounded by the cap, and the cap is actually used', async () => {
    for (let i = 0; i < 9; i++) enqueue(`https://cap1753-${i}.example.com/hook`);
    let inFlight = 0;
    let peak = 0;
    const fetchImpl = vi.fn(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await sleep(30);
      inFlight--;
      return new Response('ok', { status: 200 });
    });
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
      concurrency: 3,
    } as any);
    expect(summary.delivered).toBe(9);
    expect(peak).toBe(3);
  });

  it('deliveries to the same webhook keep their order (one at a time per endpoint)', async () => {
    const wh = webhookRepo.create(tenantId, 'https://lane1753.example.com/hook', ['lead.captured'], 'test-signing-secret');
    const first = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ n: 1 }));
    const second = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ n: 2 }));
    const other = enqueue('https://other1753.example.com/hook');
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => { releaseFirst = r; });
    const started: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any) => {
      started.push(`${url} ${init.body}`);
      if (url.includes('lane1753') && String(init.body).includes('"n":1')) await gate;
      return new Response('ok', { status: 200 });
    });
    const pass = processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    try {
      for (let i = 0; i < 100 && deliveryRepo.findById(other.delivery.id)!.status !== 'delivered'; i++) {
        await sleep(10);
      }
      // Other webhook delivered despite the blocked lane...
      expect(deliveryRepo.findById(other.delivery.id)!.status).toBe('delivered');
      // ...but the second delivery to the blocked endpoint has not
      // overtaken the first.
      expect(started.filter((s) => s.includes('"n":2'))).toHaveLength(0);
      expect(deliveryRepo.findById(second.id)!.status).not.toBe('delivered');
    } finally {
      releaseFirst();
    }
    const summary = await pass;
    expect(summary).toMatchObject({ claimed: 3, delivered: 3 });
    expect(deliveryRepo.findById(first.id)!.status).toBe('delivered');
    expect(deliveryRepo.findById(second.id)!.status).toBe('delivered');
  });

  it('guard: mixed outcomes still count exactly once each', async () => {
    enqueue('https://mix1753-ok.example.com/hook');
    enqueue('https://mix1753-err.example.com/hook');
    enqueue('https://mix1753-gone.example.com/hook');
    const fetchImpl = vi.fn(async (url: string) => new Response('x', {
      status: url.includes('-ok.') ? 200 : url.includes('-err.') ? 503 : 410,
    }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary).toMatchObject({ claimed: 3, delivered: 1, retryScheduled: 1, terminalFailed: 1, skipped: 0 });
  });
});
