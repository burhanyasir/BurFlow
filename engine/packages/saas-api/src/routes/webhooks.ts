import { Router, Request, Response } from 'express';
import {
  WebhookRepository, WebhookDeliveryRepository, AuditLogRepository,
  WebhookEvent, isPrivateHostname, isAllowedUrlPort, ResourceLimitError,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validateRequiredString, validateUUID, validationError } from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import { createRateLimit } from '../middleware/rate-limit';
import crypto from 'crypto';

const VALID_WEBHOOK_EVENTS: WebhookEvent[] = ['conversation.created', 'conversation.completed', 'escalation.created', 'unanswered.created', 'feedback.received', 'lead.captured', 'lead.qualified', 'booking.requested', 'handoff.requested'];
const logger = createLogger('saas-api:webhooks');

/**
 * Literal SSRF check at registration time (delivery re-validates with
 * DNS before every send). Rejects non-http(s), embedded credentials and
 * private/loopback/link-local hosts so a metadata/LAN URL is never stored.
 */
export function validateWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'url is required';
  // Same 2048 cap as every other URL surface (widget slack/custom
  // webhook, trust DPA, agency branding, tenant website): this was
  // the last one without it, so a body-limit-sized URL could be
  // stored per row and echoed by the un-paginated list forever.
  if (raw.length > 2048) return 'url must be at most 2048 characters';
  // The URL parser silently strips whitespace/control characters, so
  // a padded value would be stored raw but validated as a different
  // string — reject it instead of persisting the unvalidated form.
  if (raw !== raw.trim() || /[\s\u0000-\u001f\u007f]/.test(raw)) {
    return 'url must not contain whitespace or control characters';
  }
  let url: URL;
  try { url = new URL(raw); } catch { return 'url must be a valid URL'; }
  // https only (same rule as Slack/custom notification URLs): payloads
  // carry lead PII and an HMAC signature that must not cross plaintext.
  // Operator escape hatch for private self-hosted receivers, mirroring
  // ALLOW_PRIVATE_WEBHOOK_URLS at delivery time.
  if (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && process.env.ALLOW_PRIVATE_WEBHOOK_URLS === 'true')) {
    return 'url must use https';
  }
  if (url.username || url.password) return 'url must not contain embedded credentials';
  if (!url.hostname || isPrivateHostname(url.hostname)) return 'url must be a public address';
  if (process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS !== 'true' && !isAllowedUrlPort(url)) {
    return 'url must use the standard port for its scheme (80/443)';
  }
  return null;
}

/** Host only — a webhook URL path/query is a bearer secret. */
function safeWebhookHost(raw: string): string {
  try { return new URL(raw).host; } catch { return 'unknown'; }
}

