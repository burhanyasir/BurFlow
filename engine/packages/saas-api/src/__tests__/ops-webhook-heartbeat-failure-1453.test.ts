import { describe, it, expect, beforeEach } from 'vitest';
import { WebhookDeliveryWorker } from '../workers/webhook-delivery-worker';
import {
  markBackgroundJob,
  backgroundJobStatuses,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Ops 1453: the webhook delivery worker recorded its health heartbeat
// when a pass BEGAN, and processPendingWebhookDeliveries swallows a
// listPendingRetry failure (DB/pool down) into an empty summary — so
// with the delivery table unreachable, every 15s pass "began", the
// heartbeat stayed fresh forever, staleJobs never named
// webhookDelivery, and the backlog probe (same DB) read -1, which
// never degrades. /health/detailed therefore read backgroundJobs
// healthy while no webhook delivery could ever be listed, claimed or
// sent. Same enumeration-failure masking class as reminder (ops 1253)
// and autopilot (ops 1353); webhook was the remaining begin-heartbeat
// loop. The heartbeat must mean "due deliveries were enumerated";
// a failed enumeration leaves the start seed / last-success stamp to
// age into stale (5min).

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(2);
  }
}

const lastTickMs = (): number | null => {
  const iso = backgroundJobStatuses().lastTickAt.webhookDelivery;
  return iso ? Date.parse(iso) : null;
};

describe('ops1453 webhook heartbeat only on enumerated pass', () => {
  beforeEach(() => {
    resetBackgroundJobStatuses();
    markBackgroundJob('webhookDelivery', 'running');
  });

  it('passes whose due-listing throws do not refresh the heartbeat', async () => {
    let listings = 0;
    const worker = new WebhookDeliveryWorker({
      webhookRepo: {} as any,
      deliveryRepo: {
        listPendingRetry: () => { listings += 1; throw new Error('db down'); },
      } as any,
    }, 5);
    worker.start();
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      // Guard releases after each failed pass: listing retries.
      await waitFor(() => listings >= 4);
      await wait(30);
      expect(lastTickMs()).toBe(seed);
      const later = backgroundJobStatuses((seed as number) + 5 * 60_000 + 60_000);
      expect(later.staleJobs).toContain('webhookDelivery');
      expect(later.status).toBe('degraded');
    } finally {
      worker.stop();
    }
  });

  it('a pass that enumerates due deliveries refreshes the heartbeat (guard)', async () => {
    let listings = 0;
    const worker = new WebhookDeliveryWorker({
      webhookRepo: {} as any,
      deliveryRepo: {
        listPendingRetry: () => { listings += 1; return []; },
      } as any,
    }, 5);
    worker.start();
    try {
      const seed = lastTickMs();
      expect(seed).not.toBeNull();
      await waitFor(() => listings >= 3);
      await wait(30);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      worker.stop();
    }
  });

  it('heartbeat resumes once listing recovers after failures', async () => {
    let listings = 0;
    const worker = new WebhookDeliveryWorker({
      webhookRepo: {} as any,
      deliveryRepo: {
        listPendingRetry: () => {
          listings += 1;
          if (listings <= 3) throw new Error('db down');
          return [];
        },
      } as any,
    }, 5);
    worker.start();
    try {
      const seed = lastTickMs();
      await waitFor(() => listings >= 6);
      await wait(30);
      expect(lastTickMs() as number).toBeGreaterThan(seed as number);
    } finally {
      worker.stop();
    }
  });
});
