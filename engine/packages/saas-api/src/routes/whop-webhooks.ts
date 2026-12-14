import { Router, Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  SubscriptionRepository, TenantRepository, UserRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository, findPlanByWhopPlanId, SubscriptionPlan,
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
 * Tenant attribution: metadata.tenantId when present, else buyer email
 * matched to the workspace owner, else prior membership/customer link.
 * Legacy paddle_* columns store Whop ids (no schema migration needed).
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

const ACTIVATE = new Set(['payment.succeeded', 'membership.activated', 'membership.went_valid']);
const DEACTIVATE = new Set(['membership.deactivated', 'membership.went_invalid']);

export function createWhopWebhookRoutes(deps: WhopWebhookDeps, opts: { webhookSecret?: string } = {}): Router {
  const router = Router();
  const secret = opts.webhookSecret || process.env.WHOP_WEBHOOK_SECRET;
  if (!secret) console.error('[Whop Webhooks] WHOP_WEBHOOK_SECRET is not set — refusing all webhook requests.');

  function resolveTenantId(data: any): string | null {
    const meta = data?.metadata || {};
    if (typeof meta.tenantId === 'string' && meta.tenantId) return meta.tenantId;
    const membershipId = data?.membership?.id || data?.id;
    if (membershipId) {
      const bySub = deps.subRepo.findByPaddleSubscriptionId(membershipId);
      if (bySub) return bySub.tenantId;
    }
    const email = data?.user?.email || data?.email || data?.member?.email;
    if (email) {
      const user = deps.userRepo.findByEmail(String(email).toLowerCase());
      if (user) {
        const tenants = deps.tenantRepo.findByOwner(user.id);
        if (tenants.length) return tenants[0].id;
      }
    }
    return null;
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
    const type = event.type || event.event || '';
    const data = event.data || {};
    const eventId = id || event.id || `${type}-${data.id || ''}`;
    try {
      if (deps.eventRepo.findByPaddleEventId(eventId)) return res.json({ received: true, duplicate: true });
    } catch { /* idempotency best-effort */ }

    const tenantId = resolveTenantId(data);
    if (!tenantId) {
      createContextLogger(logger).warn({ type }, 'Whop event without resolvable tenant');
      return res.json({ received: true, ignored: 'tenant-unresolved' });
    }
    const planWhopId = data.plan?.id || data.plan_id || data.membership?.plan?.id || '';
    const planId = findPlanByWhopPlanId(planWhopId);
    const membershipId = data.membership?.id || (String(type).startsWith('membership.') ? data.id : '') || '';
    const customerId = data.user?.id || data.member?.id || data.user_id || '';
    const email = data.user?.email || data.email || '';

    if (!deps.subRepo.findByTenant(tenantId)) deps.subRepo.init(tenantId, 'free');
    if (ACTIVATE.has(type)) {
      deps.subRepo.update(tenantId, {
        plan: (planId || undefined) as SubscriptionPlan | undefined,
        status: 'active',
        paddleSubscriptionId: membershipId || undefined,
        paddleCustomerId: customerId || undefined,
        paddlePriceId: planWhopId || undefined,
        cancelledAt: undefined,
      } as any);
      deps.tenantRepo.update(tenantId, {
        plan: (planId || undefined) as SubscriptionPlan | undefined,
        subscriptionStatus: 'active',
        paddleCustomerId: customerId || undefined,
      } as any);
      if (type === 'payment.succeeded' && data.id) {
        const amount = typeof data.total === 'number' ? data.total : (typeof data.amount === 'number' ? data.amount : 0);
        try {
          deps.invoiceRepo.upsert({
            tenantId, paddleInvoiceId: data.id, subscriptionId: membershipId || '',
            status: 'paid', amount, currency: (data.currency || 'USD').toUpperCase(),
            paidAt: data.created_at || new Date().toISOString(),
            periodStart: new Date().toISOString(), periodEnd: new Date().toISOString(),
          } as any);
        } catch { /* invoice record best-effort */ }
      }
    } else if (DEACTIVATE.has(type)) {
      deps.subRepo.update(tenantId, { status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString() } as any);
      deps.tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
    }
    if (customerId && email) {
      try { deps.customerRepo.upsert({ customerId, tenantId, email, name: data.user?.name || undefined }); } catch { /* best-effort */ }
    }
    try { deps.eventRepo.create({ tenantId, paddleEventId: eventId, eventType: type, status: 'processed', payload: JSON.stringify(event).slice(0, 8000) } as any); } catch { /* best-effort */ }
    return res.json({ received: true });
  });
  return router;
}