export function createWebhookRoutes(webhookRepo: WebhookRepository, deliveryRepo: WebhookDeliveryRepository, auditRepo: AuditLogRepository): Router {
  const router = Router();

  // Mounted behind the tenant guard, which refreshes req.user.role
  // from the database, so the claim checked here is the DB role.
  const adminOnly = adminOrOwner();

  // security59: every replay inserts a delivery row (full payload
  // copy), queues an outbound send to the admin-chosen URL (up to
  // maxAttempts worker tries) and writes an audit row. It had no
  // per-tenant bound — only the global 100/min per-IP limiter, which
  // IP rotation bypasses — so one free admin could loop replay to
  // flood a victim URL from the delivery worker and grow
  // webhook_deliveries + audit_logs without limit. Replay is a
  // manual debugging action; 30/hour per tenant is generous.
  // Mounted after adminOnly so only admins consume the budget.
  const replayTenantLimit = createRateLimit({
    windowMs: 3600000,
    max: 30,
    keyFn: (req: Request) => `webhook-replay-tenant:${req.tenantId || req.user?.tenantId || req.ip || 'unknown'}`,
    message: 'Too many webhook delivery replays from this workspace. Please try again later.',
  });

  router.get('/', adminOnly, (req: Request, res: Response) => {
    try {
      const webhooks = webhookRepo.listByTenant(req.tenantId!);
      res.json({ webhooks: webhooks.map(w => ({ id: w.id, url: w.url, events: w.events, isActive: w.isActive, lastSuccessAt: w.lastSuccessAt, lastFailureAt: w.lastFailureAt, consecutiveFailures: w.consecutiveFailures, createdAt: w.createdAt, updatedAt: w.updatedAt })) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List webhooks failed');
      res.status(500).json({ error: 'Failed to list webhooks' });
    }
  });

  router.post('/', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { url, events } = req.body;
      const errors = [
        validateRequiredString(url, 'url'),
      ].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      const urlError = validateWebhookUrl(url);
      if (urlError) return res.status(400).json({ error: urlError, field: 'url' });
      if (!Array.isArray(events) || events.length === 0) {
        return res.status(400).json({ error: 'At least one event type is required' });
      }
      // Only VALID_WEBHOOK_EVENTS.length distinct types exist; a
      // longer array is pure duplicate padding the server would
      // dedupe after walking it. Reject before the walk, and never
      // reflect the invalid value back (it was echoed unbounded) —
      // same generic error the PUT route already returns.
      if (events.length > VALID_WEBHOOK_EVENTS.length
        || events.some((e: string) => !VALID_WEBHOOK_EVENTS.includes(e as WebhookEvent))) {
        return res.status(400).json({ error: 'Invalid event types' });
      }
      const signingSecret = crypto.randomBytes(32).toString('hex');
      const webhook = webhookRepo.create(req.tenantId!, url, [...new Set(events)], signingSecret);
      auditRepo.record(req.tenantId!, { userId: req.user!.sub, userName: req.user!.name, eventType: 'webhook.created', resourceType: 'webhook', resourceId: webhook.id, details: `Webhook created for host: ${safeWebhookHost(url)}` });
      res.status(201).json({ id: webhook.id, url: webhook.url, events: webhook.events, isActive: webhook.isActive, signingSecret });
    } catch (err: any) {
      if (err instanceof ResourceLimitError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      createContextLogger(logger).error({ err }, 'Create webhook failed');
      res.status(500).json({ error: 'Failed to create webhook' });
    }
  });

  // Registered before /:id so 'events' is not captured as a webhook id.
  router.get('/events', (_req: Request, res: Response) => {
    res.json({ events: VALID_WEBHOOK_EVENTS });
  });

  router.get('/:id', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const webhook = webhookRepo.findById(req.params.id, req.tenantId!); // security114: scoped read
      if (!webhook || webhook.tenantId !== req.tenantId) return res.status(404).json({ error: 'Webhook not found' });
      res.json({ id: webhook.id, url: webhook.url, events: webhook.events, isActive: webhook.isActive, lastSuccessAt: webhook.lastSuccessAt, lastFailureAt: webhook.lastFailureAt, consecutiveFailures: webhook.consecutiveFailures, createdAt: webhook.createdAt, updatedAt: webhook.updatedAt });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Get webhook failed');
      res.status(500).json({ error: 'Failed to get webhook' });
    }
  });

  router.put('/:id', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const webhook = webhookRepo.findById(req.params.id, req.tenantId!); // security114: scoped read
      if (!webhook || webhook.tenantId !== req.tenantId) return res.status(404).json({ error: 'Webhook not found' });
      const { url, events, isActive } = req.body;
      if (url !== undefined) {
        const urlError = validateWebhookUrl(url);
        if (urlError) return res.status(400).json({ error: urlError, field: 'url' });
      }
      // Parity with create: an empty events array would silently
      // disable the webhook while reporting success, and a
      // non-boolean isActive was stored as-is.
      if (events !== undefined && (!Array.isArray(events) || events.length === 0
        || events.length > VALID_WEBHOOK_EVENTS.length
        || events.some((e: string) => !VALID_WEBHOOK_EVENTS.includes(e as WebhookEvent)))) {
        return res.status(400).json({ error: 'Invalid event types' });
      }
      if (isActive !== undefined && typeof isActive !== 'boolean') {
        return res.status(400).json({ error: 'isActive must be a boolean', field: 'isActive' });
      }
      const updated = webhookRepo.update(req.params.id, req.tenantId!, { url, events: events ? [...new Set(events)] : events, isActive });
      auditRepo.record(req.tenantId!, { userId: req.user!.sub, userName: req.user!.name, eventType: 'webhook.updated', resourceType: 'webhook', resourceId: req.params.id, details: 'Webhook updated' });
      res.json({ id: updated!.id, url: updated!.url, events: updated!.events, isActive: updated!.isActive });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Update webhook failed');
      res.status(500).json({ error: 'Failed to update webhook' });
    }
  });

  router.delete('/:id', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const deleted = webhookRepo.delete(req.params.id, req.tenantId!);
      if (!deleted) return res.status(404).json({ error: 'Webhook not found' });
      auditRepo.record(req.tenantId!, { userId: req.user!.sub, userName: req.user!.name, eventType: 'webhook.deleted', resourceType: 'webhook', resourceId: req.params.id, details: 'Webhook deleted' });
      res.status(204).send();
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Delete webhook failed');
      res.status(500).json({ error: 'Failed to delete webhook' });
    }
  });

  router.post('/:id/regenerate-secret', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const webhook = webhookRepo.findById(req.params.id, req.tenantId!); // security114: scoped read
      if (!webhook || webhook.tenantId !== req.tenantId) return res.status(404).json({ error: 'Webhook not found' });
      const newSecret = crypto.randomBytes(32).toString('hex');
      webhookRepo.update(req.params.id, req.tenantId!, { signingSecret: newSecret });
      auditRepo.record(req.tenantId!, { userId: req.user!.sub, userName: req.user!.name, eventType: 'webhook.secret_regenerated', resourceType: 'webhook', resourceId: req.params.id, details: 'Webhook signing secret regenerated' });
      res.json({ signingSecret: newSecret });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Regenerate secret failed');
      res.status(500).json({ error: 'Failed to regenerate secret' });
    }
  });

  router.get('/:id/deliveries', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const webhook = webhookRepo.findById(req.params.id, req.tenantId!); // security114: scoped read
      if (!webhook || webhook.tenantId !== req.tenantId) return res.status(404).json({ error: 'Webhook not found' });
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
      const result = deliveryRepo.listByWebhook(req.params.id, page, limit, req.tenantId!);
      res.json(result);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List deliveries failed');
      res.status(500).json({ error: 'Failed to list deliveries' });
    }
  });

  router.post('/:id/deliveries/:deliveryId/replay', adminOnly, replayTenantLimit, (req: Request, res: Response) => {
    try {
      const errId = validateUUID(req.params.id, 'id');
      if (errId) return res.status(400).json({ error: errId.message, field: errId.field });
      const errDelivery = validateUUID(req.params.deliveryId, 'deliveryId');
      if (errDelivery) return res.status(400).json({ error: errDelivery.message, field: errDelivery.field });
      // Ownership: the delivery must belong to this webhook + tenant,
      // otherwise any tenant could replay (and re-send) another's payload.
      const existing = deliveryRepo.findById(req.params.deliveryId, req.tenantId!); // security114: scoped read
      if (!existing || existing.webhookId !== req.params.id || existing.tenantId !== req.tenantId) {
        return res.status(404).json({ error: 'Delivery not found' });
      }
      const delivery = deliveryRepo.replay(req.params.deliveryId, req.tenantId!);
      // Replay re-sends a PII-bearing payload; audit it like every
      // other webhook mutation (it was the only unaudited one).
      auditRepo.record(req.tenantId!, { userId: req.user!.sub, userName: req.user!.name, eventType: 'webhook.delivery_replayed', resourceType: 'webhook', resourceId: req.params.id, details: `Delivery ${req.params.deliveryId} replayed as ${delivery.id}` });
      res.status(201).json(delivery);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Replay delivery failed');
      res.status(500).json({ error: 'Failed to replay delivery' });
    }
  });

  return router;
}
