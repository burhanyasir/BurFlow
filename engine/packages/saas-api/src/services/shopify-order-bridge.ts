/**
 * Shopify order-feed bridge — maps a raw Shopify order payload to
 * the order-feed shape validateOrderEvent accepts, so a store owner
 * no longer has to hand-map fields in their automation.
 *
 * Scope honesty: this is NOT a native Shopify webhook receiver and
 * NOT a checkout/payment integration. Shopify's own webhooks cannot
 * send BurFlow's x-api-key header and there is no per-tenant webhook
 * secret / shop-domain mapping in the schema, so the payload still
 * arrives through the owner's server/automation (e.g. Shopify Flow
 * "Send HTTP request", Make/Zapier, or their backend) behind the
 * existing write-permission API key. What this removes is the field
 * mapping: forward Shopify's order JSON as-is to
 * POST /api/analytics/order-events/shopify.
 *
 * Privacy: only id/total/currency/line-item quantities/timestamps
 * are read. Customer name/email/phone/address in the payload are
 * never copied into the mapped event (validateOrderEvent drops
 * unknown fields again, and the raw order id is hashed there).
 */

export type ShopifyBridgeResult =
  | { ok: true; ignored: false; body: Record<string, unknown> }
  | { ok: true; ignored: true; reason: string }
  | { ok: false; error: string; field?: string };

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Optional visitor-session link from cart note attributes
 * (`burflow_session`, set by the store theme from the widget
 * session key). Only the opaque key shape passes; anything else is
 * dropped, never a 400 on a real order over an optional link —
 * validateOrderEvent hashes it tenant-scoped like the visitor
 * session, raw key never stored.
 */
function sessionKeyFromNoteAttributes(attrs: unknown): string | undefined {
  if (!Array.isArray(attrs)) return undefined;
  for (const attr of attrs) {
    const name = typeof (attr as any)?.name === 'string' ? (attr as any).name.toLowerCase().trim() : '';
    const value = (attr as any)?.value;
    if ((name === 'burflow_session' || name === 'burflow_session_key')
      && typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value)) {
      return value;
    }
  }
  return undefined;
}

function itemCount(lineItems: unknown): number | undefined {
  if (!Array.isArray(lineItems)) return undefined;
  let total = 0;
  for (const item of lineItems) {
    const q = num((item as any)?.quantity);
    if (q !== undefined && q > 0) total += Math.floor(q);
  }
  return total > 0 ? total : undefined;
}

/**
 * Map one Shopify payload. `topic` is the x-shopify-topic header
 * when the forwarder passes it through ('orders/paid',
 * 'orders/cancelled', 'refunds/create', …); without it the order's
 * own financial_status / cancelled_at decide.
 *
 * Only states that change the bought count produce an event:
 * paid → paid, partially refunded → partially_refunded at the NET
 * remaining amount (Shopify current_total_price; total_price is the
 * pre-refund total and would overstate revenue), fully refunded /
 * voided → refunded, cancelled → cancelled. Pending/authorized/
 * partially-paid orders are acknowledged as ignored (200, no count
 * change) rather than guessed into a sale or a lost sale.
 */
