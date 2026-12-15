import {
  WebhookRepository, WebhookDeliveryRepository, assertPublicUrl, SsrfBlockedError,
} from '@conversation-engine/saas-core';
import type { WebhookDelivery } from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { signWebhookPayload } from '../services/webhook-dispatcher';

const logger = createLogger('saas-api:webhook-delivery-worker');

/**
 * Delivers queued webhook_deliveries rows.
 *
 * Until now lead/other events were only enqueued (webhook-dispatcher
 * inserts a 'pending' row) and nothing ever sent them: listPendingRetry /
 * markDelivered / markFailed had no caller. This worker polls due rows,
 * claims each atomically (conditional UPDATE — safe across processes),
 * SSRF-validates the target (including every redirect hop) immediately
 * before sending, signs the payload fresh (the enqueue-time headers were
 * never persisted), and records the outcome. Retryable failures go
 * through markFailed's exponential backoff; non-retryable ones
 * (4xx other than 408/429, inactive/missing webhook, SSRF block) are
 * terminal so they do not burn retries or hammer a bad endpoint.
 */

export interface WebhookDeliveryDeps {
  webhookRepo: WebhookRepository;
  deliveryRepo: WebhookDeliveryRepository;
  /** Injectable for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests. Defaults to the shared SSRF guard. */
  assertUrlImpl?: (url: string) => Promise<URL>;
  timeoutMs?: number;
  batchSize?: number;
}

export interface WebhookDeliverySummary {
  claimed: number;
  delivered: number;
  retryScheduled: number;
  terminalFailed: number;
  skipped: number;
}

const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BODY_CHARS = 2000;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function sendOnce(
  deps: Required<Pick<WebhookDeliveryDeps, 'fetchImpl' | 'assertUrlImpl' | 'timeoutMs'>>,
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; bodyText: string }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Re-validate every hop: a public URL may redirect to a private one.
    const validated = await deps.assertUrlImpl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
    let res: Response;
    try {
      res = await deps.fetchImpl(validated.toString(), {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop === MAX_REDIRECTS) {
        return { status: res.status, bodyText: 'too many redirects' };
      }
      // Drain/cancel so the socket is released before the next hop.
      try { await res.body?.cancel(); } catch { /* best effort */ }
      current = new URL(location, validated).toString();
      continue;
    }
    let bodyText = '';
    try {
      bodyText = (await res.text()).slice(0, MAX_RESPONSE_BODY_CHARS);
    } catch { /* body is diagnostic only */ }
    return { status: res.status, bodyText };
  }
  return { status: 0, bodyText: 'too many redirects' };
}

export async function processPendingWebhookDeliveries(
  deps: WebhookDeliveryDeps,
): Promise<WebhookDeliverySummary> {
  const summary: WebhookDeliverySummary = {
    claimed: 0, delivered: 0, retryScheduled: 0, terminalFailed: 0, skipped: 0,
  };
  const fetchImpl = deps.fetchImpl || fetch;
  const assertUrlImpl = deps.assertUrlImpl || ((u: string) => assertPublicUrl(u));
  const timeoutMs = deps.timeoutMs ?? 10_000;

  let due: WebhookDelivery[];
  try {
    due = deps.deliveryRepo.listPendingRetry(deps.batchSize ?? 50);
  } catch (err) {
    logger.error({ err }, 'Failed to list pending webhook deliveries');
    return summary;
  }

  for (const delivery of due) {
    let claimed = false;
    try {
      claimed = deps.deliveryRepo.claimDelivery(delivery.id);
    } catch (err) {
      logger.error({ err, deliveryId: delivery.id }, 'Failed to claim webhook delivery');
    }
    if (!claimed) {
      summary.skipped++;
      continue;
    }
    summary.claimed++;

    try {
      const webhook = deps.webhookRepo.findById(delivery.webhookId);
      if (!webhook || webhook.tenantId !== delivery.tenantId) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook not found');
        summary.terminalFailed++;
        continue;
      }
      if (!webhook.isActive) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook inactive');
        summary.terminalFailed++;
        continue;
      }

      const timestamp = new Date().toISOString();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-BurFlow-Event': delivery.eventType,
        'X-BurFlow-Timestamp': timestamp,
        'X-BurFlow-Delivery': delivery.id,
      };
      if (webhook.signingSecret) {
        headers['X-BurFlow-Signature'] = signWebhookPayload(delivery.payload, webhook.signingSecret);
      }

      const { status, bodyText } = await sendOnce(
        { fetchImpl, assertUrlImpl, timeoutMs },
        webhook.url,
        headers,
        delivery.payload,
      );

      if (status >= 200 && status < 300) {
        deps.deliveryRepo.markDelivered(delivery.id, status, bodyText);
        try { deps.webhookRepo.recordSuccess(webhook.id); } catch { /* bookkeeping only */ }
        summary.delivered++;
      } else if (isRetryableStatus(status)) {
        deps.deliveryRepo.markFailed(delivery.id, status, bodyText);
        try { deps.webhookRepo.recordFailure(webhook.id); } catch { /* bookkeeping only */ }
        summary.retryScheduled++;
      } else {
        deps.deliveryRepo.markTerminalFailed(delivery.id, status, bodyText);
        try { deps.webhookRepo.recordFailure(webhook.id); } catch { /* bookkeeping only */ }
        summary.terminalFailed++;
      }
    } catch (err: any) {
      if (err instanceof SsrfBlockedError) {
        // Never retry a blocked target: it will still be blocked, and
        // retrying only probes the guard.
        try { deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, `blocked: ${err.message}`); } catch { /* lease expiry will requeue */ }
        summary.terminalFailed++;
        logger.warn({ deliveryId: delivery.id }, 'Webhook delivery blocked by SSRF guard');
      } else {
        // Network error / timeout: retryable with backoff.
        try {
          deps.deliveryRepo.markFailed(delivery.id, undefined, String(err?.message || err).slice(0, MAX_RESPONSE_BODY_CHARS));
        } catch { /* lease expiry will requeue */ }
        summary.retryScheduled++;
        logger.warn({ err, deliveryId: delivery.id }, 'Webhook delivery failed; retry scheduled');
      }
    }
  }
  return summary;
}

/** Polling wrapper used by the API server. One pass at a time. */
export class WebhookDeliveryWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private deps: WebhookDeliveryDeps,
    private intervalMs = 15_000,
  ) {}

  start(): void {
    if (this.timer) return;
    const tick = () => {
      if (this.running) return;
      this.running = true;
      processPendingWebhookDeliveries(this.deps)
        .catch((err) => logger.error({ err }, 'Webhook delivery pass failed'))
        .finally(() => { this.running = false; });
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
