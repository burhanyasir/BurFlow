/**
 * Store order feed — the real "bought" signal.
 *
 * A store (any platform: Shopify, WooCommerce, a custom checkout, a
 * POS) reports each order server-to-server to
 * POST /api/analytics/order-events with its BurFlow API key (write
 * permission) or a staff dashboard token. This is deliberately NOT a
 * checkout/payment integration: BurFlow never takes the payment, it
 * only records that the tenant's own store completed an order, so the
 * visitor funnel's "Bought" row counts real orders instead of only
 * revenue a team member typed onto a lead.
 *
 * Privacy / safety:
 * - The raw order id is never stored. It is hashed tenant-scoped
 *   (same scheme as visitor session hashes) purely so reposts of the
 *   same order dedupe and a later refund/cancel supersedes the paid
 *   event. No customer name/email/phone/address field is accepted
 *   into storage — unknown fields are dropped, never persisted.
 * - Storage reuses the tenant-scoped `analytics_events` table
 *   (event = `order_purchase`), so no migration is needed on either
 *   dialect, matching visitor-behavior storage.
 * - Per-type gating: a workspace whose saved business type is a
 *   booking business (clinic/salon/restaurant/services/…) or SaaS
 *   cannot ingest orders and never gets a purchase stage — "bought"
 *   is a store signal and must not leak across types. An unknown
 *   type may ingest (a real store that skipped onboarding must not
 *   lose its orders); its funnel then shows the row because real
 *   orders were recorded.
 */
import { createHash, randomUUID } from 'crypto';

