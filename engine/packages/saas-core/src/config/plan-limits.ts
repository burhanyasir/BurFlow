import { getPlanConfig, normalizePlanId } from '../stripe';

export interface PlanLimits {
  conversations: number;
  documents: number;
  knowledgeBases: number;
  teamMembers: number;
  apiCalls: number;
  storageMb: number;
  widgets: number;
  dataSources: number;
  analytics: boolean;
  customBranding: boolean;
  prioritySupport: boolean;
}

export interface WhopPlanConfig {
  id: string;
  name: string;
  limits: PlanLimits;
}

export function getPlanLimits(plan: string): PlanLimits {
  const c = getPlanConfig(plan);
  return {
    conversations: c.conversationLimit,
    documents: c.documentsLimit,
    knowledgeBases: c.knowledgeBasesLimit,
    teamMembers: c.teamMembersLimit,
    apiCalls: c.apiCallsLimit,
    storageMb: c.storageMbLimit,
    widgets: c.widgetsLimit,
    dataSources: c.dataSourcesLimit,
    analytics: c.analytics,
    customBranding: c.customBranding,
    prioritySupport: c.prioritySupport,
  };
}

export const WHOP_PLANS: Record<string, WhopPlanConfig> = Object.fromEntries(
  ['free', 'starter', 'pro', 'advanced', 'professional', 'enterprise'].map((id) => {
    const c = getPlanConfig(id);
    return [id, { id, name: c.name, limits: getPlanLimits(id) }];
  }),
);

export interface EntitlementSubscription {
  plan?: string | null;
  status?: string | null;
  currentPeriodEnd?: string | null;
  scheduledChangeAction?: string | null;
  scheduledChangeAt?: string | null;
  updatedAt?: string | null;
  /** Owner-set monthly chat cap replacing the plan limit; null = plan limit. */
  chatLimitOverride?: number | null;
}

/**
 * Bounded past_due grace (Phase 1C): a failed renewal keeps the paid
 * plan for at most this many days past the period end (or past the
 * recorded grace deadline, when the webhook stamped one in
 * scheduled_change_*). Grace used to be unlimited — if Whop's terminal
 * membership.updated never arrived, a non-paying workspace kept paid
 * limits forever. 7 days covers Whop's retry window without giving
 * away a second billing period.
 */
export const PAST_DUE_GRACE_DAYS = 7;
export const PAST_DUE_GRACE_ACTION = 'past_due_grace';

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * When past_due grace ends for this subscription, or null when no
 * bound can be derived. The webhook stamps an explicit deadline
 * (scheduledChangeAction='past_due_grace'); legacy rows without one
 * are bounded from the period end the failed renewal was for, then
 * from the last update. A row with none of those has no provable
 * grace and is treated as expired rather than entitled forever.
 */
export function pastDueGraceEndsAt(sub: EntitlementSubscription | null | undefined): string | null {
  if (!sub || sub.status !== 'past_due') return null;
  if (sub.scheduledChangeAction === PAST_DUE_GRACE_ACTION) {
    const stamped = parseMs(sub.scheduledChangeAt);
    if (stamped !== null) return new Date(stamped).toISOString();
  }
  const anchor = parseMs(sub.currentPeriodEnd) ?? parseMs(sub.updatedAt);
  if (anchor === null) return null;
  return new Date(anchor + PAST_DUE_GRACE_DAYS * 86400000).toISOString();
}

/**
 * The plan a workspace is actually entitled to right now. A stored paid
 * plan only counts while the subscription is active/trialing AND its
 * current period has not ended; cancelled/expired/paused rows and stale
 * period ends fall back to free. (Quota/billing previously read the
 * stored plan alone, so an owner-cancelled or long-expired paid
 * workspace kept paid limits forever.)
 *
 * past_due is the grace exception (batch B Whop lifecycle): a failed
 * renewal charge keeps the plan while Whop retries — the webhook marks
 * status past_due without downgrading the stored plan, and a recovery
 * payment.succeeded reactivates. Entitlement must match that, or
 * quota/billing would downgrade immediately despite the kept plan.
 * Grace is BOUNDED (Phase 1C, pastDueGraceEndsAt): past the deadline
 * the workspace meters as free even if Whop's terminal
 * membership.updated never arrives. The plain period-end check does
 * not apply to past_due: the renewal fails at period end, so
 * currentPeriodEnd is already in the past when grace starts and
 * requiring it would make grace empty. Auth keeps past_due servable
 * only inside the same bound (isServableTenant).
 *
 * Free stays free regardless of status/period. A missing/unparseable
 * period end does not revoke an otherwise active subscription —
 * activation paths stamp a real period end, and revoking on a data gap
 * would cut off paying tenants.
 */
export function effectivePlanId(sub: EntitlementSubscription | null | undefined, now: Date = new Date()): string {
  const plan = normalizePlanId(sub?.plan);
  if (plan === 'free' || !sub) return 'free';
  if (sub.status === 'past_due') {
    const graceEnd = pastDueGraceEndsAt(sub);
    return graceEnd !== null && now.getTime() < new Date(graceEnd).getTime() ? plan : 'free';
  }
  if (sub.status !== 'active' && sub.status !== 'trialing') return 'free';
  if (sub.currentPeriodEnd) {
    const end = new Date(sub.currentPeriodEnd).getTime();
    if (Number.isFinite(end) && end <= now.getTime()) return 'free';
  }
  return plan;
}

export function isSubscriptionEntitled(sub: EntitlementSubscription | null | undefined, now: Date = new Date()): boolean {
  return effectivePlanId(sub, now) !== 'free';
}
