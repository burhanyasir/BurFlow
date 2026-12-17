/**
 * Whop checkout. The ONLY checkout URL the browser may open is the
 * tenant-bound one returned by the server (POST /billing/checkout),
 * which carries the workspace id in Whop metadata so the webhook can
 * credit the right tenant. Static VITE_WHOP_CHECKOUT_* purchase links
 * are unbound — a purchase through one can credit no workspace — so
 * they are never used as a fallback, even when server checkout is
 * unconfigured or partially configured. Unconfigured checkout falls
 * back to the owner-reviewed plan request flow instead.
 */
export function isWhopCheckoutUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/(sandbox\.)?whop\.com\//.test(url);
}

/**
 * The frontend bundle cannot know whether tenant-bound checkout is
 * configured; the server reports that via /public/billing-config and
 * /billing/plans. Kept for call-site compatibility — always false so
 * no UI claims checkout from baked-in static links.
 */
export function isWhopConfigured(): boolean {
  return false;
}

/**
 * Redirect to the server-issued tenant-bound Whop checkout URL.
 * Returns false when the server did not supply a valid Whop URL;
 * there is deliberately no static-link fallback.
 */
export function openWhopCheckout(
  _planId: string,
  _interval: 'month' | 'year',
  serverUrl?: string,
  _opts?: { allowEnvFallback?: boolean },
): boolean {
  if (!isWhopCheckoutUrl(serverUrl)) return false;
  window.location.href = serverUrl;
  return true;
}

export const WHOP_PORTAL_URL = (import.meta.env.VITE_WHOP_PORTAL_URL as string | undefined) || 'https://whop.com/hub';