export const ORDER_STATUSES = ['paid', 'completed', 'partially_refunded', 'refunded', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/**
 * Counted = the order is still a bought order. A partially refunded
 * order counts at its NET amount: `amount` on a partially_refunded
 * event is what remains of the sale after the refund, never the
 * refunded part — a partial refund must neither erase the bought
 * order (status refunded) nor leave revenue at the pre-refund total.
 */
const COUNTED_STATUSES = new Set<string>(['paid', 'completed', 'partially_refunded']);

/**
 * Equal-timestamp precedence, newest-state-first: a refund/cancel
 * notice can carry the original payment timestamp but never precedes
 * the payment, and a partial refund likewise happens after payment,
 * so at a tie refunded/cancelled beats partially_refunded beats
 * paid/completed regardless of insert/row order. A genuine reversal
 * (refund undone, order re-paid) carries its own later time, which
 * the default occurredAt=now already gives.
 */
function statusTieRank(status: string): number {
  if (status === 'refunded' || status === 'cancelled') return 2;
  if (status === 'partially_refunded') return 1;
  return 0;
}

export type BusinessKind = 'store' | 'booking' | 'saas' | 'unknown';

/**
 * Server mirror of frontend business-kind-core VERTICAL_KIND +
 * INDUSTRY_KIND for the values onboarding actually stores
 * (canonicalBusinessType output, or the raw industry label when
 * unmapped). Keep in lockstep with that module: 'beauty'/'pet'/
 * 'home'/'ecommerce' are stores, clinic/restaurant/services/etc.
 * book, 'saas' is SaaS, 'generic'/'other'/'technology' are honestly
 * unknown. Free-text fallback covers legacy labels only.
 */
const KIND_BY_TYPE: Record<string, BusinessKind> = {
  pet: 'store', beauty: 'store', home: 'store', ecommerce: 'store',
  'e-commerce': 'store', 'home & living': 'store',
  saas: 'saas',
  restaurant: 'booking', clinic: 'booking', healthcare: 'booking',
  'real-estate': 'booking', 'real estate': 'booking',
  education: 'booking', services: 'booking', finance: 'booking',
  travel: 'booking', hospitality: 'booking', legal: 'booking',
  generic: 'unknown', other: 'unknown', technology: 'unknown',
};

export function classifyBusinessKind(raw?: string | null): BusinessKind {
  if (!raw || typeof raw !== 'string') return 'unknown';
  const t = raw.toLowerCase().trim().replace(/[\s_]+/g, ' ');
  if (!t) return 'unknown';
  const mapped = KIND_BY_TYPE[t] ?? KIND_BY_TYPE[t.replace(/ /g, '-')];
  if (mapped) return mapped;
  // Legacy free text: appointment/SaaS phrases before store words so
  // "pet grooming" / "beauty salon" never classify as stores.
  if (/\bsaas\b|software|platform/.test(t)) return 'saas';
  if (/salon|spa\b|clinic|dent|hospital|medical|healthcare|health care|grooming|veterinar|\bvet\b|home services?|beauty (salon|spa|studio|services?)|law firm|legal|attorney|hotel|hospitality|finance|financial|insurance|mortgage|restaurant|cafe|consult|services?|education|school|real[ -]?estate|fitness|\bgym\b|\blaw\b|travel|repair|booking|appointment|\bagency\b|\b(pet|dog|cat) (services?|training|walking|sitting|boarding|day ?care)\b|\b(dog|pet) (trainer|walker|sitter)\b/.test(t)) {
    return 'booking';
  }
  if (/e-?commerce|retail|\bstore\b|\bshop\b|fashion|grocery|home (&|and) living|home goods|furniture|beauty products?|cosmetics|skincare products?|\bpet\b/.test(t)) {
    return 'store';
  }
  return 'unknown';
}

/** Whether this kind may ingest orders / show a bought row at all. */
export function kindMayRecordOrders(kind: BusinessKind): boolean {
  return kind === 'store' || kind === 'unknown';
}

interface OrderDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

/** Saved business kind for a tenant; unknown when unset/unreadable. */
export function resolveTenantBusinessKind(db: OrderDb, tenantId: string): BusinessKind {
  try {
    const row = db
      .prepare('SELECT business_type FROM onboarding_progress WHERE tenant_id = ?')
      .get(tenantId) as any;
    return classifyBusinessKind(row?.business_type ?? null);
  } catch {
    // Table absent in some test doubles: honestly unknown, never a
    // guessed store/booking gate.
    return 'unknown';
  }
}

export interface SanitizedOrderEvent {
  /** Tenant-scoped hash of the store's order id; raw id never stored. */
  orderHash: string;
  status: OrderStatus;
  amount?: number;
  currency?: string;
  itemCount?: number;
  /** Coarse source slug, e.g. 'shopify' | 'woocommerce' | 'custom'. */
  source: string;
  /** Optional BurFlow lead this order belongs to (dedupe vs manual revenue). */
  leadId?: string;
  occurredAt: string;
}

export type OrderValidationResult =
  | { ok: true; event: SanitizedOrderEvent }
  | { ok: false; error: string; field?: string };

const MAX_AMOUNT = 10_000_000;
const OCCURRED_MAX_AGE_MS = 366 * 86_400_000;
const OCCURRED_FUTURE_SKEW_MS = 5 * 60_000;

/**
 * Validate + sanitize one order-feed payload. Only the allowlisted
 * fields below survive; customer PII a store webhook may carry
 * (name/email/phone/address) is dropped, never stored.
 */
export function validateOrderEvent(
  body: unknown,
  tenantId: string,
  nowMs: number = Date.now(),
): OrderValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const input = body as Record<string, unknown>;

  const rawOrderId = input.orderId ?? input.order_id ?? input.id;
  if (typeof rawOrderId !== 'string' && typeof rawOrderId !== 'number') {
    return { ok: false, error: 'orderId is required (your store order id)', field: 'orderId' };
  }
  const orderId = String(rawOrderId).trim();
  if (!orderId || orderId.length > 128) {
    return { ok: false, error: 'orderId must be 1-128 characters', field: 'orderId' };
  }

  const rawStatus = typeof input.status === 'string' ? input.status.toLowerCase().trim() : 'paid';
  if (!(ORDER_STATUSES as readonly string[]).includes(rawStatus)) {
    return {
      ok: false,
      error: `status must be one of: ${ORDER_STATUSES.join(', ')}`,
      field: 'status',
    };
  }
  const status = rawStatus as OrderStatus;
  const counted = COUNTED_STATUSES.has(status);

  let amount: number | undefined;
  let currency: string | undefined;
  if (input.amount !== undefined && input.amount !== null) {
    const n = typeof input.amount === 'number' ? input.amount : Number(input.amount);
    if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) {
      return { ok: false, error: 'amount must be a number greater than 0', field: 'amount' };
    }
    amount = Math.round(n * 100) / 100;
  }
  if (input.currency !== undefined && input.currency !== null) {
    if (typeof input.currency !== 'string' || !/^[A-Za-z]{3}$/.test(input.currency.trim())) {
      return { ok: false, error: 'currency must be a 3-letter code, e.g. AUD', field: 'currency' };
    }
    currency = input.currency.trim().toUpperCase();
  }
  // A counted order without a value would inflate "bought" with no
  // sale behind it; refund/cancel notices may omit the amount.
  if (counted && (amount === undefined || currency === undefined)) {
    return {
      ok: false,
      error: 'amount and currency are required for a paid/completed/partially_refunded order (for partially_refunded, amount is the net amount remaining after the refund)',
      field: amount === undefined ? 'amount' : 'currency',
    };
  }

  let itemCount: number | undefined;
  if (input.itemCount !== undefined && input.itemCount !== null) {
    const n = Number(input.itemCount);
    if (!Number.isInteger(n) || n < 1 || n > 10_000) {
      return { ok: false, error: 'itemCount must be a whole number between 1 and 10000', field: 'itemCount' };
    }
    itemCount = n;
  }

  let occurredAt = new Date(nowMs).toISOString();
  const rawOccurred = input.occurredAt ?? input.createdAt ?? input.orderedAt;
  if (rawOccurred !== undefined && rawOccurred !== null) {
    const ms = typeof rawOccurred === 'number' ? rawOccurred : Date.parse(String(rawOccurred));
    if (!Number.isFinite(ms)) {
      return { ok: false, error: 'occurredAt must be an ISO date/time', field: 'occurredAt' };
    }
    if (ms > nowMs + OCCURRED_FUTURE_SKEW_MS) {
      return { ok: false, error: 'occurredAt cannot be in the future', field: 'occurredAt' };
    }
    if (ms < nowMs - OCCURRED_MAX_AGE_MS) {
      return { ok: false, error: 'occurredAt is older than 366 days; backfill limit reached', field: 'occurredAt' };
    }
    occurredAt = new Date(ms).toISOString();
  }

  const rawSource = typeof input.source === 'string' ? input.source.toLowerCase().trim() : '';
  const source = /^[a-z0-9][a-z0-9_-]{0,31}$/.test(rawSource) ? rawSource : 'api';

  let leadId: string | undefined;
  if (input.leadId !== undefined && input.leadId !== null && input.leadId !== '') {
    if (typeof input.leadId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.leadId)) {
      return { ok: false, error: 'leadId must be a BurFlow lead id', field: 'leadId' };
    }
    leadId = input.leadId;
  }

  const orderHash = createHash('sha256')
    .update(`${tenantId}:order:${orderId}`)
    .digest('hex')
    .slice(0, 32);

  return {
    ok: true,
    event: {
      orderHash,
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(currency !== undefined ? { currency } : {}),
      ...(itemCount !== undefined ? { itemCount } : {}),
      source,
      ...(leadId !== undefined ? { leadId } : {}),
      occurredAt,
    },
  };
}

