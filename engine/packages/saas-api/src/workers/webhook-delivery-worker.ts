import {
  WebhookRepository, WebhookDeliveryRepository, resolvePublicUrl, fetchPublicUrl, SsrfBlockedError,
} from '@conversation-engine/saas-core';
import type { WebhookDelivery, DnsLookupAll, ResolvedPublicUrl } from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { signWebhookPayload } from '../services/webhook-dispatcher';
import { tryConsumeOutboundWebhook } from '../services/outbound-webhook-budget';
import { recordBackgroundJobTick } from '../utils/background-jobs';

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
  /** Injectable DNS resolver for the default pinned path (tests). */
  lookupImpl?: DnsLookupAll;
  timeoutMs?: number;
  batchSize?: number;
  /** Max simultaneous sends across different webhooks (lat1753). */
  concurrency?: number;
  /** Fired once due deliveries are enumerated (ops 1453 heartbeat). */
  onEnumerated?: () => void;
}

export interface WebhookDeliverySummary {
  claimed: number;
  delivered: number;
  retryScheduled: number;
  terminalFailed: number;
  skipped: number;
  /** Deferred by the security78 flood ceiling; attempt unburned. */
  rateLimited: number;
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
  deps: { fetchImpl?: typeof fetch; assertUrlImpl?: (url: string) => Promise<URL>; lookupImpl?: DnsLookupAll; timeoutMs: number },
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
    // Ops 1353: the default path keeps the validated address set and
    // threads it into the pinned fetch (assert-then-fetch resolved
    // twice per hop, and the guard never honoured the operator
    // ALLOW_PRIVATE_WEBHOOK_URLS escape hatch safe-webhook honours —
    // only the https check above did, so a private self-hosted
    // receiver could never actually be delivered to). An injected
    // assertUrlImpl keeps the old URL-only contract.
    const allowPrivateHosts = process.env.ALLOW_PRIVATE_WEBHOOK_URLS === 'true';
    const allowedPorts = process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS === 'true' ? 'any' as const : undefined;
    let validated: URL;
    let resolved: ResolvedPublicUrl | undefined;
    if (deps.assertUrlImpl) {
      validated = await deps.assertUrlImpl(current);
    } else {
      resolved = await resolvePublicUrl(current, {
        allowPrivateHosts,
        allowedPorts,
        lookupImpl: deps.lookupImpl,
      });
      validated = resolved.url;
    }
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
          allowPrivateHosts,
          allowedPorts,
          lookupImpl: deps.lookupImpl,
          resolved,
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
    claimed: 0, delivered: 0, retryScheduled: 0, terminalFailed: 0, skipped: 0, rateLimited: 0,
  };
  const fetchImpl = deps.fetchImpl;
  const assertUrlImpl = deps.assertUrlImpl;
  const timeoutMs = deps.timeoutMs ?? 10_000;

  let due: WebhookDelivery[];
  try {
    due = deps.deliveryRepo.listPendingRetry(deps.batchSize ?? 50);
  } catch (err) {
    logger.error({ err }, 'Failed to list pending webhook deliveries');
    return summary;
  }
  // Enumeration succeeded: the pass is really running (ops 1453).
  deps.onEnumerated?.();

  const deliverOne = async (delivery: WebhookDelivery): Promise<void> => {
    let claimed = false;
    try {
      claimed = deps.deliveryRepo.claimDelivery(delivery.id, undefined, delivery.tenantId);
    } catch (err) {
      logger.error({ err, deliveryId: delivery.id }, 'Failed to claim webhook delivery');
    }
    if (!claimed) {
      summary.skipped++;
      return;
    }
    summary.claimed++;

    try {
      const webhook = deps.webhookRepo.findById(delivery.webhookId);
      if (!webhook || webhook.tenantId !== delivery.tenantId) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook not found', delivery.tenantId);
        summary.terminalFailed++;
        return;
      }
      if (!webhook.isActive) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook inactive', delivery.tenantId);
        summary.terminalFailed++;
        return;
      }

      // Fail closed: a legacy/corrupt row with an empty signing secret
      // must never be sent unsigned (payload carries lead PII and the
      // receiver could not authenticate it at all).
      if (!webhook.signingSecret) {
        deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, 'webhook signing secret missing', delivery.tenantId);
        summary.terminalFailed++;
        return;
      }
      // Flood ceiling (security78): claim per-target + global slots
      // only now, when a real send is about to happen (missing /
      // inactive / secret-less rows above consumed nothing). Past
      // the ceiling the delivery defers with its attempt unburned —
      // never failed, never dropped, never sent.
      if (!tryConsumeOutboundWebhook('registered', webhook.url)) {
        deps.deliveryRepo.deferDelivery(delivery.id, 15 * 60_000, delivery.tenantId);
        summary.rateLimited++;
        return;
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
        { fetchImpl, assertUrlImpl, lookupImpl: deps.lookupImpl, timeoutMs },
        webhook.url,
        headers,
        delivery.payload,
      );

      if (status >= 200 && status < 300) {
        deps.deliveryRepo.markDelivered(delivery.id, status, bodyText, delivery.tenantId);
        try { deps.webhookRepo.recordSuccess(webhook.id, delivery.tenantId); } catch { /* bookkeeping only */ }
        summary.delivered++;
      } else if (isRetryableStatus(status)) {
        deps.deliveryRepo.markFailed(delivery.id, status, bodyText, delivery.tenantId);
        try { deps.webhookRepo.recordFailure(webhook.id, delivery.tenantId); } catch { /* bookkeeping only */ }
        // markFailed exhausts the row on the final attempt (no next
        // retry); reporting that as retryScheduled was fake progress.
        if (delivery.attempt >= delivery.maxAttempts) summary.terminalFailed++;
        else summary.retryScheduled++;
      } else {
        deps.deliveryRepo.markTerminalFailed(delivery.id, status, bodyText, delivery.tenantId);
        try { deps.webhookRepo.recordFailure(webhook.id, delivery.tenantId); } catch { /* bookkeeping only */ }
        summary.terminalFailed++;
      }
    } catch (err: any) {
      if (err instanceof SsrfBlockedError) {
        // Never retry a blocked target: it will still be blocked, and
        // retrying only probes the guard.
        try { deps.deliveryRepo.markTerminalFailed(delivery.id, undefined, `blocked: ${err.message}`, delivery.tenantId); } catch { /* lease expiry will requeue */ }
        summary.terminalFailed++;
        logger.warn({ deliveryId: delivery.id }, 'Webhook delivery blocked by SSRF guard');
      } else {
        // Network error / timeout: retryable with backoff.
        try {
          deps.deliveryRepo.markFailed(delivery.id, undefined, String(err?.message || err).slice(0, MAX_RESPONSE_BODY_CHARS), delivery.tenantId);
        } catch { /* lease expiry will requeue */ }
        if (delivery.attempt >= delivery.maxAttempts) summary.terminalFailed++;
        else summary.retryScheduled++;
        logger.warn({ err, deliveryId: delivery.id }, 'Webhook delivery failed; retry scheduled');
      }
    }
  };

  // Lat1753: the pass used to walk the batch strictly serially, so
  // one slow endpoint (10s timeout per hop, up to 4 hops) head-of-
  // line blocked every other tenant's deliveries behind it — a
  // 50-row batch of slow receivers took tens of minutes while the
  // 15s poll skipped, and healthy endpoints waited on the slowest.
  // Deliveries to different webhooks are independent: run them
  // concurrently under a bounded cap. Deliveries to the SAME
  // webhook stay in one serial lane, so a receiver never sees its
  // events overtake each other. The claim happens inside deliverOne
  // after a slot is granted, so the 5-minute claim lease only ever
  // covers an actual send, never time queued behind other lanes.
  const rawConcurrency = Math.floor(deps.concurrency ?? 8);
  const concurrency = Number.isFinite(rawConcurrency)
    ? Math.min(32, Math.max(1, rawConcurrency))
    : 8;
  const lanes = new Map<string, WebhookDelivery[]>();
  for (const delivery of due) {
    const lane = lanes.get(delivery.webhookId);
    if (lane) lane.push(delivery);
    else lanes.set(delivery.webhookId, [delivery]);
  }
  let active = 0;
  const slotWaiters: Array<() => void> = [];
  const acquireSlot = async (): Promise<void> => {
    if (active < concurrency) { active++; return; }
    await new Promise<void>((resolve) => slotWaiters.push(resolve));
    // Slot handed over by releaseSlot; `active` already counts us.
  };
  const releaseSlot = (): void => {
    const next = slotWaiters.shift();
    if (next) next();
    else active--;
  };
  await Promise.all([...lanes.values()].map(async (lane) => {
    for (const delivery of lane) {
      await acquireSlot();
      try {
        await deliverOne(delivery);
      } catch (err) {
        // One row's bookkeeping failure must not abandon the other
        // lanes mid-pass; its claim lease expiry requeues it.
        logger.error({ err, deliveryId: delivery.id }, 'Webhook delivery pass item failed');
      } finally {
        releaseSlot();
      }
    }
  }));
  return summary;
}

