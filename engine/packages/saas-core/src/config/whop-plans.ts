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

// No trial is offered: new accounts start on the Free plan and paid
// plans activate only after Whop payment. Kept as an explicit 0 so
// API consumers render no trial promise. (Whop 'trialing' membership
// status handling elsewhere stays for provider-side states.)
export const WHOP_TRIAL_DAYS = 0;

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

/**
 * Tenant-bound checkout configuration. A checkout is only safe to sell
 * when the server can create a Whop checkout configuration carrying
 * the tenant id in metadata: that needs WHOP_API_KEY + WHOP_ACCOUNT_ID
 * + the tier/interval variant id. Static WHOP_CHECKOUT_* purchase
 * links are unbound (the purchase can credit no workspace) and never
 * count as configured checkout.
 *
 *  - 'bound':   all pieces present for this tier/interval.
 *  - 'partial': some Whop config exists but a piece is missing —
 *               callers must error, never fall back to a static link.
 *  - 'none':    no Whop config at all — checkout honestly unavailable
 *               (owner-reviewed plan request is the fallback).
 */
export type WhopCheckoutConfigState = 'bound' | 'partial' | 'none';

function envValue(name: string): string {
  return (process.env[name] || '').trim();
}

export function whopVariantId(id: string, interval: 'month' | 'year'): string {
  const tier = getTierById(id);
  if (!tier) return '';
  const suffix = interval === 'year' ? 'YEARLY' : 'MONTHLY';
  return (
    envValue(`WHOP_PLAN_${tier.envKey}_${suffix}`) ||
    envValue(`WHOP_VARIANT_${tier.envKey}_${suffix}`) ||
    (interval === 'year' ? tier.yearly.whopPlanId : tier.monthly.whopPlanId) ||
    ''
  );
}

export function whopCheckoutConfigState(id: string, interval: 'month' | 'year'): WhopCheckoutConfigState {
  const tier = getTierById(id);
  if (!tier) return 'none';
  const apiKey = envValue('WHOP_API_KEY');
  const accountId = envValue('WHOP_ACCOUNT_ID');
  const variantId = whopVariantId(id, interval);
  if (apiKey && accountId && variantId) return 'bound';
  const suffix = interval === 'year' ? 'YEARLY' : 'MONTHLY';
  const anyConfig = Boolean(
    apiKey || accountId || variantId ||
    envValue(`WHOP_CHECKOUT_${tier.envKey}_${suffix}`) ||
    (interval === 'year' ? tier.yearly.checkoutUrl : tier.monthly.checkoutUrl),
  );
  return anyConfig ? 'partial' : 'none';
}

/** True only when at least one tier/interval can sell tenant-bound. */
export function isWhopConfigured(): boolean {
  return WHOP_TIERS.some(
    (t) => whopCheckoutConfigState(t.id, 'month') === 'bound' || whopCheckoutConfigState(t.id, 'year') === 'bound',
  );
}
