import { Router, Request, Response } from 'express';
import { SubscriptionRepository, TenantRepository, InvoiceRepository, PaymentRepository, BillingEventRepository, getPlanConfig, getTierById, WHOP_TIERS, WHOP_TRIAL_DAYS, getTierCheckoutUrl, getTierWhopPlanId, isWhopConfigured, effectivePlanId, normalizePlanId, ConversationRepository, UsageRepository, KbDocumentRepository } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validationError, validateRequiredEnum, VALID_SUBSCRIPTION_PLANS } from '../middleware/validate';
import { adminOrOwner, ownerOnly, effectiveRole } from '../middleware/roles';
import type { SubscriptionPlan } from '@conversation-engine/saas-core';
import { billingPeriodFromBody } from '../utils/billing-period';

const logger = createLogger('saas-api:billing');

/** Feature list for the free plan (Whop catalog covers paid tiers only). */
const FREE_PLAN_FEATURES = ['100 conversations/month', '5 documents', '1 knowledge base', '1 team member', 'Basic analytics'];

export interface BillingRoutesDeps {
  subRepo: SubscriptionRepository;
  tenantRepo: TenantRepository;
  invoiceRepo: InvoiceRepository;
  paymentRepo: PaymentRepository;
  eventRepo: BillingEventRepository;
  conversationRepo: ConversationRepository;
  usageRepo: UsageRepository;
  docRepo: KbDocumentRepository;
}

