import { describe, it, expect } from 'vitest';
import { WebhookDeliveryWorker } from '../workers/webhook-delivery-worker';

// Group D jan2: webhook poll had no backoff (KB worker did), so a
// stalled Neon froze the event loop on the sync-bridge
// listPendingRetry every fixed 15s. Enumeration failure now backs
// off exponentially; recovery resets to the normal interval.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('group D jan2 webhook poll backoff', () => {
  it('backs off while enumeration throws, recovers after', async () => {
    let listings = 0;
    let fail = true;
    const worker = new WebhookDeliveryWorker({
      webhookRepo: {} as any,
      deliveryRepo: {
        listPendingRetry: () => {
          listings += 1;
          if (fail) throw new Error('db down');
          return [];
        },
      } as any,
    }, 10);
    worker.start();
    try {
      // Fixed 10ms interval would list ~20 times in 200ms;
      // backoff (20/40/80/160...) keeps it to a handful.
      await wait(200);
      expect(listings).toBeGreaterThanOrEqual(2);
      expect(listings).toBeLessThanOrEqual(6);
      fail = false;
      const before = listings;
      await wait(400);
      // Recovered: normal 10ms cadence resumes.
      expect(listings - before).toBeGreaterThanOrEqual(5);
    } finally {
      worker.stop();
    }
  });

  it('stop during a pass does not resurrect the timer', async () => {
    let listings = 0;
    const worker = new WebhookDeliveryWorker({
      webhookRepo: {} as any,
      deliveryRepo: {
        listPendingRetry: () => { listings += 1; return []; },
      } as any,
    }, 10);
    worker.start();
    worker.stop();
    await wait(60);
    expect(listings).toBeLessThanOrEqual(1);
    expect(worker.isRunning()).toBe(false);
  });
});
