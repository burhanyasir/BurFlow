import { getPlanConfig, normalizePlanId } from '../stripe';

export interface PlanLimits {
  conversations: number;
  documents: number;
  knowledgeBases: number;
  teamMembers: number;
  apiCalls: number;
  storageMb: number;
  widgets: number;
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
 * status past_due without downgrading the stored plan, and only the
 * terminal membership.updated (retries exhausted) downgrades to free,
 * while a recovery payment.succeeded reactivates. Entitlement must
 * match that, or quota/billing would downgrade immediately despite the
 * kept plan. The period-end check does not apply to past_due either:
 * the renewal fails at period end, so currentPeriodEnd is already in
 * the past when grace starts and requiring it would make grace empty.
 * Auth likewise keeps past_due servable (SERVABLE_SUBSCRIPTION_STATUSES).
 *
 * Free stays free regardless of status/period. A missing/unparseable
 * period end does not revoke an otherwise active subscription —
 * activation paths stamp a real period end, and revoking on a data gap
 * would cut off paying tenants.
 */
export function effectivePlanId(sub: EntitlementSubscription | null | undefined, now: Date = new Date()): string {
  const plan = normalizePlanId(sub?.plan);
  if (plan === 'free' || !sub) return 'free';
  if (sub.status === 'past_due') return plan;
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
