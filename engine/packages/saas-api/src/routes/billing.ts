import { Router, Request, Response } from 'express';
import { SubscriptionRepository, TenantRepository, InvoiceRepository, PaymentRepository, BillingEventRepository, getPlanConfig, getTierById, WHOP_TIERS, WHOP_TRIAL_DAYS, getTierWhopPlanId, isWhopConfigured, whopCheckoutConfigState, whopVariantId, effectivePlanId, normalizePlanId, pastDueGraceEndsAt, ConversationRepository, UsageRepository, KbDocumentRepository } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validationError, validateRequiredEnum, VALID_SUBSCRIPTION_PLANS } from '../middleware/validate';
import { adminOrOwner, ownerOnly, effectiveRoleAsync } from '../middleware/roles';
import type { AsyncSqlDatabase, SubscriptionPlan } from '@conversation-engine/saas-core';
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
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();
  // Billing mutations are admin/owner work; cancelling or resuming the
  // subscription is owner-only. Viewers/support must never move money.
  const billingAdmin = adminOrOwner(tenantRepo, asyncDb);
  const billingOwner = ownerOnly(tenantRepo, asyncDb);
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
          // Static purchase links are unbound and never handed out;
          // checkout is only the tenant-bound URL from POST /checkout.
          whopCheckoutUrls: { monthly: '', yearly: '' },
          checkoutConfigured: whopCheckoutConfigState(t.id, 'month') === 'bound' || whopCheckoutConfigState(t.id, 'year') === 'bound',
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

  router.get('/current', async (req: Request, res: Response) => {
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
      // latency-1832: one async-pool role read (was two sync-bridge
      // effectiveRole calls); same fail-closed verdict, fresher.
      const isBillingAdmin = ['owner', 'admin'].includes(
        await effectiveRoleAsync(req, tenantRepo, asyncDb));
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
        whopMembershipId: isBillingAdmin ? (sub?.paddleSubscriptionId || null) : null,
        paddleSubscriptionId: isBillingAdmin ? (sub?.paddleSubscriptionId || null) : null,
        currentPeriodStart: sub?.currentPeriodStart || null,
        currentPeriodEnd: sub?.currentPeriodEnd || null,
        trialEnd: sub?.trialEnd || null,
        cancelledAt: sub?.cancelledAt || null,
        // Webhook records cancel_at_period_end here; without exposing it
        // the dashboard showed a plain active plan until access ended.
        scheduledChangeAction: sub?.scheduledChangeAction || null,
        scheduledChangeAt: sub?.scheduledChangeAt || null,
        cancelAtPeriodEnd: sub?.scheduledChangeAction === 'cancel',
        // Bounded past_due grace deadline (Phase 1C): after this the
        // paid plan meters as free until a recovery payment lands.
        pastDueGraceEndsAt: pastDueGraceEndsAt(sub),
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
      // dash1353: listByTenant pages the newest 12 months and returns
      // the full month total beside them — ship it so the billing
      // page can disclose the cut instead of reading as complete.
      const usagePage = usageRepo.listByTenant(tenantId);
      const usageRecords = usagePage.records;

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
        usage, usageTotalMonths: usagePage.total, plan, limits,
        subscription: sub ? { plan: normalizePlanId(sub.plan), status: sub.status, currentPeriodEnd: sub.currentPeriodEnd || null, trialEnd: sub.trialEnd || null } : null,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Usage fetch failed');
      res.status(500).json({ error: 'Failed to fetch usage' });
    }
  });

  // Whop-hosted checkout, tenant-bound only. A checkout configuration
  // carrying the tenant id in metadata is the only URL ever returned:
  // Whop copies that metadata onto the payment and membership, so the
  // webhook credits this workspace even when the buyer pays with a
  // different email. Static purchase links are unbound and are NEVER
  // a fallback — a purchase through one can credit no workspace.
  // Partial Whop config (some of API key / account id / variant id /
  // static link present, bound checkout impossible) throws a
  // misconfiguration error so callers surface it; only a completely
  // unconfigured checkout returns '' (plan-request fallback).
  async function tenantBoundCheckoutUrl(plan: string, interval: 'month' | 'year', tenantId: string): Promise<string> {
    const state = whopCheckoutConfigState(plan, interval);
    if (state === 'none') return '';
    if (state === 'partial' || !tenantId) {
      createContextLogger(logger).warn({ plan, interval }, 'Whop checkout partially configured; refusing unbound checkout');
      throw Object.assign(new Error('Whop checkout is partially configured'), { code: 'checkout_misconfigured' });
    }
    const apiKey = process.env.WHOP_API_KEY;
    const accountId = process.env.WHOP_ACCOUNT_ID;
    const variantId = whopVariantId(plan, interval) || getTierWhopPlanId(plan, interval);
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
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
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

  function checkoutErrorResponse(err: any, res: Response) {
    if (err?.code === 'checkout_misconfigured') {
      return res.status(502).json({ error: 'Online checkout is misconfigured and has been paused so purchases credit the right workspace. Please submit a plan request or try again shortly.', provider: 'whop', checkoutConfigured: true, code: 'checkout_misconfigured' });
    }
    return res.status(502).json({ error: 'Checkout is temporarily unavailable. Please try again shortly.', provider: 'whop', checkoutConfigured: true, code: 'checkout_provider_error' });
  }

  /**
   * A workspace with a live Whop membership must never be sent to a
   * fresh checkout: checkout creates a SECOND membership and both
   * renew — the plan-change double charge (Phase 1C). Plan changes go
   * through Whop's change_variant on the existing membership instead.
   * past_due counts as live (Whop is still retrying that membership);
   * cancelled/expired memberships may check out again.
   */
  function liveWhopMembership(tenantId: string) {
    const sub = subRepo.findByTenant(tenantId);
    if (!sub?.paddleSubscriptionId) return null;
    if (!['active', 'trialing', 'past_due'].includes(sub.status)) return null;
    if (normalizePlanId(sub.plan) === 'free') return null;
    return sub;
  }

  /** Billing interval of the bound variant, from its recorded price id. */
  function currentInterval(sub: { plan: string; paddlePriceId?: string }): 'month' | 'year' | null {
    if (!sub.paddlePriceId) return null;
    if (sub.paddlePriceId === getTierWhopPlanId(sub.plan, 'year')
      || sub.paddlePriceId === whopVariantId(sub.plan, 'year')) return 'year';
    if (sub.paddlePriceId === getTierWhopPlanId(sub.plan, 'month')
      || sub.paddlePriceId === whopVariantId(sub.plan, 'month')) return 'month';
    return null;
  }

  router.post('/checkout', billingAdmin, requireJsonObject, async (req: Request, res: Response) => {
    const rawPlan = String(req.body?.plan || '');
    const interval = billingPeriodFromBody(req.body);
    const error = validateRequiredEnum(rawPlan, 'plan', VALID_SUBSCRIPTION_PLANS);
    if (error) return validationError(res, [error]);
    if (!interval) return validationError(res, [{ field: 'billingPeriod', message: 'Must be month or year' }]);
    const plan = normalizePlanId(rawPlan);
    if (plan === 'free') {
      // No Whop product sells the free plan; answering
      // checkout_not_configured sent downgrading customers to the
      // plan-request flow instead of cancelling in Whop.
      return res.status(409).json({ error: 'The Free plan needs no checkout. To downgrade, cancel your membership in Whop — access continues until the period ends.', provider: 'whop', code: 'free_plan_no_checkout', portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub' });
    }
    // Double-charge guard: a live Whop membership already bills this
    // workspace; a new checkout would create a second one. Route the
    // customer to change-plan (change_variant) instead.
    const live = liveWhopMembership(req.tenantId || '');
    if (live) {
      return res.status(409).json({
        error: live.status === 'past_due'
          ? 'Your Whop membership is past due and Whop is retrying the payment. Update your payment method in Whop — a new checkout would bill you twice.'
          : 'You already have an active Whop membership. Use Change plan instead of a new checkout so you are not billed twice.',
        provider: 'whop', code: 'existing_membership_use_change_plan',
        currentPlan: normalizePlanId(live.plan), portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub',
      });
    }
    let boundUrl = '';
    try {
      boundUrl = await tenantBoundCheckoutUrl(plan, interval, req.tenantId || '');
    } catch (err: any) {
      return checkoutErrorResponse(err, res);
    }
    if (!boundUrl) return res.status(503).json({ error: 'Online checkout is not configured yet. Submit a plan request and the owner will activate it after review.', provider: 'whop', checkoutConfigured: false, code: 'checkout_not_configured' });
    res.json({ url: boundUrl, provider: 'whop', tenantBound: true, interval });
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
      if (newPlan === 'free') {
        return res.status(409).json({ error: 'To downgrade to Free, cancel your membership in Whop — access continues until the period ends.', provider: 'whop', code: 'free_plan_no_checkout', portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub' });
      }
      const interval = billingPeriodFromBody(req.body);
      if (!interval) return validationError(res, [{ field: 'billingPeriod', message: 'Must be month or year' }]);

      // No live Whop membership (free / owner-activated): a tenant-bound
      // checkout is the first membership, not a second one.
      if (!sub.paddleSubscriptionId || normalizePlanId(sub.plan) === 'free') {
        let boundUrl = '';
        try {
          boundUrl = await tenantBoundCheckoutUrl(newPlan, interval, req.tenantId || '');
        } catch (err: any) {
          return checkoutErrorResponse(err, res);
        }
        if (!boundUrl) {
          return res.status(503).json({ error: `Plan "${newPlan}" checkout is not configured yet on Whop`, checkoutConfigured: false, code: 'checkout_not_configured' });
        }
        return res.status(409).json({ error: 'Change plan through Whop checkout', checkoutUrl: boundUrl, plan: newPlan, tenantBound: true });
      }

      // Live membership: NEVER a fresh checkout (that created a second
      // renewing membership — the double charge). Switch the existing
      // membership's variant in Whop (POST /memberships/{id}/
      // change_variant, proration_behavior 'none': no charge now, the
      // new price applies at the next renewal, same renewal date).
      // Whop only allows same-currency, same-billing-period changes,
      // so a month<->year switch cannot be done this way and must not
      // fall back to checkout either — the customer cancels at period
      // end in Whop and checks out after it ends (or contacts support).
      const fromInterval = currentInterval(sub as any);
      if (normalizePlanId(sub.plan) === newPlan && (fromInterval === null || fromInterval === interval)) {
        return res.status(409).json({ error: `You are already on the ${newPlan} plan.`, provider: 'whop', code: 'already_on_plan', plan: newPlan });
      }
      if (fromInterval !== null && fromInterval !== interval) {
        return res.status(409).json({
          error: 'Switching between monthly and yearly billing cannot be done on your current Whop membership without double-billing. Cancel at period end in Whop, then choose the new billing period after it ends — or contact support and we will move you.',
          provider: 'whop', code: 'plan_change_interval_unsupported',
          portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub',
        });
      }
      const variantId = whopVariantId(newPlan, interval) || getTierWhopPlanId(newPlan, interval);
      const apiKey = process.env.WHOP_API_KEY;
      if (!apiKey || !variantId) {
        return res.status(503).json({ error: 'Plan changes are not configured yet on Whop. Contact support to change your plan — do not buy a second membership.', checkoutConfigured: false, code: 'checkout_not_configured' });
      }
      let resp: any;
      try {
        resp = await fetch(`https://api.whop.com/api/v1/memberships/${encodeURIComponent(sub.paddleSubscriptionId)}/change_variant`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'api-version-date': process.env.WHOP_API_VERSION_DATE || '2026-10-27-2',
          },
          body: JSON.stringify({ variant_id: variantId, proration_behavior: 'none' }),
          signal: AbortSignal.timeout(15000),
        });
      } catch (err: any) {
        createContextLogger(logger).warn({ err, plan: newPlan }, 'Whop change_variant request failed');
        return res.status(502).json({ error: 'Plan change is temporarily unavailable. Please try again shortly — your current plan is unchanged.', provider: 'whop', code: 'plan_change_provider_error' });
      }
      if (!resp.ok) {
        createContextLogger(logger).warn({ status: resp.status, plan: newPlan }, 'Whop change_variant rejected');
        return res.status(502).json({ error: 'Whop could not change your plan. Your current plan is unchanged — please contact support.', provider: 'whop', code: 'plan_change_provider_error' });
      }
      // Whop accepted the switch on the SAME membership. Reflect it
      // locally now (the membership.updated webhook will confirm with
      // the same values); period dates and membership id are unchanged,
      // so there is exactly one renewing membership throughout.
      subRepo.update(req.tenantId!, { plan: newPlan, paddlePriceId: variantId } as any);
      tenantRepo.update(req.tenantId!, { plan: newPlan } as any);
      return res.json({
        changed: true, plan: newPlan, interval, provider: 'whop',
        message: `Your plan is now ${newPlan}. No charge today — the new price applies at your next renewal${sub.currentPeriodEnd ? ` on ${sub.currentPeriodEnd.slice(0, 10)}` : ''}.`,
        currentPeriodEnd: sub.currentPeriodEnd || null,
      });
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
      // plan), and paused/expired need payment or the owner. past_due
      // keeps its plan during Whop's retry grace, but only a recovery
      // payment (or the owner) returns it to active — not self-resume.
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
      // dash0653-dec29: both repos cap at the newest 20 rows and
      // return the full total beside the page — ship both totals so
      // the Billing payment-history table can name its cut instead
      // of posing as the complete record past ~20 monthly payments.
      const { invoices, total: invoicesTotal } = invoiceRepo.findByTenant(req.tenantId!);
      const { payments, total: paymentsTotal } = paymentRepo.findByTenant(req.tenantId!);
      res.json({ invoices, payments, invoicesTotal, paymentsTotal });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Payment history fetch failed');
      res.status(500).json({ error: 'Failed to fetch payment history' });
    }
  });

  return router;
}
