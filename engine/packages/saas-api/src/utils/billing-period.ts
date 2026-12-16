/**
 * Canonical billing period is 'month' | 'year' everywhere (API bodies,
 * stored subscription_requests / payment_confirmations rows, UI state).
 * Older clients and rows used 'monthly' / 'yearly' / 'annual', which
 * silently mismatched: a yearly request compared unequal to the UI's
 * 'year' toggle, checkout treated 'yearly' as monthly, and approval
 * granted 30 days for a year paid. Normalize at every boundary.
 */
export type BillingPeriod = 'month' | 'year';

const PERIOD_ALIASES: Record<string, BillingPeriod> = {
  month: 'month',
  monthly: 'month',
  mo: 'month',
  year: 'year',
  yearly: 'year',
  annual: 'year',
  annually: 'year',
  yr: 'year',
};

/** Returns the canonical period, or null for anything unrecognized. */
export function normalizeBillingPeriod(value: unknown): BillingPeriod | null {
  if (typeof value !== 'string') return null;
  return PERIOD_ALIASES[value.trim().toLowerCase()] ?? null;
}

/**
 * Period from a request body (`interval`, `billingPeriod` or
 * `billing_period`). Absent means the historical default, monthly;
 * present-but-unrecognized returns null so callers can 400 instead of
 * silently billing the wrong interval.
 */
export function billingPeriodFromBody(body: any): BillingPeriod | null {
  const raw = body?.interval ?? body?.billingPeriod ?? body?.billing_period;
  if (raw === undefined || raw === null || raw === '') return 'month';
  return normalizeBillingPeriod(raw);
}

/** Days an approved manual payment / plan request stays active. */
export function billingPeriodDays(period: BillingPeriod): number {
  return period === 'year' ? 365 : 30;
}

/** ISO period end for an approval starting now (legacy stored values normalized). */
export function approvalPeriodEnd(storedPeriod: unknown, from: Date = new Date()): string {
  const period = normalizeBillingPeriod(storedPeriod) ?? 'month';
  return new Date(from.getTime() + billingPeriodDays(period) * 24 * 60 * 60 * 1000).toISOString();
}
