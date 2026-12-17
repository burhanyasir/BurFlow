import { Router, Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  SubscriptionRepository, TenantRepository, UserRepository,
  InvoiceRepository, PaymentRepository, BillingEventRepository,
  PaddleCustomerRepository, findPlanByWhopPlanId, getTierWhopPlanId, SubscriptionPlan,
  PAST_DUE_GRACE_DAYS, PAST_DUE_GRACE_ACTION,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:whop-webhook');

/**
 * Whop webhooks (Standard Webhooks spec, Whop variant):
 * headers webhook-id / webhook-timestamp / webhook-signature (v1,<base64>),
 * HMAC-SHA256 over `${id}.${timestamp}.${rawBody}` keyed by the literal
 * ws_... secret bytes (prefix included, not base64-decoded).
 *
 * Event names verified against Whop's current docs (2026-12-16,
 * docs.whop.com/developer/guides/webhooks + membership-updated /
 * payment-succeeded references): the documented membership events are
 * membership.activated, membership.trial_ending_soon and
 * membership.updated. Losing access (immediate cancel, period-end cancel
 * landing, failed payment, user leaving) arrives as membership.updated
 * with the new lifecycle state in data.status — there is no documented
 * deactivation event, so handling only membership.deactivated /
 * membership.went_invalid (legacy names, still accepted here) meant a
 * churned workspace kept its paid plan forever. membership.updated also
 * fires for activations, cancel_at_period_end toggles and metadata edits,
 * so it is classified by data.status, never by name alone.
 *
 * Whop does not guarantee delivery order and retries failed deliveries
 * for ~3 days with the same webhook-id. Two consequences handled below:
 *   - Ordering: an event whose Whop-side timestamp (data.updated_at /
 *     envelope timestamp) is older than the newest already-applied event
 *     for the tenant is stale and must not resurrect (or kill) a plan.
 *   - Idempotency: only a successfully processed event blocks a retry.
 *     Dead-lettered / ignored records are reprocessed on redelivery, so a
 *     transient attribution or config failure cannot poison the event id
 *     forever. Processing failures return 500 so Whop retries.
 *
 * Current Whop payloads are flat: `variant_id` (the price id, still
 * plan_-prefixed), `customer_email`, `membership_id`, `user_id` /
 * `member_id`. Older payloads nest `plan.id`, `user.email`,
 * `membership.id`. Both shapes are parsed — reading only the nested
 * shape meant a real purchase returned 200 while the workspace stayed
 * on the free plan. Amounts likewise arrive as money objects
 * (`total: { amount: "49.00", currency: "usd" }`) in the current shape
 * and as plain numbers (`final_amount: 49`) in older ones.
 *
 * Tenant attribution, strongest first:
 *   1. checkout metadata tenant id (metadata.tenant_id / tenantId),
 *      validated against an existing tenant row;
 *   2. prior membership link (subscriptions.paddle_subscription_id);
 *   3. prior customer link (subscriptions.paddle_customer_id);
 *   4. prior payment link (invoices.paddle_invoice_id) — refund/dispute
 *      events may carry only a payment_id, with no membership, customer
 *      or email, and used to dead-letter as tenant-unresolved;
 *   5. buyer email matched to a workspace owner, then to a team member.
 * A payment_id whose recorded invoice belongs to a different tenant
 * than the one attribution resolved is a mismatch, not a match: the
 * event dead-letters instead of revoking the wrong workspace.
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
/**
 * Refund / dispute events (Phase 1C; Whop docs 2026-12-17,
 * developer/guides/refunds-and-disputes): refund.created /
 * refund.updated and dispute.created / dispute.updated /
 * dispute_alert.created. These used to fall through to 'ignore', so a
 * fully refunded (or chargeback-lost) workspace kept its paid plan and
 * its invoice still read 'paid'. payment.refunded is accepted as a
 * legacy alias. NOTE: the Whop webhook subscription must include
 * these event types or they never arrive.
 */
export const WHOP_REFUND_EVENTS = new Set(['refund.created', 'refund.updated', 'payment.refunded']);
export const WHOP_DISPUTE_EVENTS = new Set(['dispute.created', 'dispute.updated', 'dispute_alert.created']);
/** Status-carrying events: classified by data.status, see whopEventAction. */
export const WHOP_MEMBERSHIP_UPDATE_EVENTS = new Set(['membership.updated', 'membership.cancel_at_period_end_changed']);

function str(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function boolOrNull(...values: unknown[]): boolean | null {
  for (const v of values) {
    if (typeof v === 'boolean') return v;
  }
  return null;
}

/** Parse an ISO timestamp to epoch ms; null when absent/unparseable. */
function timeMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface WhopAmount { amount: number | null; currency: string }

/**
 * Payment amount across payload generations: money objects
 * ({ amount: "49.00", currency: "usd" }), numeric strings, and plain
 * numbers (legacy final_amount / total). Reading only a numeric
 * data.total recorded every current-shape payment as amount 0.
 */
export function parseWhopAmount(event: any): WhopAmount {
  const data = event?.data && typeof event.data === 'object' ? event.data : {};
  const candidates = [
    data.total, data.final_amount, data.amount_charged, data.presentment_total,
    data.amount, data.subtotal, data.usd_total,
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) {
      return { amount: c, currency: str(data.currency).toUpperCase() || 'USD' };
    }
    if (typeof c === 'string' && c.trim() && Number.isFinite(Number(c))) {
      return { amount: Number(c), currency: str(data.currency).toUpperCase() || 'USD' };
    }
    if (c && typeof c === 'object' && c.amount !== undefined && c.amount !== null && Number.isFinite(Number(c.amount))) {
      return {
        amount: Number(c.amount),
        currency: (str(c.currency, data.currency).toUpperCase() || 'USD'),
      };
    }
  }
  return { amount: null, currency: str(data.currency).toUpperCase() || 'USD' };
}

export interface ParsedWhopEvent {
  type: string;
  variantId: string;
  membershipId: string;
  customerId: string;
  customerEmail: string;
  metadataTenantId: string;
  /** Membership lifecycle status (data.status), lowercased; '' if absent. */
  status: string;
  cancelAtPeriodEnd: boolean | null;
  /** Legacy validity flag (data.valid); null when absent. */
  valid: boolean | null;
  /** Whop-side event time (epoch ms) for ordering; null when unknown. */
  eventTimeMs: number | null;
  currentPeriodEnd: string;
  amount: number | null;
  currency: string;
  /** Payment the event is about (refund/dispute target); '' if absent. */
  paymentId: string;
  /** Cumulative refunded amount when the payload carries one. */
  refundedAmount: number | null;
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
  const { amount, currency } = parseWhopAmount(event);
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
    status: str(data.status, membership.status).toLowerCase(),
    cancelAtPeriodEnd: boolOrNull(data.cancel_at_period_end, membership.cancel_at_period_end),
    valid: boolOrNull(data.valid, membership.valid),
    eventTimeMs:
      timeMs(data.updated_at) ?? timeMs(membership.updated_at)
      ?? timeMs(event?.timestamp) ?? timeMs(data.created_at)
      ?? timeMs(data.paid_at) ?? timeMs(membership.created_at),
    currentPeriodEnd: str(
      data.current_period_end, data.renewal_period_end, data.cancels_at, data.expires_at,
      membership.current_period_end, membership.renewal_period_end,
      membership.cancels_at, membership.expires_at,
    ),
    amount,
    currency,
    paymentId: str(
      data.payment_id, data.payment?.id,
      type.startsWith('payment.') ? data.id : '',
    ),
    refundedAmount: (() => {
      const c = data.refunded_amount ?? data.payment?.refunded_amount;
      if (typeof c === 'number' && Number.isFinite(c)) return c;
      if (c && typeof c === 'object' && Number.isFinite(Number(c.amount))) return Number(c.amount);
      if (typeof c === 'string' && c.trim() && Number.isFinite(Number(c))) return Number(c);
      return null;
    })(),
  };
}