export function createBillingRoutes(
  subRepo: SubscriptionRepository,
  tenantRepo: TenantRepository,
  invoiceRepo: InvoiceRepository,
  paymentRepo: PaymentRepository,
  eventRepo: BillingEventRepository,
  conversationRepo: ConversationRepository,
  usageRepo: UsageRepository,
  docRepo: KbDocumentRepository,
): Router {
  const router = Router();
  // Billing mutations are admin/owner work; cancelling or resuming the
  // subscription is owner-only. Viewers/support must never move money.
  const billingAdmin = adminOrOwner(tenantRepo);
  const billingOwner = ownerOnly(tenantRepo);
  // Whop is the sole billing provider (checkout links + webhooks).

  function planDisplay(planId: string): { name: string; features: string[] } {
    if (planId === 'free') return { name: 'Free', features: FREE_PLAN_FEATURES };
    const tier = getTierById(planId);
    return { name: tier?.name || planId, features: tier?.features || [] };
  }

  router.get('/plans', (_req: Request, res: Response) => {
    try {
      const free = getPlanConfig('free');
      const plans = [
        {
          id: 'free',
          name: 'Free',
          price: 0,
          priceYearly: 0,
          currency: 'USD',
          interval: 'month' as const,
          whopCheckoutUrls: { monthly: '', yearly: '' },
          checkoutConfigured: false,
          features: FREE_PLAN_FEATURES,
          limits: getPlanConfig('free'),
        },
        ...WHOP_TIERS.map(t => ({
          id: t.id,
          name: t.name,
          price: t.monthly.price,
          priceYearly: t.yearly.price,
          currency: 'USD',
          interval: 'month' as const,
          whopCheckoutUrls: { monthly: t.monthly.checkoutUrl, yearly: t.yearly.checkoutUrl },
          checkoutConfigured: Boolean(t.monthly.checkoutUrl || t.yearly.checkoutUrl),
          trialDays: t.monthly.trialDays,
          features: t.features,
          limits: getPlanConfig(t.id),
        })),
      ];
      res.json({ plans, trialDays: WHOP_TRIAL_DAYS, provider: 'whop', checkoutConfigured: isWhopConfigured() });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Plans fetch failed');
      res.status(500).json({ error: 'Failed to fetch plans' });
    }
  });

  router.get('/current', (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      // Entitlement, not the stored row: a cancelled/expired/paused or
      // period-ended paid subscription reports (and limits as) free.
      const planId = effectivePlanId(sub);
      const planConfig = getPlanConfig(planId);
      const daysLeftInTrial = sub?.trialEnd
        ? Math.max(0, Math.ceil((new Date(sub.trialEnd).getTime() - Date.now()) / 86400000))
        : null;
      const conversationsUsed = usageRepo.getCurrentMonthConversations(req.tenantId!);
      const documentsUsed = docRepo.countByStatus(req.tenantId!).total;
      const tier = getTierById(planId);
      res.json({
        planId,
        storedPlan: normalizePlanId(sub?.plan),
        entitled: planId !== 'free',
        planName: planDisplay(planId).name,
        // Display fields some dashboard surfaces read directly; without them
        // they rendered "$undefined/undefined" for the current plan.
        name: planDisplay(planId).name,
        price: tier?.monthly.price ?? 0,
        priceYearly: tier?.yearly.price ?? 0,
        currency: 'USD',
        interval: 'month',
        status: sub?.status || 'active',
        // Membership identifiers are billing-admin data, not viewer data.
        whopMembershipId: ['owner', 'admin'].includes(effectiveRole(req, tenantRepo)) ? (sub?.paddleSubscriptionId || null) : null,
        paddleSubscriptionId: ['owner', 'admin'].includes(effectiveRole(req, tenantRepo)) ? (sub?.paddleSubscriptionId || null) : null,
        currentPeriodStart: sub?.currentPeriodStart || null,
        currentPeriodEnd: sub?.currentPeriodEnd || null,
        trialEnd: sub?.trialEnd || null,
        cancelledAt: sub?.cancelledAt || null,
        onTrial: sub?.status === 'trialing' || false,
        daysLeftInTrial,
        conversationsLimit: planConfig.conversationLimit,
        conversationsUsed,
        documentsLimit: planConfig.documentsLimit,
        documentsUsed,
        teamMembers: planConfig.teamMembersLimit,
        features: planDisplay(planId).features,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Current subscription fetch failed');
      res.status(500).json({ error: 'Failed to fetch subscription' });
    }
  });

  router.get('/usage', async (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      // Tenants without a subscription row are on the free plan — return free
      // usage defaults instead of 404 so a fresh workspace's billing page
      // renders cleanly (mirrors /current).
      const plan = effectivePlanId(sub);
      const limits = getPlanConfig(plan);
      const tenantId = req.tenantId!;

      const convByMonth = new Map(conversationRepo.countByMonth(tenantId).map(r => [r.month, r.count]));
      const docsByMonth = new Map<string, number>();
      for (const d of docRepo.listByTenant(tenantId)) {
        const month = (d.createdAt || '').slice(0, 7);
        if (month) docsByMonth.set(month, (docsByMonth.get(month) || 0) + 1);
      }
      const usageRecords = usageRepo.listByTenant(tenantId).records;

      const usage = usageRecords.map(record => {
        const month = record.period;
        return {
          date: `${month}-01`,
          conversations: convByMonth.get(month) || 0,
          messages: record.messagesUsed,
          documentsUploaded: docsByMonth.get(month) || 0,
        };
      });
      if (usage.length === 0) {
        usage.push({ date: new Date().toISOString().slice(0, 7) + '-01', conversations: 0, messages: 0, documentsUploaded: 0 });
      }

      res.json({
        usage, plan, limits,
        subscription: sub ? { plan: normalizePlanId(sub.plan), status: sub.status, currentPeriodEnd: sub.currentPeriodEnd || null, trialEnd: sub.trialEnd || null } : null,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Usage fetch failed');
      res.status(500).json({ error: 'Failed to fetch usage' });
    }
  });

  // Whop-hosted checkout. When a Whop API key + account id are
  // configured, create a checkout configuration carrying the tenant id
  // in metadata — Whop copies that metadata onto the payment and
  // membership, so the webhook can bind the purchase to this workspace
  // even when the buyer pays with a different email. Without API
  // credentials, fall back to the static purchase URL (the webhook then
  // binds by membership/customer link or buyer email, and dead-letters
  // anything it cannot attribute). That fallback is ONLY for the
  // not-configured case: once credentials exist, a provider failure
  // throws so callers report it instead of selling an unbound checkout.
  async function tenantBoundCheckoutUrl(plan: string, interval: 'month' | 'year', tenantId: string): Promise<string> {
    const apiKey = process.env.WHOP_API_KEY;
    const accountId = process.env.WHOP_ACCOUNT_ID;
    const variantId = getTierWhopPlanId(plan, interval)
      || process.env[`WHOP_VARIANT_${plan.toUpperCase()}_${interval === 'year' ? 'YEARLY' : 'MONTHLY'}`]
      || process.env[`WHOP_PLAN_${plan.toUpperCase()}_${interval === 'year' ? 'YEARLY' : 'MONTHLY'}`]
      || '';
    if (!apiKey || !accountId || !variantId || !tenantId) return '';
    try {
      const resp = await fetch('https://api.whop.com/api/v1/checkout_configurations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'api-version-date': process.env.WHOP_API_VERSION_DATE || '2026-10-27-2',
        },
        body: JSON.stringify({
          account_id: accountId,
          variant_id: variantId,
          metadata: { tenant_id: tenantId },
        }),
      });
      if (!resp.ok) {
        // Provider is configured but refused: surface the failure.
        // Falling back to the static link here would silently drop the
        // tenant binding, so the purchase might credit no workspace.
        createContextLogger(logger).warn({ status: resp.status, plan }, 'Whop checkout configuration failed');
        throw new Error(`Whop checkout configuration failed (${resp.status})`);
      }
      const body: any = await resp.json().catch(() => null);
      const url = typeof body?.purchase_url === 'string' ? body.purchase_url : '';
      if (!/^https:\/\/(sandbox\.)?whop\.com\//.test(url)) {
        throw new Error('Whop checkout configuration returned no purchase URL');
      }
      return url;
    } catch (err: any) {
      createContextLogger(logger).warn({ err, plan }, 'Whop checkout configuration error');
      throw err;
    }
  }

  router.post('/checkout', billingAdmin, requireJsonObject, async (req: Request, res: Response) => {
    const rawPlan = String(req.body?.plan || '');
    const interval = billingPeriodFromBody(req.body);
    const error = validateRequiredEnum(rawPlan, 'plan', VALID_SUBSCRIPTION_PLANS);
    if (error) return validationError(res, [error]);
    if (!interval) return validationError(res, [{ field: 'billingPeriod', message: 'Must be month or year' }]);
    const plan = normalizePlanId(rawPlan);
    let boundUrl = '';
    try {
      boundUrl = await tenantBoundCheckoutUrl(plan, interval, req.tenantId || '');
    } catch {
      return res.status(502).json({ error: 'Checkout is temporarily unavailable. Please try again shortly.', provider: 'whop', checkoutConfigured: true, code: 'checkout_provider_error' });
    }
    const url = boundUrl || getTierCheckoutUrl(plan, interval);
    if (!url) return res.status(503).json({ error: 'Online checkout is not configured yet. Submit a plan request and the owner will activate it after review.', provider: 'whop', checkoutConfigured: false, code: 'checkout_not_configured' });
    res.json({ url, provider: 'whop', tenantBound: Boolean(boundUrl), interval });
  });

  router.post('/change-plan', billingAdmin, requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { plan } = req.body;
      const error = validateRequiredEnum(plan, 'plan', VALID_SUBSCRIPTION_PLANS);
      if (error) return validationError(res, [error]);

      const sub = subRepo.findByTenant(req.tenantId!);
      if (!sub) return res.status(404).json({ error: 'No active subscription' });

      // Only allow plan changes on active or trialing subscriptions
      if (sub.status !== 'active' && sub.status !== 'trialing') {
        return res.status(409).json({ error: `Cannot change plan while subscription is ${sub.status}` });
      }

      const newPlan = normalizePlanId(plan) as SubscriptionPlan;
      const interval = billingPeriodFromBody(req.body);
      if (!interval) return validationError(res, [{ field: 'billingPeriod', message: 'Must be month or year' }]);
      // Tenant-bound checkout configuration first (metadata tenant_id), so a
      // plan-change purchase paid with a different email still credits this
      // workspace; static hosted link only when checkout is not configured.
      let boundUrl = '';
      try {
        boundUrl = await tenantBoundCheckoutUrl(newPlan, interval, req.tenantId || '');
      } catch {
        return res.status(502).json({ error: 'Checkout is temporarily unavailable. Please try again shortly.', provider: 'whop', checkoutConfigured: true, code: 'checkout_provider_error' });
      }
      const url = boundUrl || getTierCheckoutUrl(newPlan, interval);
      if (!url) {
        return res.status(503).json({ error: `Plan "${newPlan}" checkout is not configured yet on Whop`, checkoutConfigured: false, code: 'checkout_not_configured' });
      }
      // Plan changes happen by purchasing the new tier on Whop; the webhook
      // activates it. Never flip the plan locally without payment.
      return res.status(409).json({ error: 'Change plan through Whop checkout', checkoutUrl: url, plan: newPlan, tenantBound: Boolean(boundUrl) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Plan change failed');
      res.status(500).json({ error: 'Failed to change plan' });
    }
  });

  router.post('/cancel', billingOwner, async (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      if (!sub) return res.status(404).json({ error: 'No active subscription' });

      if (sub.paddleSubscriptionId) {
        return res.status(409).json({ error: 'Cancel your membership in Whop', portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub' });
      }

      subRepo.update(req.tenantId!, {
        status: 'cancelled',
        plan: 'free',
        cancelledAt: new Date().toISOString(),
      });
      tenantRepo.update(req.tenantId!, { plan: 'free', subscriptionStatus: 'cancelled' });

      res.json({ message: 'Subscription cancelled' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Cancellation failed');
      res.status(500).json({ error: 'Failed to cancel subscription' });
    }
  });

  router.post('/resume', billingOwner, async (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      if (!sub) return res.status(404).json({ error: 'No subscription found' });

      if (sub.paddleSubscriptionId) {
        return res.status(409).json({ error: 'Resume your membership in Whop', portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub' });
      }

      // Resume only undoes a self-cancel, which downgrades to free at
      // cancel time. Anything else must not self-reactivate for free:
      // a cancelled PAID row was cancelled by the owner/provider (the
      // customer could otherwise undo an owner cancel and keep the paid
      // plan), and paused/expired/past_due need payment or the owner.
      if (sub.status === 'active' || sub.status === 'trialing') {
        return res.status(409).json({ error: 'Subscription is already active' });
      }
      if (sub.status !== 'cancelled') {
        return res.status(409).json({ error: `Cannot resume a ${sub.status} subscription. Complete checkout or contact support.` });
      }
      if (normalizePlanId(sub.plan) !== 'free') {
        return res.status(409).json({ error: 'This paid plan was cancelled and cannot be resumed for free. Complete checkout to reactivate it.' });
      }

      const now = new Date().toISOString();
      subRepo.update(req.tenantId!, {
        status: 'active', plan: 'free',
        currentPeriodStart: now,
        currentPeriodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
        trialEnd: null, cancelledAt: null,
      });
      tenantRepo.update(req.tenantId!, { plan: 'free', subscriptionStatus: 'active' });

      res.json({ message: 'Subscription resumed' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Resume failed');
      res.status(500).json({ error: 'Failed to resume subscription' });
    }
  });

  router.post('/manage', billingAdmin, async (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      if (!sub) return res.status(404).json({ error: 'No subscription found' });

      const tenant = tenantRepo.findById(req.tenantId!);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

      void tenant;
      res.json({ url: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub', provider: 'whop' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Manage billing failed');
      res.status(500).json({ error: 'Failed to open billing management' });
    }
  });

  router.get('/payment-history', billingAdmin, async (req: Request, res: Response) => {
    try {
      const { invoices } = invoiceRepo.findByTenant(req.tenantId!);
      const { payments } = paymentRepo.findByTenant(req.tenantId!);
      res.json({ invoices, payments });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Payment history fetch failed');
      res.status(500).json({ error: 'Failed to fetch payment history' });
    }
  });

  return router;
}
