/**
 * Paid-plan intent carried from pricing through signup.
 *
 * There is no trial: a new account starts on the Free plan. When a
 * visitor picks a paid plan before signing up, that choice must not be
 * silently discarded — signup shows it, and after account creation the
 * visitor lands on billing for the chosen plan instead of a generic
 * dashboard. Only known paid plans/intervals survive validation;
 * anything else is dropped rather than trusted.
 */
export const PAID_PLAN_IDS = ['starter', 'pro', 'advanced'] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];
export type BillingInterval = 'month' | 'year';

export interface PlanIntent {
  plan: PaidPlanId;
  interval: BillingInterval;
}

export function parsePlanIntent(
  plan: string | null | undefined,
  interval: string | null | undefined,
): PlanIntent | null {
  const normalizedPlan = (plan || '').trim().toLowerCase();
  if (!(PAID_PLAN_IDS as readonly string[]).includes(normalizedPlan)) return null;
  const normalizedInterval = (interval || '').trim().toLowerCase();
  return {
    plan: normalizedPlan as PaidPlanId,
    interval: normalizedInterval === 'year' || normalizedInterval === 'annual' ? 'year' : 'month',
  };
}

export function planIntentFromSearchParams(params: URLSearchParams): PlanIntent | null {
  return parsePlanIntent(params.get('plan'), params.get('interval') || params.get('billingPeriod'));
}

/** Signup URL that preserves the chosen paid plan. */
export function signupPathForPlan(intent: PlanIntent): string {
  return `/signup?plan=${intent.plan}&interval=${intent.interval}`;
}

/** Where a freshly signed-up user with paid intent lands. */
export function postSignupPathForPlan(intent: PlanIntent): string {
  return `/dashboard/billing?plan=${intent.plan}&interval=${intent.interval}`;
}

export function planDisplayName(plan: PaidPlanId): string {
  return plan === 'pro' ? 'Pro' : plan === 'starter' ? 'Starter' : 'Advanced';
}