export function mapShopifyOrderPayload(body: unknown, topic?: string | null): ShopifyBridgeResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a Shopify order JSON object' };
  }
  const p = body as Record<string, any>;
  const t = typeof topic === 'string' ? topic.toLowerCase().trim() : '';

  // refunds/create fires for PARTIAL refunds too and carries no
  // order total, so it cannot prove the sale is fully gone —
  // guessing would erase real bought orders. Acknowledge and wait
  // for the order payload with financial_status "refunded".
  if (t === 'refunds/create' || (p.order_id !== undefined && p.financial_status === undefined && p.total_price === undefined)) {
    return {
      ok: true, ignored: true,
      reason: 'Shopify refund notice alone does not prove a full refund; forward the order once its financial_status is "refunded" and it will stop counting.',
    };
  }

  const id = p.id;
  if (typeof id !== 'string' && typeof id !== 'number') {
    return { ok: false, error: 'Shopify order payload is missing id', field: 'id' };
  }
  // Shopify test orders (Bogus gateway / test mode) carry
  // financial_status "paid" with test:true — the owner checking
  // their own checkout must not inflate Bought/revenue with a sale
  // that never happened. A test order therefore never produces a
  // COUNTED event (paid / partially_refunded below). Its refund /
  // cancel still passes: those only remove a count, so a test order
  // recorded before this guard (or via the plain feed) can still be
  // superseded away instead of counting forever. Some forwarders
  // stringify booleans, so "true" counts as a test order too.
  const isTestOrder = p.test === true
    || (typeof p.test === 'string' && p.test.toLowerCase().trim() === 'true');
  const orderId = `shopify:${id}`;
  const occurredAt = p.processed_at ?? p.created_at ?? undefined;
  const sessionKey = sessionKeyFromNoteAttributes(p.note_attributes);
  const sessionLink = sessionKey ? { sessionKey } : {};

  // Superseding statuses must carry the time the order BECAME
  // cancelled/refunded, not the original payment time: with
  // processed_at the refund ties the paid event's timestamp and
  // "latest status wins" in the order feed has no order to win by,
  // so a refunded order could keep counting as bought.
  if (t === 'orders/cancelled' || p.cancelled_at) {
    return {
      ok: true, ignored: false,
      body: { orderId, status: 'cancelled', source: 'shopify', occurredAt: p.cancelled_at ?? p.updated_at ?? occurredAt, ...sessionLink },
    };
  }

  const financial = typeof p.financial_status === 'string' ? p.financial_status.toLowerCase() : '';
  if (financial === 'refunded' || financial === 'voided') {
    return {
      ok: true, ignored: false,
      body: { orderId, status: 'refunded', source: 'shopify', occurredAt: p.updated_at ?? occurredAt, ...sessionLink },
    };
  }
  if (financial === 'partially_refunded') {
    // Net remaining amount only: current_total_price is Shopify's
    // post-refund/post-edit total. Without it the remaining amount
    // cannot be proved (total_price is pre-refund), so acknowledge
    // and wait rather than overstate revenue.
    const net = num(p.current_total_price);
    if (net === undefined) {
      return {
        ok: true, ignored: true,
        reason: 'Shopify partially-refunded order without current_total_price does not prove the remaining amount; nothing recorded.',
      };
    }
    if (net <= 0) {
      return {
        ok: true, ignored: false,
        body: { orderId, status: 'refunded', source: 'shopify', occurredAt: p.updated_at ?? occurredAt, ...sessionLink },
      };
    }
    if (isTestOrder) {
      return {
        ok: true, ignored: true,
        reason: 'Shopify test order; test orders never count as bought, nothing recorded.',
      };
    }
    const currency = typeof p.currency === 'string' ? p.currency : undefined;
    if (!currency) {
      return { ok: false, error: 'Shopify order payload is missing currency', field: 'currency' };
    }
    return {
      ok: true, ignored: false,
      body: {
        orderId, status: 'partially_refunded', amount: net, currency,
        source: 'shopify', occurredAt: p.updated_at ?? occurredAt, ...sessionLink,
      },
    };
  }
  if (t !== 'orders/paid' && financial !== 'paid') {
    return {
      ok: true, ignored: true,
      reason: `Shopify order financial_status "${financial || 'unknown'}" does not count as bought yet; nothing recorded.`,
    };
  }
  if (isTestOrder) {
    return {
      ok: true, ignored: true,
      reason: 'Shopify test order; test orders never count as bought, nothing recorded.',
    };
  }

  // Current total first: after an order edit current_total_price is
  // the amount actually standing; total_price is the original.
  const amount = num(p.current_total_price ?? p.total_price);
  if (amount === undefined) {
    return { ok: false, error: 'Shopify order payload is missing total_price', field: 'total_price' };
  }
  const currency = typeof p.currency === 'string' ? p.currency : undefined;
  if (!currency) {
    return { ok: false, error: 'Shopify order payload is missing currency', field: 'currency' };
  }
  return {
    ok: true, ignored: false,
    body: {
      orderId, status: 'paid', amount, currency,
      itemCount: itemCount(p.line_items), source: 'shopify', occurredAt, ...sessionLink,
    },
  };
}
