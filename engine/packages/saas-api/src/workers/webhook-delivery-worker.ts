import {
  WebhookRepository, WebhookDeliveryRepository, assertPublicUrl, fetchPublicUrl, SsrfBlockedError,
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
const MAX_RESPONSE_BODY_BYTES = 8192;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function readBodyExcerpt(res: Response): Promise<string> {
  // Streamed with a hard cap: res.text() on a hostile/slow endpoint is
  // an unbounded-memory + hang vector, and the excerpt is diagnostic only.
  const reader = (res as any).body?.getReader?.();
  if (!reader) {
    try { return (await res.text()).slice(0, MAX_RESPONSE_BODY_CHARS); }
    catch { return ''; }
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const room = MAX_RESPONSE_BODY_BYTES - total;
      chunks.push(value.length > room ? value.subarray(0, room) : value);
      total += value.length;
      if (total >= MAX_RESPONSE_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* already closed */ }
        break;
      }
    }
  } catch { /* partial excerpt is fine */ }
  return new TextDecoder('utf-8', { fatal: false })
    .decode(Buffer.concat(chunks))
    .slice(0, MAX_RESPONSE_BODY_CHARS);
}

async function sendOnce(
  deps: { fetchImpl?: typeof fetch; assertUrlImpl: (url: string) => Promise<URL>; timeoutMs: number },
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; bodyText: string }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // https only (payload carries lead PII + signature), unless the
    // operator allows private self-hosted receivers. Legacy stored
    // http webhooks fail terminally instead of leaking in plaintext.
    let parsed: URL;
    try { parsed = new URL(current); } catch { throw new SsrfBlockedError('Webhook URL must be a valid https URL'); }
    if (parsed.protocol !== 'https:' && process.env.ALLOW_PRIVATE_WEBHOOK_URLS !== 'true') {
      throw new SsrfBlockedError('Webhook URL must use https');
    }
    // Re-validate every hop: a public URL may redirect to a private one.
    const validated = await deps.assertUrlImpl(current);
    const controller = new AbortController();
    // The deadline covers headers AND body: clearing it once headers
    // arrive let a slow-drip body hang the worker indefinitely.
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
    try {
      const init: RequestInit = {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      };
      // Default path pins the connection to the guard-validated
      // addresses (no DNS-rebinding window); an injected fetchImpl is
      // a test seam only.
      const res = deps.fetchImpl
        ? await deps.fetchImpl(validated.toString(), init)
        : await fetchPublicUrl(validated, init, {
          allowedPorts: process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS === 'true' ? 'any' : undefined,
        });
      const location = res.headers.get('location');
      if ((res.status === 307 || res.status === 308) && location) {
        let next: URL;
        try { next = new URL(location, validated); } catch {
          // A malformed Location will never become valid on retry;
          // terminal, not a retry-burning network error.
          throw new SsrfBlockedError('Webhook redirect Location is not a valid URL');
        }
        // The payload is signed and carries lead PII: follow only
        // same-origin 307/308. Cross-origin bounces and 301/302/303
        // (which must not re-POST) surface as the delivery result.
        if (next.origin === validated.origin) {
          if (hop === MAX_REDIRECTS) {
            return { status: res.status, bodyText: 'too many redirects' };
          }
          try { await res.body?.cancel(); } catch { /* best effort */ }
          current = next.toString();
          continue;
        }
      }
      const bodyText = await readBodyExcerpt(res);
      return { status: res.status, bodyText };
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: 0, bodyText: 'too many redirects' };
}

export async function processPendingWebhookDeliveries(
  deps: WebhookDeliveryDeps,
): Promise<WebhookDeliverySummary> {
  const summary: WebhookDeliverySummary = {
    claimed: 0, delivered: 0, retryScheduled: 0, terminalFailed: 0, skipped: 0,
  };
  const fetchImpl = deps.fetchImpl;
  const assertUrlImpl = deps.assertUrlImpl || ((u: string) => assertPublicUrl(u, {
    allowedPorts: process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS === 'true' ? 'any' : undefined,
  }));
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

      // Fail closed: a legacy/corrupt row with an empty signing secret
      // must never be sent unsigned (payload carries lead PII and the
      // receiver could not authenticate it at all).
      if (!webhook.signingSecret) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook signing secret missing');
        summary.terminalFailed++;
        continue;
      }
      const timestamp = new Date().toISOString();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-BurFlow-Event': delivery.eventType,
        'X-BurFlow-Timestamp': timestamp,
        'X-BurFlow-Delivery': delivery.id,
        // Signature covers timestamp + delivery id + body so a captured
        // payload cannot be replayed under fresh headers.
        'X-BurFlow-Signature': signWebhookPayload(delivery.payload, webhook.signingSecret, timestamp, delivery.id),
      };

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
        // markFailed exhausts the row on the final attempt (no next
        // retry); reporting that as retryScheduled was fake progress.
        if (delivery.attempt >= delivery.maxAttempts) summary.terminalFailed++;
        else summary.retryScheduled++;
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
        if (delivery.attempt >= delivery.maxAttempts) summary.terminalFailed++;
        else summary.retryScheduled++;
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
