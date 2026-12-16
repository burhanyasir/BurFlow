/**
 * Whop checkout links. Each paid tier/interval has a Whop purchase URL
 * (https://whop.com/checkout/plan_...) configured via VITE_WHOP_CHECKOUT_*.
 * When unset, checkout is honestly reported as not configured and the UI
 * falls back to the owner-reviewed plan request flow.
 */
const URLS: Record<string, string> = {
  'starter:month': import.meta.env.VITE_WHOP_CHECKOUT_STARTER_MONTHLY || '',
  'starter:year': import.meta.env.VITE_WHOP_CHECKOUT_STARTER_YEARLY || '',
  'pro:month': import.meta.env.VITE_WHOP_CHECKOUT_PRO_MONTHLY || '',
  'pro:year': import.meta.env.VITE_WHOP_CHECKOUT_PRO_YEARLY || '',
  'advanced:month': import.meta.env.VITE_WHOP_CHECKOUT_ADVANCED_MONTHLY || '',
  'advanced:year': import.meta.env.VITE_WHOP_CHECKOUT_ADVANCED_YEARLY || '',
};

export function isWhopCheckoutUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/(sandbox\.)?whop\.com\//.test(url);
}

export function getWhopCheckoutUrl(planId: string, interval: 'month' | 'year'): string {
  const url = (URLS[`${planId}:${interval}`] || '').trim();
  return isWhopCheckoutUrl(url) ? url : '';
}
export function isWhopConfigured(): boolean {
  return Object.keys(URLS).some(k => getWhopCheckoutUrl(k.split(':')[0], k.split(':')[1] as 'month' | 'year'));
}
/** Redirect to Whop-hosted checkout. Returns false when not configured. */
export function openWhopCheckout(
  planId: string,
  interval: 'month' | 'year',
  serverUrl?: string,
  opts?: { allowEnvFallback?: boolean },
): boolean {
  // A server-supplied URL is authoritative: when the caller disallows
  // the env fallback, an invalid/missing server URL must not silently
  // become a static purchase link. Callers allow the fallback only
  // after the server reports checkout is not configured.
  const allowEnvFallback = opts?.allowEnvFallback ?? true;
  const url = isWhopCheckoutUrl(serverUrl)
    ? serverUrl
    : allowEnvFallback
      ? getWhopCheckoutUrl(planId, interval)
      : '';
  if (!url) return false;
  window.location.href = url;
  return true;
}
export const WHOP_PORTAL_URL = (import.meta.env.VITE_WHOP_PORTAL_URL as string | undefined) || 'https://whop.com/hub';
