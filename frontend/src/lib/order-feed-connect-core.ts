import { shouldShowBoughtRow, type BusinessKind } from './business-kind-core.ts';

/**
 * Owner connect instructions for the store order feed ("Bought").
 *
 * Mirrors the real backend contract — nothing here is aspirational:
 * POST /api/analytics/order-events behind serverToServerAuth
 * (x-api-key with write permission, or a staff dashboard JWT; never
 * the public widget token), tenant taken from the credential.
 * There is NO native Shopify/Whop tenant-order webhook receiver
 * (no per-tenant webhook secret/shop mapping; Shopify webhooks
 * cannot send the x-api-key header). The store's own
 * server/automation POSTs each order with the write key — either
 * mapped to the shape below, or, for Shopify, the raw order JSON
 * forwarded unchanged to `<endpoint>/shopify` and mapped
 * server-side. The Whop webhook in the codebase is BurFlow's own
 * subscription billing, not a tenant's store orders.
 */

/** Connect help follows the Bought row exactly: store always,
 *  unknown only with a recorded sale, booking/SaaS never. */
export function shouldShowOrderFeedConnect(
  kind: BusinessKind,
  recordedPurchases: number,
): boolean {
  return shouldShowBoughtRow(kind, recordedPurchases);
}

/**
 * How the connect panel may present itself to this viewer.
 * Creating the Write API key is admin-only end to end (the
 * Settings route is AdminRoute and key creation is adminOnly on
 * the API), so a non-admin store member must never be sent to
 * the Settings → API Keys button — it dead-ends on an
 * "Admin privileges required" page. They get an honest
 * ask-your-admin note instead; the Bought row itself is
 * unchanged for every role.
 */
export type OrderFeedConnectMode = 'hidden' | 'connect' | 'ask-admin';

export function orderFeedConnectMode(
  kind: BusinessKind,
  recordedPurchases: number,
  canManageApiKeys: boolean,
): OrderFeedConnectMode {
  if (!shouldShowOrderFeedConnect(kind, recordedPurchases)) return 'hidden';
  return canManageApiKeys ? 'connect' : 'ask-admin';
}

/** Absolute ingest URL for server-to-server callers. apiBase is
 *  API_BASE (may be same-origin '/api' or an absolute .../api). */
export function orderFeedEndpoint(apiBase: string, origin: string): string {
  const base = apiBase.replace(/\/+$/, '');
  const path = `${base}/analytics/order-events`;
  return /^https?:\/\//i.test(base) ? path : `${origin.replace(/\/+$/, '')}${path}`;
}

/** Exact example body validateOrderEvent accepts for a paid order. */
export const ORDER_FEED_EXAMPLE = {
  orderId: 'your-store-order-1234',
  status: 'paid',
  amount: 59.95,
  currency: 'AUD',
  itemCount: 1,
  source: 'shopify',
  occurredAt: '2026-12-21T10:00:00Z',
} as const;

export function orderFeedCurlExample(endpoint: string): string {
  return [
    `curl -X POST "${endpoint}" \\`,
    '  -H "x-api-key: YOUR_WRITE_API_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '${JSON.stringify(ORDER_FEED_EXAMPLE)}'`,
  ].join('\n');
}
