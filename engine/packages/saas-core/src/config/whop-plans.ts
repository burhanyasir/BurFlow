// Whop tier catalog. Checkout URLs and Whop variant ids come from env
// (WHOP_CHECKOUT_<TIER>_<INTERVAL> / WHOP_PLAN_<TIER>_<INTERVAL>, with
// WHOP_VARIANT_<TIER>_<INTERVAL> accepted as an alias — current Whop
// payloads call the price a variant, and its id keeps the plan_ prefix);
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
  envKey: string;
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
  yearlyPrice: number,
  features: string[],
  envKey: string,
): WhopTierConfig {
  return {
    id,
    envKey,
    name,
    features,
    monthly: {
      price: monthlyPrice,
      checkoutUrl: process.env[`WHOP_CHECKOUT_${envKey}_MONTHLY`] || '',
      whopPlanId: process.env[`WHOP_PLAN_${envKey}_MONTHLY`] || process.env[`WHOP_VARIANT_${envKey}_MONTHLY`] || '',
      trialDays: WHOP_TRIAL_DAYS,
    },
    yearly: {
      price: yearlyPrice,
      checkoutUrl: process.env[`WHOP_CHECKOUT_${envKey}_YEARLY`] || '',
      whopPlanId: process.env[`WHOP_PLAN_${envKey}_YEARLY`] || process.env[`WHOP_VARIANT_${envKey}_YEARLY`] || '',
      trialDays: WHOP_TRIAL_DAYS,
    },
  };
}

export const WHOP_TIERS: WhopTierConfig[] = [
  // Yearly prices are ~20% below 12 monthly payments and must match the
  // prices configured on the Whop yearly plans and the frontend catalog
  // (frontend/src/lib/plans.ts).
  tier('starter', 'Starter', 29, 278, ['3,000 conversations/month', '50 documents', '5 knowledge bases', '5 team members', 'Full analytics', 'Email support'], 'STARTER'),
  tier('pro', 'Pro', 49, 470, ['10,000 conversations/month', '200 documents', '20 knowledge bases', '20 team members', 'Advanced analytics', 'Custom branding', 'Priority support'], 'PRO'),
  tier('advanced', 'Advanced', 99, 950, ['25,000 conversations/month', '1,000 documents', '50 knowledge bases', '50 team members', 'Advanced analytics', 'White-label branding', 'Dedicated support', 'Advanced controls'], 'ADVANCED'),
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
    // Read env at call time as well as the import-time snapshot, so a
    // variant id configured after process start still maps to its tier.
    const ids = [
      t.monthly.whopPlanId, t.yearly.whopPlanId,
      process.env[`WHOP_PLAN_${t.envKey}_MONTHLY`], process.env[`WHOP_PLAN_${t.envKey}_YEARLY`],
      process.env[`WHOP_VARIANT_${t.envKey}_MONTHLY`], process.env[`WHOP_VARIANT_${t.envKey}_YEARLY`],
    ];
    if (ids.includes(whopPlanId)) return t.id;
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