export interface RecordOrderResult {
  recorded: boolean;
  /** True when this exact order+status was already on the feed. */
  duplicate: boolean;
}

/**
 * Append one order event. An exact repost of the order's LATEST
 * event (same status, same amount/currency) is a duplicate and
 * stores nothing, so store webhook retries never double-count. A
 * status change (paid -> refunded, and refunded -> paid again when
 * a refund is reversed) appends a superseding event — matching an
 * older identical event must not swallow it, or a re-paid order
 * would stay refunded in "Bought" forever.
 */
export function recordOrderEvent(
  db: OrderDb,
  tenantId: string,
  event: SanitizedOrderEvent,
): RecordOrderResult {
  const jsonExpr = (field: string) =>
    db.dialect === 'postgres'
      ? `CAST(properties AS jsonb)->>'${field}'`
      : `json_extract(properties, '$.${field}')`;
  const existing = db
    .prepare(
      `SELECT properties, occurred_at FROM analytics_events
       WHERE tenant_id = ? AND event = 'order_purchase'
         AND ${jsonExpr('orderHash')} = ?
       ORDER BY occurred_at DESC LIMIT 20`,
    )
    .all(tenantId, event.orderHash) as any[];
  // Effective latest event, same rule as summarizeOrderFeed: newest
  // occurred_at wins; at an equal timestamp statusTieRank decides
  // (refunded/cancelled > partially_refunded > paid/completed), and
  // at equal rank a lead-linked row beats a bare one (a lead-link
  // correction often carries the original order timestamp).
  let latest: any = null;
  let latestAt = '';
  for (const row of existing) {
    let props: any = {};
    try {
      props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
    } catch { props = {}; }
    const at = String(row.occurred_at || '');
    if (!latest || at > latestAt
      || (at === latestAt
        && (statusTieRank(String(props.status)) > statusTieRank(String(latest.status))
          || (statusTieRank(String(props.status)) === statusTieRank(String(latest.status))
            && props.leadId && !latest.leadId)))) {
      latest = props;
      latestAt = at;
    }
  }
  // Duplicate = same status/amount/currency AND no new lead link. A
  // correction that adds or moves the leadId must append, or the
  // lead's manually recorded revenue double-counts beside this
  // order. A bare retry that omits leadId never erases a known link.
  const leadLinkChanges = event.leadId !== undefined
    && String(latest?.leadId || '') !== event.leadId;
  if (latest
    && latest.status === event.status
    && Number(latest.amount || 0) === Number(event.amount || 0)
    && String(latest.currency || '') === String(event.currency || '')
    && !leadLinkChanges) {
    return { recorded: false, duplicate: true };
  }
  const { occurredAt, ...properties } = event;
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(randomUUID(), tenantId, 'order_purchase', JSON.stringify(properties), occurredAt);
  return { recorded: true, duplicate: false };
}

