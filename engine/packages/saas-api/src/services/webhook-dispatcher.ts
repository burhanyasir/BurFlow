import {
  WebhookRepository, WebhookDeliveryRepository, WebhookEvent, Webhook,
  type AsyncSqlDatabase,
} from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { createHmac, timingSafeEqual } from 'crypto';

const logger = createLogger('saas-api:webhook-dispatcher');

/**
 * Consent-internal fields are our compliance record (consent grant/STOP
 * opt-out state and raw metadata), not integration data. They must never
 * leave in an outbound webhook — a receiver must not be able to replay,
 * forge or infer opt-out internals — while legitimate lead/booking
 * fields (name, email, phone, booking slot/service/status) pass through.
 * Applied centrally at enqueue so EVERY caller (chat booking spread,
 * leads serializeLead metadata, WhatsApp) is covered class-wide.
 * Internal STOP/opt-out state stays in the DB and still gates sends.
 *
 * Security27: the visitor session id is stripped here too. It is a
 * bearer credential inside the tenant (security26 — whoever holds it
 * can read operator messages, subscribe to takeover events and
 * continue the conversation incl. booking draft contact details), and
 * lead payloads carried it verbatim to tenant-configured receivers
 * (CRM/Zapier-style endpoints). A receiver — or anyone the payload is
 * forwarded to — could mint a widget token from the public slug and
 * impersonate the visitor. conversationId stays: it is not a bearer
 * credential, staff routes still require auth.
 */
const CONSENT_INTERNAL_KEYS = new Set([
  'consent', 'consentsource', 'consentat', 'consentscope', 'consentrecord',
  'marketingconsent', 'optout', 'optoutat', 'optedout', 'optedoutat',
  'unsubscribed', 'unsubscribedat', 'stopat', 'stoprequested', 'stop',
  'donotcontact', 'donotemail', 'suppressed', 'suppression', 'optoutreason',
  // Bearer session credential (security27) — sessionId / session_id /
  // session-id all normalise to 'sessionid' below.
  'sessionid',
]);
export function stripConsentInternals<T>(value: T): T {
  if (Array.isArray(value)) return value.map(v => stripConsentInternals(v)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CONSENT_INTERNAL_KEYS.has(k.toLowerCase().replace(/[_-]/g, ''))) continue;
      out[k] = stripConsentInternals(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Sign a webhook payload with HMAC-SHA256 over
 * `${timestamp}.${deliveryId}.${body}`. Signing the body alone (the old
 * scheme) let a captured payload be replayed forever under a fresh
 * X-BurFlow-Timestamp / X-BurFlow-Delivery header, since neither was
 * authenticated. Receivers must verify against the timestamp and
 * delivery headers they received and reject stale timestamps.
 */
export function signWebhookPayload(body: string, secret: string, timestamp: string, deliveryId: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`).digest('hex');
}

/** Max age of a webhook timestamp a receiver should accept. */
export const WEBHOOK_SIGNATURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Verify a webhook signature (timing-safe) and timestamp freshness.
 * Fails closed on missing/malformed timestamp or delivery id.
 */
export function verifyWebhookSignature(
  body: string, secret: string, signature: string, timestamp: string, deliveryId: string,
  toleranceMs: number = WEBHOOK_SIGNATURE_TOLERANCE_MS,
): boolean {
  if (!timestamp || !deliveryId) return false;
  const tsMs = new Date(timestamp).getTime();
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > toleranceMs) return false;
  const expected = signWebhookPayload(body, secret, timestamp, deliveryId);
  const sigBuf = Buffer.from(signature || '', 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(sigBuf, expectedBuf);
}

export function findMatchingWebhooks(
  webhookRepo: WebhookRepository,
  tenantId: string,
  eventType: WebhookEvent,
): Webhook[] {
  try {
    return webhookRepo.listByTenant(tenantId).filter(w => w.isActive && w.events.includes(eventType));
  } catch (err: any) {
    logger.error({ err, tenantId, eventType }, 'Failed to find matching webhooks');
    return [];
  }
}

export function enqueueWebhookEvent(
  webhookRepo: WebhookRepository,
  deliveryRepo: WebhookDeliveryRepository,
  tenantId: string,
  eventType: WebhookEvent,
  payload: Record<string, unknown>,
): number {
  const webhooks = findMatchingWebhooks(webhookRepo, tenantId, eventType);
  const body = JSON.stringify(stripConsentInternals(payload));

  // Signing happens in the delivery worker, fresh at send time (the
  // enqueue-time headers were computed here and never persisted).
  // Return the number actually enqueued: reporting webhooks.length
  // counted failed inserts as dispatched deliveries.
  let enqueued = 0;
  for (const webhook of webhooks) {
    try {
      deliveryRepo.create(webhook.id, tenantId, eventType, body);
      enqueued++;
    } catch (err: any) {
      logger.error({ err, webhookId: webhook.id }, 'Failed to enqueue webhook delivery');
    }
  }
  return enqueued;
}

export function dispatchLeadWebhook(
  webhookRepo: WebhookRepository,
  deliveryRepo: WebhookDeliveryRepository,
  tenantId: string,
  eventType: WebhookEvent,
  leadPayload: Record<string, unknown>,
): number {
  return enqueueWebhookEvent(webhookRepo, deliveryRepo, tenantId, eventType, {
    event: eventType,
    timestamp: new Date().toISOString(),
    data: leadPayload,
  });
}

/**
 * Async-pool twin of `dispatchLeadWebhook` (latency-1032): identical
 * active/event filtering, consent/session stripping, enqueued-count
 * and per-webhook failure isolation, but the list + delivery inserts
 * run on the pool instead of the sync Atomics.wait bridge inside the
 * visitor's lead/booking turn. Never throws: a list failure returns
 * 0 exactly like `findMatchingWebhooks`, a failed insert only drops
 * that webhook's delivery.
 */
export async function dispatchLeadWebhookAsync(
  webhookRepo: WebhookRepository,
  deliveryRepo: WebhookDeliveryRepository,
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  eventType: WebhookEvent,
  leadPayload: Record<string, unknown>,
): Promise<number> {
  let webhooks: Webhook[];
  try {
    webhooks = (await webhookRepo.listByTenantAsync(asyncDb, tenantId))
      .filter(w => w.isActive && w.events.includes(eventType));
  } catch (err: any) {
    logger.error({ err, tenantId, eventType }, 'Failed to find matching webhooks');
    return 0;
  }
  const body = JSON.stringify(stripConsentInternals({
    event: eventType,
    timestamp: new Date().toISOString(),
    data: leadPayload,
  }));
  const results = await Promise.all(webhooks.map(async (webhook) => {
    try {
      await deliveryRepo.createAsync(asyncDb, webhook.id, tenantId, eventType, body);
      return 1;
    } catch (err: any) {
      logger.error({ err, webhookId: webhook.id }, 'Failed to enqueue webhook delivery');
      return 0;
    }
  }));
  return results.reduce<number>((sum, n) => sum + n, 0);
}
