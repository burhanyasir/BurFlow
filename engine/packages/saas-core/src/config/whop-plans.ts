// Whop tier catalog. Checkout URLs and Whop plan ids come from env
// (WHOP_CHECKOUT_<TIER>_<INTERVAL> / WHOP_PLAN_<TIER>_<INTERVAL>);
// unset values mean checkout is not configured for that tier yet.
export interface WhopPriceConfig {
  price: number;
  checkoutUrl: string;
  whopPlanId: string;
  trialDays: number;
}

export interface WhopCountryPriceOverride {
  country: string;
  price: number;
}

export interface WhopTierConfig {
  id: string;
  name: string;
  features: string[];
  monthly: WhopPriceConfig;
  yearly: WhopPriceConfig;
  countryOverrides?: WhopCountryPriceOverride[];
}

export const WHOP_TRIAL_DAYS = 14;

function tier(
  id: string,
  name: string,
  monthlyPrice: number,
  features: string[],
  envKey: string,
): WhopTierConfig {
  return {
    id,
    name,
    features,
    monthly: {
      price: monthlyPrice,
      checkoutUrl: process.env[`WHOP_CHECKOUT_${envKey}_MONTHLY`] || '',
      whopPlanId: process.env[`WHOP_PLAN_${envKey}_MONTHLY`] || '',
      trialDays: WHOP_TRIAL_DAYS,
    },
    yearly: {
      price: monthlyPrice * 10,
      checkoutUrl: process.env[`WHOP_CHECKOUT_${envKey}_YEARLY`] || '',
      whopPlanId: process.env[`WHOP_PLAN_${envKey}_YEARLY`] || '',
      trialDays: WHOP_TRIAL_DAYS,
    },
  };
}

export const WHOP_TIERS: WhopTierConfig[] = [
  tier('starter', 'Starter', 29, ['1,000 conversations/month', '50 documents', '5 knowledge bases', '5 team members', 'Full analytics', 'Email support'], 'STARTER'),
  tier('pro', 'Pro', 49, ['10,000 conversations/month', '200 documents', '20 knowledge bases', '20 team members', 'Advanced analytics', 'Custom branding', 'Priority support'], 'PRO'),
  tier('advanced', 'Advanced', 99, ['25,000 conversations/month', '1,000 documents', '50 knowledge bases', '50 team members', 'Enterprise analytics', 'White-label branding', 'Dedicated support', 'SSO', 'SLA'], 'ADVANCED'),
];

export const WHOP_TIERS_BY_ID: Record<string, WhopTierConfig> = Object.fromEntries(
  WHOP_TIERS.map((t) => [t.id, t]),
);

export function getTierById(id: string): WhopTierConfig | undefined {
  return WHOP_TIERS_BY_ID[id];
}

export function getTierWhopPlanId(id: string, interval: 'month' | 'year'): string {
  const t = getTierById(id);
  if (!t) return '';
  return interval === 'year' ? t.yearly.whopPlanId : t.monthly.whopPlanId;
}

export function findPlanByWhopPlanId(whopPlanId: string): string | null {
  if (!whopPlanId) return null;
  for (const t of WHOP_TIERS) {
    if (t.monthly.whopPlanId === whopPlanId || t.yearly.whopPlanId === whopPlanId) return t.id;
  }
  return null;
}

export function getTierCheckoutUrl(id: string, interval: 'month' | 'year'): string {
  const t = getTierById(id);
  if (!t) return '';
  return interval === 'year' ? t.yearly.checkoutUrl : t.monthly.checkoutUrl;
}

export function isWhopConfigured(): boolean {
  return WHOP_TIERS.some((t) => t.monthly.checkoutUrl || t.yearly.checkoutUrl);
}