export interface OrderFeedSummary {
  /** Distinct orders whose latest status in the window is paid/completed. */
  orders: number;
  /** Counted order value per currency, latest amount per order. */
  revenueByCurrency: { currency: string; amount: number; orders: number }[];
  /** Lead ids referenced by counted orders (manual-revenue dedupe). */
  leadIds: string[];
  /** True when the bounded scan hit its cap; counts may undercount. */
  truncated: boolean;
}

const ORDER_SCAN_LIMIT = 20_000;

/** Aggregate the order feed for a window starting at `since` (ISO). */
export function summarizeOrderFeed(
  db: OrderDb,
  tenantId: string,
  since: string,
): OrderFeedSummary {
  const empty: OrderFeedSummary = { orders: 0, revenueByCurrency: [], leadIds: [], truncated: false };
  let rows: any[];
  try {
    // Newest first: past the cap, an oldest-first scan keeps stale
    // paid rows while their refunds fall off the end, so refunded
    // orders count as bought. Newest-first may undercount older
    // orders (flagged truncated) but every included order shows its
    // latest state.
    rows = db
      .prepare(
        `SELECT properties, occurred_at FROM analytics_events
         WHERE tenant_id = ? AND event = 'order_purchase' AND occurred_at >= ?
         ORDER BY occurred_at DESC LIMIT ${ORDER_SCAN_LIMIT}`,
      )
      .all(tenantId, since) as any[];
  } catch {
    return empty;
  }
  // Latest event per order wins: paid then refunded in the window is
  // not a bought order; paid then partially_refunded counts once at
  // the net amount; duplicate reposts count once. At an equal
  // timestamp statusTieRank decides regardless of row order, and at
  // equal rank a lead-linked row beats a bare one.
  const latest = new Map<string, any>();
  const latestAt = new Map<string, string>();
  const eventsByHash = new Map<string, { status: string; at: string }[]>();
  for (const row of rows) {
    let props: any = {};
    try {
      props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
    } catch { continue; }
    if (!props.orderHash) continue;
    const hash = String(props.orderHash);
    const at = String(row.occurred_at || '');
    const seq = eventsByHash.get(hash) || [];
    seq.push({ status: String(props.status || ''), at });
    eventsByHash.set(hash, seq);
    const prev = latest.get(hash);
    const prevAt = latestAt.get(hash) || '';
    if (!prev || at > prevAt
      || (at === prevAt
        && (statusTieRank(String(props.status)) > statusTieRank(String(prev.status))
          || (statusTieRank(String(props.status)) === statusTieRank(String(prev.status))
            && props.leadId && !prev.leadId)))) {
      latest.set(hash, props);
      latestAt.set(hash, at);
    }
  }
  // Window attribution: an order belongs to the window in which it
  // BECAME a bought order. If it was already counted before `since`
  // and the in-window events are only continuations (partial
  // refund, completion, a lead-link correction reposted with a
  // fresh timestamp), it must not reappear in this window's Bought
  // count/revenue — the same order would be counted in two windows.
  // A genuine re-entry (refunded/cancelled, then counted again)
  // belongs to this window, and a first-ever report that is
  // already partially_refunded still counts. The pre-window scan
  // is bounded like the main one; past its cap an order with no
  // pre-window row found may be misattributed, flagged truncated.
  const preLatestStatus = new Map<string, string>();
  const preLatestAt = new Map<string, string>();
  let preTruncated = false;
  if (latest.size > 0) {
    try {
      const preRows = db
        .prepare(
          `SELECT properties, occurred_at FROM analytics_events
           WHERE tenant_id = ? AND event = 'order_purchase' AND occurred_at < ?
           ORDER BY occurred_at DESC LIMIT ${ORDER_SCAN_LIMIT}`,
        )
        .all(tenantId, since) as any[];
      preTruncated = preRows.length >= ORDER_SCAN_LIMIT;
      for (const row of preRows) {
        let props: any = {};
        try {
          props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
        } catch { continue; }
        if (!props.orderHash) continue;
        const hash = String(props.orderHash);
        if (!latest.has(hash)) continue;
        const at = String(row.occurred_at || '');
        const prevStatus = preLatestStatus.get(hash);
        const prevAt = preLatestAt.get(hash) || '';
        if (prevStatus === undefined || at > prevAt
          || (at === prevAt && statusTieRank(String(props.status)) > statusTieRank(prevStatus))) {
          preLatestStatus.set(hash, String(props.status || ''));
          preLatestAt.set(hash, at);
        }
      }
    } catch {
      // Pre-window state unreadable: keep the in-window result
      // rather than dropping real orders.
      preLatestStatus.clear();
    }
  }
  const belongsToEarlierWindow = (hash: string): boolean => {
    const preStatus = preLatestStatus.get(hash);
    if (preStatus === undefined || !COUNTED_STATUSES.has(preStatus)) return false;
    // Already counted before the window: only a refund/cancel
    // followed by a counted event inside the window is a new
    // purchase of this window.
    let counted = true;
    const seq = [...(eventsByHash.get(hash) || [])].sort((a, b) =>
      a.at < b.at ? -1 : a.at > b.at ? 1
        : statusTieRank(a.status) - statusTieRank(b.status));
    for (const event of seq) {
      if (COUNTED_STATUSES.has(event.status)) {
        if (!counted) return false;
        counted = true;
      } else {
        counted = false;
      }
    }
    return true;
  };

  const byCurrency = new Map<string, { currency: string; amount: number; orders: number }>();
  const leadIds = new Set<string>();
  let orders = 0;
  for (const [hash, props] of latest.entries()) {
    if (!COUNTED_STATUSES.has(String(props.status))) continue;
    if (belongsToEarlierWindow(hash)) continue;
    orders += 1;
    if (typeof props.leadId === 'string' && props.leadId) leadIds.add(props.leadId);
    const amount = Number(props.amount);
    const currency = typeof props.currency === 'string' ? props.currency : '';
    if (Number.isFinite(amount) && amount > 0 && /^[A-Z]{3}$/.test(currency)) {
      const entry = byCurrency.get(currency) || { currency, amount: 0, orders: 0 };
      entry.amount = Math.round((entry.amount + amount) * 100) / 100;
      entry.orders += 1;
      byCurrency.set(currency, entry);
    }
  }
  return {
    orders,
    revenueByCurrency: [...byCurrency.values()].sort((a, b) => b.amount - a.amount),
    leadIds: [...leadIds],
    truncated: rows.length >= ORDER_SCAN_LIMIT
      || (preTruncated && [...latest.keys()].some((hash) => !preLatestStatus.has(hash))),
  };
}