export type WhopAction = 'activate' | 'deactivate' | 'past_due' | 'refund' | 'dispute' | 'ignore' | 'unknown';

/**
 * What a Whop event means for workspace entitlement. Membership events
 * are classified by the payload status (Whop's documented contract for
 * membership.updated); legacy deactivation names still downgrade.
 * cancel_at_period_end with an active status keeps access until the
 * period ends — the later membership.updated with a terminal status is
 * what downgrades. past_due keeps the plan (Whop is retrying the
 * charge) but marks the subscription past_due.
 */
export function whopEventAction(parsed: ParsedWhopEvent): WhopAction {
  const { type, status } = parsed;
  if (WHOP_REFUND_EVENTS.has(type)) return 'refund';
  if (WHOP_DISPUTE_EVENTS.has(type)) return 'dispute';
  if (type === 'payment.succeeded') return 'activate';
  if (WHOP_DEACTIVATE_EVENTS.has(type)) return 'deactivate';
  if (WHOP_ACTIVATE_EVENTS.has(type) || WHOP_MEMBERSHIP_UPDATE_EVENTS.has(type)) {
    switch (status) {
      case 'active':
      case 'trialing':
        return 'activate';
      case 'past_due':
        return 'past_due';
      case 'canceled':
      case 'cancelled':
      case 'expired':
      case 'completed':
      case 'unresolved':
        return 'deactivate';
      case 'canceling':
      case 'cancelling':
      case 'scheduled':
      case 'drafted':
      case 'pending':
        // Cancellation scheduled / not yet started: access is unchanged
        // until a terminal status lands.
        return 'ignore';
      case '':
        break;
      default:
        return 'unknown';
    }
    if (parsed.valid === false) return 'deactivate';
    if (parsed.valid === true) return 'activate';
    if (WHOP_ACTIVATE_EVENTS.has(type)) return 'activate';
    // membership.updated with no status/validity we can read: never guess
    // an entitlement change — dead-letter it for owner reconciliation.
    return 'unknown';
  }
  return 'ignore';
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
    if (parsed.paymentId) {
      const byPayment = deps.invoiceRepo.findByPaddleInvoiceId(parsed.paymentId);
      if (byPayment) return { tenantId: byPayment.tenantId };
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

  function recordEvent(eventId: string, type: string, status: string, tenantId: string | null, event: any): void {
    deps.eventRepo.upsert({
      tenantId: tenantId || undefined,
      paddleEventId: eventId,
      eventType: type,
      status,
      payload: JSON.stringify(event).slice(0, 8000),
    } as any);
  }

  function deadLetter(eventId: string, type: string, reason: string, tenantId: string | null, event: any): void {
    createContextLogger(logger).error(
      { type, reason, tenantId, eventId },
      'Whop event dead-lettered — manual recovery required',
    );
    // A failed dead-letter write must fail the delivery (500 -> Whop
    // retries) instead of returning 200 with the purchase unrecoverable.
    recordEvent(eventId, type, `dead_letter:${reason}`, tenantId, event);
  }

  /**
   * Newest Whop-side event time already applied for this tenant, from the
   * stored payloads of processed / manually-resolved events. Delivery
   * order is not guaranteed, so an older event arriving late must not
   * undo a newer lifecycle change. Payloads are truncated at 8000 chars,
   * so fall back to scanning the raw text when JSON parsing fails.
   */
  function latestAppliedEventTimeMs(tenantId: string): number | null {
    let latest: number | null = null;
    const { events } = deps.eventRepo.listByTenant(tenantId, 1, 500);
    for (const row of events as any[]) {
      if (row.status !== 'processed' && row.status !== 'resolved:manual') continue;
      let ms: number | null = null;
      try {
        ms = parseWhopEvent(JSON.parse(row.payload || '{}')).eventTimeMs;
      } catch {
        const m = /"(?:updated_at|timestamp|created_at|paid_at)"\s*:\s*"([^"]+)"/.exec(String(row.payload || ''));
        ms = m ? timeMs(m[1]) : null;
      }
      if (ms !== null && (latest === null || ms > latest)) latest = ms;
    }
    return latest;
  }

  function recordInvoice(tenantId: string, parsed: ParsedWhopEvent, data: any): void {
    if (parsed.type !== 'payment.succeeded' || !data.id) return;
    if (!deps.subRepo.findByTenant(tenantId)) deps.subRepo.init(tenantId, 'free');
    const sub = deps.subRepo.findByTenant(tenantId)!;
    // A redelivery whose payload carries no amount must not erase the
    // amount an earlier delivery recorded for the same payment.
    const existingInvoice = parsed.amount === null
      ? deps.invoiceRepo.findByPaddleInvoiceId(data.id)
      : null;
    if (parsed.amount === null && !existingInvoice) {
      createContextLogger(logger).error(
        { tenantId, paymentId: data.id },
        'Whop payment.succeeded carried no parseable amount — invoice recorded as 0',
      );
    }
    // invoices.subscription_id is an FK to the INTERNAL subscriptions.id.
    // Passing the Whop membership id (mem_...) failed the FK on every
    // payment and the error was swallowed, so no invoice ever existed.
    deps.invoiceRepo.upsert({
      tenantId, paddleInvoiceId: data.id, subscriptionId: sub.id,
      status: 'paid', amount: parsed.amount ?? existingInvoice?.amount ?? 0,
      currency: parsed.amount === null && existingInvoice ? existingInvoice.currency : parsed.currency,
      paidAt: str(data.paid_at, data.created_at) || new Date().toISOString(),
      periodStart: str(data.current_period_start) || new Date().toISOString(),
      periodEnd: parsed.currentPeriodEnd || sub.currentPeriodEnd || new Date().toISOString(),
    } as any);
  }

  /**
   * Refund / dispute reconciliation (Phase 1C).
   * - The invoice for the refunded/disputed payment is marked
   *   refunded / partially_refunded / refund_pending / disputed —
   *   payment history must not keep reading 'paid' for returned money.
   * - Entitlement is revoked only for a FULL refund (or a lost /
   *   prevented dispute) on the membership currently bound to the
   *   tenant, and only when the refunded payment belongs to the
   *   current period: refunding an old period's payment after a
   *   renewal already paid must not kill the renewed plan. A partial
   *   refund keeps the plan (Whop keeps the membership valid too) —
   *   but partials are cumulative: several partial refunds that add
   *   up to the full payment amount revoke, even when each event
   *   only carries its own slice.
   * - A dispute later WON after a lost/prevented dispute already
   *   revoked the plan reactivates it (the money came back), as long
   *   as the paid period the payment covered has not ended and no
   *   newer plan has replaced it.
   * - Pending/processing refunds and open disputes record state but
   *   do not revoke yet; the terminal refund.updated / dispute.updated
   *   does. Failed/cancelled refunds change nothing.
   * `revoke=false` is the stale/out-of-order path: invoice truth is
   * still recorded, entitlement is left to the newer event.
   */
  function applyRefundOrDispute(tenantId: string, parsed: ParsedWhopEvent, data: any, revoke: boolean): void {
    const isDispute = WHOP_DISPUTE_EVENTS.has(parsed.type);
    const status = parsed.status;
    if (!deps.subRepo.findByTenant(tenantId)) deps.subRepo.init(tenantId, 'free');
    const sub = deps.subRepo.findByTenant(tenantId)!;
    const invoice = parsed.paymentId ? deps.invoiceRepo.findByPaddleInvoiceId(parsed.paymentId) : null;
    // An invoice belonging to another tenant must never be mutated by
    // this tenant's event (attribution said this tenant; the payment
    // record disagrees — trust neither for the invoice row).
    const ownInvoice = invoice && invoice.tenantId === tenantId ? invoice : null;

    const isPendingEarly = !isDispute && ['pending', 'processing', 'refund_processing'].includes(status);
    const isFailedEarly = !isDispute && ['failed', 'refund_failed', 'canceled', 'cancelled'].includes(status);
    // Cumulative refunded total for this payment. Whop may report each
    // partial refund as its own amount, a running refunded_amount, or
    // both; taking only this event's amount meant $20 + $29 refunded
    // on a $49 payment never counted as full. Sum distinct terminal
    // refund events already processed for the payment (dedupe by
    // refund id, so refund.created + refund.updated for the same
    // refund count once), and take the max against any cumulative
    // refunded_amount figures so neither shape double-counts.
    let cumulativeRefunded: number | null = parsed.refundedAmount;
    if (!isDispute && parsed.paymentId && !isFailedEarly) {
      const thisRefundId = str(data.id);
      const seenRefundIds = new Set<string>();
      let priorSum = 0;
      let priorCumulative: number | null = null;
      const { events } = deps.eventRepo.listByTenant(tenantId, 1, 500);
      for (const row of events as any[]) {
        if (row.status !== 'processed' && row.status !== 'resolved:manual') continue;
        let prior: ParsedWhopEvent;
        let priorData: any;
        try {
          const priorEvent = JSON.parse(row.payload || '{}');
          prior = parseWhopEvent(priorEvent);
          priorData = priorEvent.data || {};
        } catch { continue; }
        if (!WHOP_REFUND_EVENTS.has(prior.type) || prior.paymentId !== parsed.paymentId) continue;
        if (['pending', 'processing', 'refund_processing', 'failed', 'refund_failed', 'canceled', 'cancelled'].includes(prior.status)) continue;
        const priorRefundId = str(priorData.id);
        if (priorRefundId && (priorRefundId === thisRefundId || seenRefundIds.has(priorRefundId))) continue;
        if (priorRefundId) seenRefundIds.add(priorRefundId);
        if (prior.amount !== null) priorSum += prior.amount;
        if (prior.refundedAmount !== null) {
          priorCumulative = priorCumulative === null ? prior.refundedAmount : Math.max(priorCumulative, prior.refundedAmount);
        }
      }
      const thisSlice = isPendingEarly ? 0 : (parsed.amount ?? 0);
      const summed = priorSum + thisSlice;
      cumulativeRefunded = Math.max(cumulativeRefunded ?? 0, priorCumulative ?? 0, summed);
      if (cumulativeRefunded === 0 && parsed.refundedAmount === null && parsed.amount === null) {
        cumulativeRefunded = null;
      }
    }
    const refundedTotal = isDispute ? (parsed.refundedAmount ?? parsed.amount) : cumulativeRefunded;
    const invoiceAmount = ownInvoice?.amount ?? null;
    const isFull = isDispute
      ? status === 'lost' || status === 'prevented'
      : refundedTotal !== null && invoiceAmount !== null && invoiceAmount > 0
        ? refundedTotal >= invoiceAmount - 0.005
        // No invoice/amount to compare: a terminal refund status with
        // no partial amount stated is treated as full (Whop's
        // membership auto-update does the same); an explicit amount
        // with no invoice cannot be proven partial, so it also
        // revokes — the owner can re-activate from the dead-letter /
        // billing-event record if it was in fact partial.
        : true;
    const isPending = !isDispute && ['pending', 'processing', 'refund_processing'].includes(status);
    const isFailed = !isDispute && ['failed', 'refund_failed', 'canceled', 'cancelled'].includes(status);
    const disputeOpen = isDispute && !['lost', 'prevented', 'won', 'warning_closed'].includes(status);

    if (ownInvoice && !isFailed) {
      const nextStatus = isDispute
        ? status === 'won'
          // Won after a lost dispute marked it refunded: the money is
          // back, so the invoice reads paid again (reactivation below).
          ? (['disputed', 'refunded'].includes(ownInvoice.status) ? 'paid' : ownInvoice.status)
          : status === 'warning_closed'
            ? (ownInvoice.status === 'disputed' ? 'paid' : ownInvoice.status)
            : isFull ? 'refunded' : 'disputed'
        : isPending ? 'refund_pending' : isFull ? 'refunded' : 'partially_refunded';
      if (nextStatus !== ownInvoice.status) {
        deps.invoiceRepo.upsert({
          tenantId, paddleInvoiceId: ownInvoice.paddleInvoiceId, subscriptionId: sub.id,
          status: nextStatus, amount: ownInvoice.amount, currency: ownInvoice.currency,
          paidAt: ownInvoice.paidAt || undefined,
          periodStart: ownInvoice.periodStart, periodEnd: ownInvoice.periodEnd,
        } as any);
      }
    } else if (!ownInvoice && parsed.paymentId && !isFailed && !disputeOpen) {
      // No invoice was ever recorded for this payment (webhook gap):
      // record the refund itself so payment history shows the reversal
      // instead of nothing. Amount is the refunded total when known.
      deps.invoiceRepo.upsert({
        tenantId, paddleInvoiceId: parsed.paymentId, subscriptionId: sub.id,
        status: isPending ? 'refund_pending' : 'refunded',
        amount: refundedTotal ?? 0, currency: parsed.currency,
        paidAt: str(data.created_at) || new Date().toISOString(),
        periodStart: sub.currentPeriodStart || new Date().toISOString(),
        periodEnd: sub.currentPeriodEnd || new Date().toISOString(),
      } as any);
    }

    // Dispute won after revocation: restore the paid plan the lost /
    // prevented dispute took away. Only when the workspace is still on
    // free (no newer purchase replaced it), the payment's period has
    // not ended, the membership still matches the bound one, and the
    // tier is mappable — never guess a plan or an open-ended period.
    // `revoke=false` is the stale/out-of-order path: a newer event has
    // already decided entitlement, so it must not reactivate either.
    if (isDispute && status === 'won') {
      if (!revoke || sub.plan !== 'free') return;
      const boundWon = sub.paddleSubscriptionId || '';
      if (boundWon && parsed.membershipId && boundWon !== parsed.membershipId) return;
      const periodEnd = ownInvoice?.periodEnd || sub.currentPeriodEnd || '';
      const periodEndMs = timeMs(periodEnd);
      if (periodEndMs === null || periodEndMs <= Date.now()) return;
      const restoredPlan = findPlanByWhopPlanId(parsed.variantId)
        || findPlanByWhopPlanId(sub.paddlePriceId || '');
      if (!restoredPlan) return;
      deps.subRepo.update(tenantId, {
        status: 'active', plan: restoredPlan, cancelledAt: null,
        currentPeriodEnd: periodEnd,
        ...(ownInvoice?.periodStart ? { currentPeriodStart: ownInvoice.periodStart } : {}),
        scheduledChangeAction: null, scheduledChangeAt: null,
      } as any);
      deps.tenantRepo.update(tenantId, {
        plan: restoredPlan, subscriptionStatus: 'active', subscriptionPeriodEnd: periodEnd,
      } as any);
      createContextLogger(logger).warn(
        { tenantId, type: parsed.type, paymentId: parsed.paymentId, plan: restoredPlan },
        'Whop dispute won — paid plan reactivated',
      );
      return;
    }

    if (!revoke || isFailed || isPending || disputeOpen || !isFull) return;
    if (sub.plan === 'free') return;
    // Only the bound membership's refund revokes (plan change leaves
    // two memberships briefly; refunding the old one must not kill
    // the new paid plan).
    const bound = sub.paddleSubscriptionId || '';
    if (bound && parsed.membershipId && bound !== parsed.membershipId) return;
    // Old-period payment refunded after renewal: keep the renewed plan.
    // (currentPeriodStart is stamped at delivery time, so also check
    // for a later paid invoice covering a newer period.)
    if (ownInvoice?.periodEnd && sub.currentPeriodStart
      && ownInvoice.periodEnd <= sub.currentPeriodStart) return;
    if (ownInvoice?.periodEnd) {
      const { invoices } = deps.invoiceRepo.findByTenant(tenantId, 1, 100);
      const renewed = invoices.some((inv: any) =>
        inv.paddleInvoiceId !== ownInvoice.paddleInvoiceId
        && ['paid', 'partially_refunded', 'disputed'].includes(inv.status)
        && inv.periodEnd && inv.periodEnd > ownInvoice.periodEnd);
      if (renewed) return;
    }
    deps.subRepo.update(tenantId, {
      status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString(),
      scheduledChangeAction: null, scheduledChangeAt: null,
    } as any);
    deps.tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
    createContextLogger(logger).warn(
      { tenantId, type: parsed.type, paymentId: parsed.paymentId },
      'Whop full refund / lost dispute — paid plan revoked',
    );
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
      // Idempotency: only an event that was actually applied (or manually
      // resolved by the owner) blocks redelivery. Dead-lettered, ignored
      // and stale records are reprocessed — attribution/config may have
      // been fixed since, and Whop retries carry the same webhook-id.
      const existing = deps.eventRepo.findByPaddleEventId(eventId);
      if (existing && (existing.status === 'processed' || existing.status === 'resolved:manual')) {
        return res.json({ received: true, duplicate: true });
      }

      const action = whopEventAction(parsed);
      if (action === 'ignore') {
        recordEvent(eventId, type, 'ignored', null, event);
        return res.json({ received: true, ignored: 'unhandled-event' });
      }

      const resolution = resolveTenantId(parsed);
      if (resolution.tenantId === null) {
        deadLetter(eventId, type, resolution.reason, null, event);
        return res.json({ received: true, ignored: resolution.reason, deadLetter: true });
      }
      const tenantId = resolution.tenantId;

      // Payment/tenant mismatch: attribution (metadata/membership/email)
      // resolved one workspace, but the payment this event is about was
      // recorded for another. Trust neither — dead-letter rather than
      // refund/revoke/dispute-reactivate the wrong workspace.
      if (parsed.paymentId && action !== 'activate') {
        const paymentInvoice = deps.invoiceRepo.findByPaddleInvoiceId(parsed.paymentId);
        if (paymentInvoice && paymentInvoice.tenantId !== tenantId) {
          deadLetter(eventId, type, 'payment-tenant-mismatch', tenantId, event);
          return res.json({ received: true, ignored: 'payment-tenant-mismatch', deadLetter: true });
        }
      }

      if (action === 'unknown') {
        deadLetter(eventId, type, 'membership-status-unknown', tenantId, event);
        return res.json({ received: true, ignored: 'membership-status-unknown', deadLetter: true });
      }

      // Out-of-order guard: a late-delivered older event must not
      // resurrect a cancelled plan or kill a reactivated one. The
      // payment itself still happened, so its invoice is recorded.
      if (parsed.eventTimeMs !== null) {
        const latest = latestAppliedEventTimeMs(tenantId);
        if (latest !== null && parsed.eventTimeMs < latest) {
          recordInvoice(tenantId, parsed, data);
          // A stale refund still tells the truth about its invoice;
          // it just must not revoke a plan a newer event reactivated.
          if (action === 'refund' || action === 'dispute') applyRefundOrDispute(tenantId, parsed, data, false);
          recordEvent(eventId, type, 'ignored:stale-out-of-order', tenantId, event);
          return res.json({ received: true, ignored: 'stale-out-of-order' });
        }
      }

      const planId = findPlanByWhopPlanId(parsed.variantId);

      if (action === 'activate') {
        const subBefore = deps.subRepo.findByTenant(tenantId);
        // A membership.updated no-op (metadata edit, cancel toggle) on the
        // already-bound membership may carry no variant we can map; the
        // workspace is already on the right plan, so keep it instead of
        // dead-lettering a non-event. A variant that IS present but
        // unmapped still dead-letters below (config drift).
        const boundNoop = !parsed.variantId && !!parsed.membershipId
          && subBefore?.paddleSubscriptionId === parsed.membershipId
          && subBefore.plan !== 'free';
        if (!planId && !boundNoop) {
          // Never activate (or keep) a paid tier we cannot map to a known
          // variant: an unmapped variant means env/config drift, and
          // guessing a tier either gives away the top plan or
          // under-delivers a paying customer. Dead-letter for recovery.
          deadLetter(eventId, type, parsed.variantId ? 'unknown-variant' : 'missing-variant', tenantId, event);
          return res.json({ received: true, ignored: 'unknown-variant', deadLetter: true });
        }
        if (!subBefore) deps.subRepo.init(tenantId, 'free');
        const effectivePlan = (planId || subBefore!.plan) as SubscriptionPlan;
        // Payload period end wins; fall back to a computed end (yearly
        // variant = a year) so entitlement never reads a paying tenant
        // as expired, and never shorten a period already running further.
        const periodEnd = parsed.currentPeriodEnd
          || (() => {
            const yearly = parsed.variantId !== '' && parsed.variantId === getTierWhopPlanId(effectivePlan, 'year');
            const freshEnd = new Date(Date.now() + (yearly ? 365 : 30) * 86400000).toISOString();
            const existingEnd = subBefore?.currentPeriodEnd;
            return existingEnd && existingEnd > freshEnd ? existingEnd : freshEnd;
          })();
        // Stamp the period start on a real activation / plan change /
        // recovery (batch E), but not on a membership.updated no-op for
        // the already-active same plan, which would move the start.
        const sameActivePlan = subBefore?.status === 'active' && subBefore.plan === effectivePlan;
        deps.subRepo.update(tenantId, {
          plan: effectivePlan,
          status: 'active',
          paddleSubscriptionId: parsed.membershipId || undefined,
          paddleCustomerId: parsed.customerId || undefined,
          paddlePriceId: parsed.variantId || undefined,
          ...(sameActivePlan && subBefore?.currentPeriodStart
            ? {}
            : { currentPeriodStart: new Date().toISOString() }),
          currentPeriodEnd: periodEnd,
          trialEnd: null,
          // null (not undefined) clears a stale cancellation timestamp.
          cancelledAt: null,
          // cancel_at_period_end keeps access; record the scheduled end
          // so billing UI can show it, clear it when toggled back off.
          ...(parsed.cancelAtPeriodEnd === true
            ? { scheduledChangeAction: 'cancel', scheduledChangeAt: parsed.currentPeriodEnd || null }
            : parsed.cancelAtPeriodEnd === false
              || subBefore?.scheduledChangeAction === PAST_DUE_GRACE_ACTION
              ? { scheduledChangeAction: null, scheduledChangeAt: null }
              : {}),
        } as any);
        deps.tenantRepo.update(tenantId, {
          plan: effectivePlan,
          subscriptionStatus: 'active',
          subscriptionPeriodEnd: periodEnd,
          paddleCustomerId: parsed.customerId || undefined,
        } as any);
        recordInvoice(tenantId, parsed, data);
      } else if (action === 'refund' || action === 'dispute') {
        applyRefundOrDispute(tenantId, parsed, data, true);
      } else if (action === 'past_due' || action === 'deactivate') {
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
        if (action === 'past_due') {
          // Renewal charge failed, Whop is retrying: keep the plan, mark
          // past_due — but grace is BOUNDED (Phase 1C). Stamp the
          // deadline (period end / event time + PAST_DUE_GRACE_DAYS)
          // into scheduled_change_*; entitlement and widget serving
          // stop there even if the terminal membership.updated never
          // arrives. Repeat past_due events (each retry) must NOT
          // extend the deadline, or grace is unlimited again — keep
          // the earliest stamped deadline.
          if (sub && sub.plan !== 'free') {
            const alreadyStamped = sub.status === 'past_due'
              && sub.scheduledChangeAction === PAST_DUE_GRACE_ACTION
              && !!sub.scheduledChangeAt;
            // Anchor on the failed period end (event time only when
            // no period is recorded), not delivery time: a
            // late-delivered webhook must not extend grace, and the
            // deadline must match the auth bound (tenant period end
            // + grace) so widget serving and quota stop together.
            const anchorMs = timeMs(sub.currentPeriodEnd) ?? parsed.eventTimeMs ?? Date.now();
            deps.subRepo.update(tenantId, {
              status: 'past_due',
              ...(alreadyStamped ? {} : {
                scheduledChangeAction: PAST_DUE_GRACE_ACTION,
                scheduledChangeAt: new Date(anchorMs + PAST_DUE_GRACE_DAYS * 86400000).toISOString(),
              }),
            } as any);
            deps.tenantRepo.update(tenantId, { subscriptionStatus: 'past_due' } as any);
          }
        } else {
          deps.subRepo.update(tenantId, {
            status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString(),
            scheduledChangeAction: null, scheduledChangeAt: null,
          } as any);
          deps.tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
        }
      }
      if (parsed.customerId && parsed.customerEmail) {
        deps.customerRepo.upsert({ customerId: parsed.customerId, tenantId, email: parsed.customerEmail, name: data.user?.name || data.member?.name || undefined });
      }
      recordEvent(eventId, type, 'processed', tenantId, event);
      return res.json({ received: true });
    } catch (err: any) {
      // Do not mark the event processed and do not return 200: Whop
      // retries failed deliveries with the same webhook-id, and the
      // idempotency check above lets that retry actually reprocess.
      createContextLogger(logger).error({ err, eventId, type }, 'Whop webhook processing failed — asking Whop to retry');
      return res.status(500).json({ error: 'Webhook processing failed' });
    }
  });
  return router;
}
