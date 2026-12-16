import { Router, Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  SubscriptionRepository, TenantRepository, UserRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository, findPlanByWhopPlanId, getTierWhopPlanId, SubscriptionPlan,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:whop-webhook');

/**
 * Whop webhooks (Standard Webhooks spec, Whop variant):
 * headers webhook-id / webhook-timestamp / webhook-signature (v1,<base64>),
 * HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` keyed by the literal
 * ws_... secret bytes (prefix included, not base64-decoded).
 * Events: payment.succeeded, membership.activated / membership.went_valid
 * activate; membership.deactivated / membership.went_invalid downgrade.
 *
 * Current Whop payloads are flat: `variant_id` (the price id, still
 * plan_-prefixed), `customer_email`, `membership_id`, `user_id` /
 * `member_id`. Older payloads nest `plan.id`, `user.email`,
 * `membership.id`. Both shapes are parsed — reading only the nested
 * shape meant a real purchase returned 200 while the workspace stayed
 * on the free plan.
 *
 * Tenant attribution, strongest first:
 *   1. checkout metadata tenant id (metadata.tenant_id / tenantId),
 *      validated against an existing tenant row;
 *   2. prior membership link (subscriptions.paddle_subscription_id);
 *   3. prior customer link (subscriptions.paddle_customer_id);
 *   4. buyer email matched to a workspace owner, then to a team member.
 * Anything that cannot be attributed, or whose variant maps to no known
 * tier, is written to billing_events as a dead letter (status
 * 'dead_letter:<reason>') instead of being silently dropped, so a paid
 * purchase is always recoverable by hand. Legacy paddle_* columns store
 * Whop ids (no schema migration needed).
 */
export interface WhopWebhookDeps {
  subRepo: SubscriptionRepository;
  tenantRepo: TenantRepository;
  userRepo: UserRepository;
  invoiceRepo: InvoiceRepository;
  paymentRepo: PaymentRepository;
  eventRepo: BillingEventRepository;
  customerRepo: PaddleCustomerRepository;
}

export function verifyWhopSignature(secret: string, id: string, timestamp: string, rawBody: Buffer, signatureHeader: string): boolean {
  const ts = Number(timestamp);
  if (!id || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${id}.${timestamp}.`).update(rawBody).digest('base64');
  return signatureHeader.split(' ').some(part => {
    const sig = part.startsWith('v1,') ? part.slice(3) : part;
    const a = Buffer.from(sig); const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

export const WHOP_ACTIVATE_EVENTS = new Set(['payment.succeeded', 'membership.activated', 'membership.went_valid']);
export const WHOP_DEACTIVATE_EVENTS = new Set(['membership.deactivated', 'membership.went_invalid']);

function str(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

export interface ParsedWhopEvent {
  type: string;
  variantId: string;
  membershipId: string;
  customerId: string;
  customerEmail: string;
  metadataTenantId: string;
}

/** Parse both the current flat Whop payload and the older nested shape. */
export function parseWhopEvent(event: any): ParsedWhopEvent {
  const type = str(event?.type, event?.event);
  const data = event?.data && typeof event.data === 'object' ? event.data : {};
  const membership = data.membership && typeof data.membership === 'object' ? data.membership : {};
  const metaOf = (v: any) => (v && typeof v === 'object' ? v : {});
  const meta = {
    ...metaOf(membership.metadata),
    ...metaOf(data.checkout_configuration?.metadata),
    ...metaOf(data.checkoutConfiguration?.metadata),
    ...metaOf(event?.metadata),
    ...metaOf(data.metadata),
  };
  return {
    type,
    variantId: str(
      data.variant_id, data.variant?.id,
      data.plan_id, data.plan?.id,
      membership.variant_id, membership.variant?.id,
      membership.plan_id, membership.plan?.id,
    ),
    membershipId: str(
      data.membership_id, membership.id,
      type.startsWith('membership.') ? data.id : '',
    ),
    customerId: str(
      data.member_id, data.user_id, data.customer_id,
      data.member?.id, data.user?.id, data.customer?.id,
      membership.member_id, membership.user_id,
    ),
    customerEmail: str(
      data.customer_email, data.member?.email, data.user?.email,
      data.customer?.email, data.email,
      membership.customer_email, membership.member?.email, membership.user?.email,
    ).toLowerCase(),
    metadataTenantId: str(meta.tenant_id, meta.tenantId, meta.workspace_id, meta.workspaceId),
  };
}

export function createWhopWebhookRoutes(deps: WhopWebhookDeps, opts: { webhookSecret?: string } = {}): Router {
  const router = Router();
  const secret = opts.webhookSecret || process.env.WHOP_WEBHOOK_SECRET;
  if (!secret) console.error('[Whop Webhooks] WHOP_WEBHOOK_SECRET is not set — refusing all webhook requests.');

  type Resolution = { tenantId: string } | { tenantId: null; reason: string };

  function resolveTenantId(parsed: ParsedWhopEvent): Resolution {
    if (parsed.metadataTenantId) {
      // Metadata is buyer-influenced input: only trust it when the tenant
      // row actually exists. A present-but-unknown tenant id must NOT fall
      // through to email matching — that could credit a different workspace
      // than the checkout was bound to. Dead-letter for owner reconciliation.
      const tenant = deps.tenantRepo.findById(parsed.metadataTenantId)
        || deps.tenantRepo.findBySlug(parsed.metadataTenantId);
      return tenant ? { tenantId: tenant.id } : { tenantId: null, reason: 'metadata-tenant-unknown' };
    }
    if (parsed.membershipId) {
      const bySub = deps.subRepo.findByPaddleSubscriptionId(parsed.membershipId);
      if (bySub) return { tenantId: bySub.tenantId };
    }
    if (parsed.customerId) {
      const byCustomer = deps.subRepo.findByPaddleCustomerId(parsed.customerId);
      if (byCustomer) return { tenantId: byCustomer.tenantId };
    }
    if (parsed.customerEmail) {
      const user = deps.userRepo.findByEmail(parsed.customerEmail);
      if (user) {
        const owned = deps.tenantRepo.findByOwner(user.id);
        if (owned.length === 1) return { tenantId: owned[0].id };
        if (owned.length > 1) return { tenantId: null, reason: 'tenant-ambiguous' };
        const memberOf = deps.tenantRepo.findByMember(user.id);
        if (memberOf.length === 1) return { tenantId: memberOf[0].id };
        if (memberOf.length > 1) return { tenantId: null, reason: 'tenant-ambiguous' };
      }
    }
    return { tenantId: null, reason: 'tenant-unresolved' };
  }

  function deadLetter(eventId: string, type: string, reason: string, tenantId: string | null, event: any): void {
    createContextLogger(logger).error(
      { type, reason, tenantId, eventId },
      'Whop event dead-lettered — manual recovery required',
    );
    try {
      deps.eventRepo.create({
        tenantId: tenantId || undefined,
        paddleEventId: eventId,
        eventType: type,
        status: `dead_letter:${reason}`,
        payload: JSON.stringify(event).slice(0, 8000),
      } as any);
    } catch (err: any) {
      createContextLogger(logger).error({ err, eventId }, 'Whop dead-letter write failed');
    }
  }

  router.post('/', (req: Request, res: Response) => {
    if (!secret) return res.status(503).json({ error: 'Whop webhooks not configured' });
    const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
    const id = String(req.headers['webhook-id'] || '');
    const ts = String(req.headers['webhook-timestamp'] || '');
    const sig = String(req.headers['webhook-signature'] || '');
    if (!verifyWhopSignature(secret, id, ts, raw, sig)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }
    let event: any;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
    const parsed = parseWhopEvent(event);
    const { type } = parsed;
    const data = event.data || {};
    const eventId = id || event.id || `${type}-${data.id || ''}`;
    try {
      if (deps.eventRepo.findByPaddleEventId(eventId)) return res.json({ received: true, duplicate: true });
    } catch { /* idempotency best-effort */ }

    if (!WHOP_ACTIVATE_EVENTS.has(type) && !WHOP_DEACTIVATE_EVENTS.has(type)) {
      try { deps.eventRepo.create({ paddleEventId: eventId, eventType: type, status: 'ignored', payload: JSON.stringify(event).slice(0, 8000) } as any); } catch { /* best-effort */ }
      return res.json({ received: true, ignored: 'unhandled-event' });
    }

    const resolution = resolveTenantId(parsed);
    if (resolution.tenantId === null) {
      deadLetter(eventId, type, resolution.reason, null, event);
      return res.json({ received: true, ignored: resolution.reason, deadLetter: true });
    }
    const tenantId = resolution.tenantId;

    const planId = findPlanByWhopPlanId(parsed.variantId);

    if (WHOP_ACTIVATE_EVENTS.has(type)) {
      // Never activate (or keep) a paid tier we cannot map to a known
      // variant: an unmapped variant means env/config drift, and guessing
      // a tier either gives away the top plan or under-delivers a paying
      // customer. Dead-letter it for manual recovery instead.
      if (!planId) {
        deadLetter(eventId, type, parsed.variantId ? 'unknown-variant' : 'missing-variant', tenantId, event);
        return res.json({ received: true, ignored: 'unknown-variant', deadLetter: true });
      }
      if (!deps.subRepo.findByTenant(tenantId)) deps.subRepo.init(tenantId, 'free');
      // Stamp a real period end: entitlement checks status + period end,
      // and activation previously left whatever stale end the row had,
      // so a paying workspace could read as expired. Yearly variants get
      // a year; never shorten a period that already runs further.
      const yearly = parsed.variantId !== '' && parsed.variantId === getTierWhopPlanId(planId, 'year');
      const days = yearly ? 365 : 30;
      const existingEnd = deps.subRepo.findByTenant(tenantId)?.currentPeriodEnd;
      const freshEnd = new Date(Date.now() + days * 86400000).toISOString();
      const periodEnd = existingEnd && existingEnd > freshEnd ? existingEnd : freshEnd;
      deps.subRepo.update(tenantId, {
        plan: planId as SubscriptionPlan,
        status: 'active',
        currentPeriodStart: new Date().toISOString(),
        currentPeriodEnd: periodEnd,
        paddleSubscriptionId: parsed.membershipId || undefined,
        paddleCustomerId: parsed.customerId || undefined,
        paddlePriceId: parsed.variantId || undefined,
        trialEnd: null,
        cancelledAt: null,
      } as any);
      deps.tenantRepo.update(tenantId, {
        plan: planId as SubscriptionPlan,
        subscriptionStatus: 'active',
        subscriptionPeriodEnd: periodEnd,
        paddleCustomerId: parsed.customerId || undefined,
      } as any);
      if (type === 'payment.succeeded' && data.id) {
        const amount = typeof data.total === 'number' ? data.total : (typeof data.amount === 'number' ? data.amount : 0);
        try {
          deps.invoiceRepo.upsert({
            tenantId, paddleInvoiceId: data.id, subscriptionId: parsed.membershipId || '',
            status: 'paid', amount, currency: (data.currency || 'USD').toUpperCase(),
            paidAt: data.created_at || new Date().toISOString(),
            periodStart: new Date().toISOString(), periodEnd: new Date().toISOString(),
          } as any);
        } catch { /* invoice record best-effort */ }
      }
    } else if (WHOP_DEACTIVATE_EVENTS.has(type)) {
      // Only the membership currently bound to the tenant may downgrade
      // it. A deactivation for an older membership (plan change leaves
      // two memberships briefly) must not kill the newer paid plan.
      const sub = deps.subRepo.findByTenant(tenantId);
      const bound = sub?.paddleSubscriptionId || '';
      if (bound && parsed.membershipId && bound !== parsed.membershipId) {
        deadLetter(eventId, type, 'stale-membership', tenantId, event);
        return res.json({ received: true, ignored: 'stale-membership', deadLetter: true });
      }
      if (!sub) deps.subRepo.init(tenantId, 'free');
      deps.subRepo.update(tenantId, { status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString() } as any);
      deps.tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
    }
    if (parsed.customerId && parsed.customerEmail) {
      try { deps.customerRepo.upsert({ customerId: parsed.customerId, tenantId, email: parsed.customerEmail, name: data.user?.name || data.member?.name || undefined }); } catch { /* best-effort */ }
    }
    try { deps.eventRepo.create({ tenantId, paddleEventId: eventId, eventType: type, status: 'processed', payload: JSON.stringify(event).slice(0, 8000) } as any); } catch { /* best-effort */ }
    return res.json({ received: true });
  });
  return router;
}