/** Polling wrapper used by the API server. One pass at a time. */
export class WebhookDeliveryWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private consecutiveFailures = 0;
  private stopped = false;

  constructor(
    private deps: WebhookDeliveryDeps,
    private intervalMs = 15_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    // Seed the heartbeat at start (ops 1453, reminder/autopilot
    // shape): if due-listing fails from boot, the seed ages into
    // stale instead of lastTickAt staying null (never stale).
    recordBackgroundJobTick('webhookDelivery');
    const schedule = (delayMs: number) => {
      if (this.stopped) return;
      this.timer = setTimeout(tick, delayMs);
      this.timer.unref?.();
    };
    const tick = () => {
      if (this.running) return;
      this.running = true;
      // Heartbeat only once due deliveries enumerate, and again on
      // completion of an enumerated pass (ops 1453): the old
      // pass-begin heartbeat stayed fresh while listPendingRetry
      // threw every pass (DB down), so staleJobs never named
      // webhookDelivery and the same-DB backlog probe read -1
      // (never degrades) — health green, no delivery ever sent.
      // A skipped overlap still records nothing (ops 0632).
      let enumerated = false;
      processPendingWebhookDeliveries({
        ...this.deps,
        onEnumerated: () => {
          enumerated = true;
          recordBackgroundJobTick('webhookDelivery');
        },
      })
        .then(() => {
          if (enumerated) {
            recordBackgroundJobTick('webhookDelivery');
            this.consecutiveFailures = 0;
            schedule(this.intervalMs);
            return;
          }
          // Pass resolved but never enumerated: listPendingRetry
          // threw and was swallowed into an empty summary (ops
          // 1453 shape). That is the DB-stall freeze class — back
          // off exactly like a rejected pass.
          this.consecutiveFailures += 1;
          const delay = Math.min(
            300_000,
            this.intervalMs * 2 ** Math.min(this.consecutiveFailures, 6));
          logger.error(
            { consecutiveFailures: this.consecutiveFailures, nextPollMs: delay },
            'Webhook delivery enumeration failed — backing off');
          schedule(delay);
        })
        .catch((err) => {
          // Backoff parity with KbIndexWorker (group D jan2): the
          // due-listing/claim path is sync-bridge DB work, so a
          // stalled Neon froze the event loop every fixed 15s.
          // Exponential backoff (cap 5min) keeps chat's loop while
          // the DB recovers; heartbeat still ages into stale.
          this.consecutiveFailures += 1;
          const delay = Math.min(
            300_000,
            this.intervalMs * 2 ** Math.min(this.consecutiveFailures, 6));
          logger.error(
            { err, consecutiveFailures: this.consecutiveFailures, nextPollMs: delay },
            'Webhook delivery pass failed — backing off');
          schedule(delay);
        })
        .finally(() => { this.running = false; });
    };
    tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Health probe (ops 0553): timer armed means the poll loop lives. */
  isRunning(): boolean {
    return this.timer !== null;
  }
}
