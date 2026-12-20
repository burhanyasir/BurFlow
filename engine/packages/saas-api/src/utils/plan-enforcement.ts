import { Response } from 'express';
import {
  SubscriptionRepository, effectivePlanId, getPlanConfig, isUnlimited,
} from '@conversation-engine/saas-core';

/**
 * Server-side plan-limit enforcement for the advertised per-plan caps
 * (team seats, knowledge bases, documents). Conversation quota has its
 * own guard (middleware/quota-guard); these creation routes previously
 * checked nothing, so a free workspace could invite unlimited team
 * members and create unlimited knowledge bases/documents — the limits
 * existed only as pricing-page copy.
 *
 * The plan is the ENTITLED plan (effectivePlanId): cancelled/expired
 * paid rows enforce as free, past_due keeps paid limits during Whop's
 * retry grace — the same rule quota-guard and /billing/current apply,
 * so the dashboard label and enforcement cannot disagree.
 *
 * subRepo is optional so existing unit mounts without billing wiring
 * keep working; production (index.ts) always passes it. When wired, a
 * missing subscription row is the free plan, never unlimited.
 */
export type PlanMetric = 'teamMembers' | 'knowledgeBases' | 'documents' | 'dataSources' | 'storageMb';

const METRIC_LIMIT: Record<PlanMetric, (plan: string) => number> = {
  teamMembers: (plan) => getPlanConfig(plan).teamMembersLimit,
  knowledgeBases: (plan) => getPlanConfig(plan).knowledgeBasesLimit,
  documents: (plan) => getPlanConfig(plan).documentsLimit,
  dataSources: (plan) => getPlanConfig(plan).dataSourcesLimit,
  storageMb: (plan) => getPlanConfig(plan).storageMbLimit,
};

const METRIC_LABEL: Record<PlanMetric, string> = {
  teamMembers: 'team members',
  knowledgeBases: 'knowledge bases',
  documents: 'documents',
  dataSources: 'connected databases',
  storageMb: 'MB of knowledge storage',
};

export interface PlanLimitCheck {
  allowed: boolean;
  plan: string;
  limit: number;
  current: number;
}

export function checkPlanLimit(
  subRepo: SubscriptionRepository | undefined,
  tenantId: string,
  metric: PlanMetric,
  current: number | (() => number),
): PlanLimitCheck {
  // Lazy count: unwired unit mounts may stub repos without the count
  // methods, and production should not pay the count query when
  // enforcement is not wired.
  if (!subRepo) return { allowed: true, plan: 'free', limit: Number.POSITIVE_INFINITY, current: typeof current === 'number' ? current : 0 };
  current = typeof current === 'function' ? current() : current;
  const plan = effectivePlanId(subRepo.findByTenant(tenantId));
  const limit = METRIC_LIMIT[metric](plan);
  return { allowed: isUnlimited(limit) || current < limit, plan, limit, current };
}

/** Writes the 402 and returns true when the creation must be refused. */
export function refuseIfOverPlanLimit(
  res: Response,
  subRepo: SubscriptionRepository | undefined,
  tenantId: string,
  metric: PlanMetric,
  current: number | (() => number),
): boolean {
  const check = checkPlanLimit(subRepo, tenantId, metric, current);
  if (check.allowed) return false;
  res.status(402).json({
    error: `Plan limit reached for ${metric}`,
    code: 'PLAN_LIMIT_EXCEEDED',
    metric,
    plan: check.plan,
    limit: check.limit,
    current: check.current,
    upgradeUrl: '/dashboard/billing',
    message: `Your ${check.plan} plan allows ${check.limit} ${METRIC_LABEL[metric]}. Upgrade your plan to add more.`,
  });
  return true;
}
