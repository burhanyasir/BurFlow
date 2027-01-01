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

/**
 * Per-order receive sequence stamped into properties at record time.
 * Rows recorded before this existed have none and read as 0, so any
 * newly recorded event beats them at an equal timestamp/rank.
 */
function recordedSeq(props: any): number {
  const n = Number(props?.recordedSeq);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Is `candidate` the order's effective latest event over `current`?
 * Newest occurred_at wins; at an equal timestamp statusTieRank
 * decides, then a lead-linked row beats a bare one (a lead-link
 * correction often carries the original order timestamp, and losing
 * the link double-counts the lead's manual revenue), then the
 * later-RECEIVED event wins by recordedSeq. That last step is what
 * makes a same-timestamp amount correction deterministic: a Shopify
 * order edit re-forwards paid with the post-edit total but the
 * original processed_at, tying the first event on time and rank —
 * without a receive-order tie-break, revenue was whichever row the
 * DB happened to return first (neither dialect guarantees tie row
 * order), so the pre-edit amount could keep showing as bought
 * revenue. The same rule runs in record and summarize so duplicate
 * detection and the funnel never disagree about the latest event.
 */
function eventBeats(candidate: any, candidateAt: string, current: any, currentAt: string): boolean {
  if (candidateAt !== currentAt) return candidateAt > currentAt;
  const rankDiff = statusTieRank(String(candidate.status)) - statusTieRank(String(current.status));
  if (rankDiff !== 0) return rankDiff > 0;
  const candidateLead = Boolean(candidate.leadId);
  const currentLead = Boolean(current.leadId);
  if (candidateLead !== currentLead) return candidateLead;
  return recordedSeq(candidate) > recordedSeq(current);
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
  // Legacy free text, same three stages in the same order as
  // frontend business-kind-core (SAAS_EXPLICIT, BOOKING_PHRASE,
  // STORE_FALLBACK, BOOKING_FALLBACK) — the two classifiers must
  // never disagree about the same workspace. Appointment phrases
  // beat store words ("pet grooming" / "beauty salon" are never
  // stores), but store words beat the weaker booking fallback:
  // "fitness equipment store" / "restaurant supplies store" /
  // "school supplies shop" are stores, and merging the fallback
  // ahead of the store words made the server call them booking —
  // order feed refused, Bought hidden, booking signal leaked —
  // while the dashboard showed store rows for the same tenant.
  if (/\bsaas\b|software|platform/.test(t)) return 'saas';
  if (/salon|spa\b|clinic|dent|hospital|medical|healthcare|health care|grooming|veterinar|\bvet\b|home services?|beauty (salon|spa|studio|services?)|law firm|legal|attorney|hotel|hospitality|finance|financial|insurance|mortgage|broker|barber|hairdresser|repair shop|coffee shop|bakery|yoga|pilates|tattoo|dance studio|car rental|equipment rental|tool hire|\b(pet|dog|cat) (services?|training|walking|sitting|boarding|day ?care)\b|\b(dog|pet) (trainer|walker|sitter)\b/.test(t)) {
    return 'booking';
  }
  if (/e-?commerce|retail|\bstore\b|\bshop\b|fashion|grocery|home (&|and) living|home goods|furniture|beauty products?|cosmetics|skincare products?|pharmacy|supermarket|bookstore|florist|clothing|apparel|meal kit|\bpet\b/.test(t)) {
    return 'store';
  }
  if (/restaurant|cafe|consult|services?|education|school|academy|tutor|lessons?|real[ -]?estate|fitness|\bgym\b|\blaw\b|travel|repair|booking|appointment|accounting|rental|\bagency\b/.test(t)) {
    return 'booking';
  }
  return 'unknown';
}

/** Owner word for the detected-intent flag, per kind — mirrors the
 *  dashboard's intentLabel: a clinic visitor shows booking intent, a
 *  SaaS visitor demo intent, never "buying intent" outside a store.
 *  Unknown keeps buying (recorded-data rescue, never a guessed label). */
export function intentWordForKind(kind: BusinessKind): 'booking' | 'demo' | 'buying' {
  if (kind === 'booking') return 'booking';
  if (kind === 'saas') return 'demo';
  return 'buying';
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

const BUSINESS_TYPE_SQL =
  'SELECT business_type FROM onboarding_progress WHERE tenant_id = ?';

/** Saved business kind for a tenant; unknown when unset/unreadable. */
export function resolveTenantBusinessKind(db: OrderDb, tenantId: string): BusinessKind {
  try {
    const row = db.prepare(BUSINESS_TYPE_SQL).get(tenantId) as any;
    return classifyBusinessKind(row?.business_type ?? null);
  } catch {
    // Table absent in some test doubles: honestly unknown, never a
    // guessed store/booking gate.
    return 'unknown';
  }
}

/**
 * Async-pool twin (lat0232): identical verdict and honest-unknown
 * failure, but the read rides the pool instead of freezing the
 * event loop on the sync bridge — the action-inbox bell resolves
 * the kind on every 30s dashboard poll.
 */
export async function resolveTenantBusinessKindAsync(
  asyncDb: { get<T = any>(sql: string, params?: unknown[]): Promise<T | undefined> },
  tenantId: string,
): Promise<BusinessKind> {
  try {
    const row = await asyncDb.get<any>(BUSINESS_TYPE_SQL, [tenantId]);
    return classifyBusinessKind(row?.business_type ?? null);
  } catch {
    return 'unknown';
  }
}

/**
 * Test-order acknowledgement for the plain feed, mirroring the
 * Shopify bridge guard: a sender testing its connection (or a
 * store platform forwarding its own test checkout) marks the
 * payload `test: true` — some forwarders stringify it to "true".
 * A counted test payload (paid/completed/partially_refunded) must
 * never become a bought order, so the route acknowledges it as
 * ignored and records nothing. Refund/cancel of a test order
 * returns null and passes through: those only remove a count, so
 * a test order recorded before this guard can still be superseded
 * away. `test: false`/absent is a real order. An invalid status
 * also returns null so validation still answers 400 honestly
 * instead of an ignored acknowledgement hiding a broken sender.
 * Returns the ignored reason, or null when the payload proceeds.
 */
export function testOrderIgnoredReason(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const isTest = input.test === true
    || (typeof input.test === 'string' && input.test.toLowerCase().trim() === 'true');
  if (!isTest) return null;
  const status = typeof input.status === 'string' ? input.status.toLowerCase().trim() : 'paid';
  if (!COUNTED_STATUSES.has(status)) return null;
  return 'Test order (test: true); test orders never count as bought, nothing recorded.';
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
  /**
   * Optional visitor-session link (dashqa-dec30): tenant-scoped hash
   * of the ephemeral widget session key the store captured at
   * checkout (e.g. a cart attribute), same scheme as the visitor
   * sessionHash, so a bought order can be counted against the
   * anonymous session that produced it. Raw key never stored; no
   * identity is attached — owners only ever see linked counts.
   */
  sessionHash?: string;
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
    // Exactly 0 is a stated value, not a missing one (dash-jan1):
    // a genuinely free paid/completed order (100% discount, gift,
    // free-sample checkout; Shopify total_price "0.00") was
    // rejected here, so its bought signal never reached the owner
    // dashboard and the sender retried a payload that could never
    // land. A partially_refunded net of 0 stays refused below —
    // nothing of the sale remains, so that is a refund, and
    // counting it bought at 0 would resurrect a fully-refunded
    // sale (the Shopify bridge already maps net <= 0 to refunded).
    if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) {
      return { ok: false, error: 'amount must be a number of 0 or more', field: 'amount' };
    }
    amount = Math.round(n * 100) / 100;
  }
  if (status === 'partially_refunded' && amount === 0) {
    return {
      ok: false,
      error: 'amount is the net amount remaining after the refund; a net of 0 means the sale is fully refunded — report status refunded instead',
      field: 'amount',
    };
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

  // Optional session link: the same opaque key shape the visitor
  // batch accepts (services/visitor-behavior SESSION_KEY_RE). An
  // email/phone-shaped value is refused, never hashed into storage
  // as a pseudo-identifier.
  let sessionHash: string | undefined;
  if (input.sessionKey !== undefined && input.sessionKey !== null && input.sessionKey !== '') {
    if (typeof input.sessionKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(input.sessionKey)) {
      return { ok: false, error: 'sessionKey must be the opaque 8-128 character visitor session key', field: 'sessionKey' };
    }
    sessionHash = createHash('sha256')
      .update(`${tenantId}:${input.sessionKey}`)
      .digest('hex')
      .slice(0, 32);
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
      ...(sessionHash !== undefined ? { sessionHash } : {}),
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
  // Receive sequence as a number in both dialects (rows recorded
  // before it existed read as 0, matching recordedSeq()).
  const seqExpr = db.dialect === 'postgres'
    ? `COALESCE(CAST(${jsonExpr('recordedSeq')} AS BIGINT), 0)`
    : `COALESCE(CAST(${jsonExpr('recordedSeq')} AS INTEGER), 0)`;
  // Order by receive sequence within a timestamp, not occurred_at
  // alone: a much-edited Shopify order piles up >20 corrections at
  // the original processed_at, and neither dialect guarantees tie
  // row order, so an occurred_at-only LIMIT 20 can drop the true
  // latest event from the window. Duplicate detection then misses
  // it and the next correction is stamped with a sequence that
  // cannot beat the stored latest — revenue sticks at an older
  // amount despite recorded:true.
  const existing = db
    .prepare(
      `SELECT properties, occurred_at FROM analytics_events
       WHERE tenant_id = ? AND event = 'order_purchase'
         AND ${jsonExpr('orderHash')} = ?
       ORDER BY occurred_at DESC, ${seqExpr} DESC LIMIT 20`,
    )
    .all(tenantId, event.orderHash) as any[];
  // Effective latest event, same rule as summarizeOrderFeed
  // (eventBeats: time, then status rank, then lead link, then
  // receive sequence).
  let latest: any = null;
  let latestAt = '';
  let maxSeq = 0;
  const parsed: { props: any; at: string }[] = [];
  for (const row of existing) {
    let props: any = {};
    try {
      props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
    } catch { props = {}; }
    const at = String(row.occurred_at || '');
    parsed.push({ props, at });
    if (recordedSeq(props) > maxSeq) maxSeq = recordedSeq(props);
    if (!latest || eventBeats(props, at, latest, latestAt)) {
      latest = props;
      latestAt = at;
    }
  }
  // Stale exact replay: the store's retry queue replays an ORIGINAL
  // payload after a correction/refund superseded it. It differs from
  // the latest event, so the latest-only duplicate check below would
  // append a fresh row on every retry — unbounded row bloat for one
  // order (count/revenue stay right, storage and scan cost grow).
  // An exact match (status/amount/currency/timestamp, lead link
  // compatible) that is strictly older than the latest event can
  // never change the effective state, so it is a duplicate. A
  // genuine re-payment carries its own later timestamp and is never
  // swallowed by this; a same-timestamp correction back to an older
  // amount is not older than the latest either, so it still records
  // and wins by receive sequence.
  const eventMs = Date.parse(event.occurredAt);
  const latestMs = Date.parse(latestAt);
  if (latest && Number.isFinite(eventMs) && Number.isFinite(latestMs) && eventMs < latestMs) {
    const exactInWindow = parsed.some(({ props, at }) =>
      props.status === event.status
      && Number(props.amount || 0) === Number(event.amount || 0)
      && String(props.currency || '') === String(event.currency || '')
      && Date.parse(at) === eventMs
      && (event.leadId === undefined || String(props.leadId || '') === event.leadId)
      && (event.sessionHash === undefined || String(props.sessionHash || '') === event.sessionHash));
    // The 20-row window above only holds the newest events: after
    // >20 corrections the original payload falls out of it, and a
    // window-only exact check appends a row on every stale retry
    // again. Ask the full history for an exact match instead —
    // same status/amount/currency (lead link compatible), then the
    // timestamp compared parsed in JS so stored format variants
    // still match. Matching rows for one order are few.
    let exactInHistory = false;
    if (!exactInWindow) {
      const amountExpr = db.dialect === 'postgres'
        ? `COALESCE(CAST(${jsonExpr('amount')} AS NUMERIC), 0)`
        : `COALESCE(CAST(${jsonExpr('amount')} AS REAL), 0)`;
      // Lead condition built in JS, not `? IS NULL`: Postgres cannot
      // infer a bare null parameter's type.
      const leadCondition = event.leadId === undefined
        ? ''
        : `AND COALESCE(${jsonExpr('leadId')}, '') = ?`;
      const sessionCondition = event.sessionHash === undefined
        ? ''
        : `AND COALESCE(${jsonExpr('sessionHash')}, '') = ?`;
      const matches = db
        .prepare(
          `SELECT occurred_at FROM analytics_events
           WHERE tenant_id = ? AND event = 'order_purchase'
             AND ${jsonExpr('orderHash')} = ?
             AND ${jsonExpr('status')} = ?
             AND ${amountExpr} = ?
             AND COALESCE(${jsonExpr('currency')}, '') = ?
             ${leadCondition} ${sessionCondition}`,
        )
        .all(
          tenantId, event.orderHash, event.status,
          Number(event.amount || 0), String(event.currency || ''),
          ...(event.leadId === undefined ? [] : [event.leadId]),
          ...(event.sessionHash === undefined ? [] : [event.sessionHash]),
        ) as any[];
      exactInHistory = matches.some((row) => Date.parse(String(row.occurred_at || '')) === eventMs);
    }
    if (exactInWindow || exactInHistory) {
      return { recorded: false, duplicate: true };
    }
  }
  // Duplicate = same status/amount/currency AND no new lead link. A
  // correction that adds or moves the leadId must append, or the
  // lead's manually recorded revenue double-counts beside this
  // order. A bare retry that omits leadId never erases a known link.
  const leadLinkChanges = event.leadId !== undefined
    && String(latest?.leadId || '') !== event.leadId;
  // Same for the session link: a repost that only adds/moves it must
  // append, or the bought order never joins its visitor session; a
  // bare retry omitting sessionKey never erases a known link.
  const sessionLinkChanges = event.sessionHash !== undefined
    && String(latest?.sessionHash || '') !== event.sessionHash;
  if (latest
    && latest.status === event.status
    && Number(latest.amount || 0) === Number(event.amount || 0)
    && String(latest.currency || '') === String(event.currency || '')
    && !leadLinkChanges && !sessionLinkChanges) {
    return { recorded: false, duplicate: true };
  }
  const { occurredAt, ...properties } = event;
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    randomUUID(), tenantId, 'order_purchase',
    JSON.stringify({ ...properties, recordedSeq: maxSeq + 1 }), occurredAt,
  );
  return { recorded: true, duplicate: false };
}

export interface OrderFeedSummary {
  /** Distinct orders whose latest status in the window is paid/completed. */
  orders: number;
  /** Counted order value per currency, latest amount per order. */
  revenueByCurrency: { currency: string; amount: number; orders: number }[];
  /**
   * Lead ids whose manual revenue is the same sale as a feed order
   * (manual-revenue dedupe): counted orders of this window, plus
   * orders whose latest state is refunded/cancelled — a refunded
   * sale must not reappear as Bought through the lead's typed
   * revenue. A counted order that belongs to an earlier window
   * (continuation notice only) does not dedupe this window.
   */
  leadIds: string[];
  /** Counted in-window orders carrying a visitor-session link. */
  linkedOrders: number;
  /** Distinct anonymous visitor sessions behind those orders. */
  linkedSessions: number;
  /**
   * True when a bounded scan actually cut events off (sup0832):
   * total > scanned on the in-window scan, or on the pre-window
   * scan while an in-window order has no pre-window row found.
   * Exactly at the 20,000 cap nothing was cut, so no flag — the
   * old rows >= limit check flagged that case.
   */
  truncated: boolean;
  /** In-window order events actually scanned (newest first). */
  scannedEvents: number;
  /** In-window order events matching the exact scan predicate. */
  totalEvents: number;
  /** Pre-window order events actually scanned (0 when not run). */
  preWindowScannedEvents: number;
  /** Pre-window order events matching the exact scan predicate. */
  preWindowTotalEvents: number;
}

const ORDER_SCAN_LIMIT = 20_000;

/** Aggregate the order feed for a window starting at `since` (ISO). */
export function summarizeOrderFeed(
  db: OrderDb,
  tenantId: string,
  since: string,
): OrderFeedSummary {
  const empty: OrderFeedSummary = {
    orders: 0, revenueByCurrency: [], leadIds: [], linkedOrders: 0, linkedSessions: 0, truncated: false,
    scannedEvents: 0, totalEvents: 0,
    preWindowScannedEvents: 0, preWindowTotalEvents: 0,
  };
  let rows: any[];
  let totalEvents = 0;
  try {
    // Total over the exact scan predicate, so scanned/total is
    // honest and exactly-at-cap is not flagged truncated when
    // nothing was cut (sup0832, the dash0753 recorded-scan class).
    const scanTotal = db
      .prepare(
        `SELECT COUNT(*) AS c FROM analytics_events
         WHERE tenant_id = ? AND event = 'order_purchase' AND occurred_at >= ?`,
      )
      .get(tenantId, since) as any;
    totalEvents = Number(scanTotal?.c) || 0;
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
  // the net amount; duplicate reposts count once. Ties resolve by
  // eventBeats (status rank, lead link, receive sequence), never by
  // DB row order.
  const latest = new Map<string, any>();
  const latestAt = new Map<string, string>();
  // Latest lead-LINKED event per order (dash2032): refund/cancel and
  // partial-refund notices usually carry no leadId, so reading the
  // link off the bare latest event loses it — the lead's manual
  // revenue for that same sale then counts beside (or, after a
  // refund, instead of) the feed order. A link moved to another
  // lead is a later linked event and wins, so only the current
  // lead dedupes.
  const linkedLatest = new Map<string, any>();
  const linkedLatestAt = new Map<string, string>();
  // Same tracking for the session link: refund/partial notices are
  // usually bare, so the link is read off the latest session-linked
  // event, never only the bare latest event.
  const sessionLinkedLatest = new Map<string, any>();
  const sessionLinkedLatestAt = new Map<string, string>();
  const eventsByHash = new Map<string, { status: string; at: string; seq: number }[]>();
  for (const row of rows) {
    let props: any = {};
    try {
      props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
    } catch { continue; }
    if (!props.orderHash) continue;
    const hash = String(props.orderHash);
    const at = String(row.occurred_at || '');
    const seq = eventsByHash.get(hash) || [];
    seq.push({ status: String(props.status || ''), at, seq: recordedSeq(props) });
    eventsByHash.set(hash, seq);
    const prev = latest.get(hash);
    const prevAt = latestAt.get(hash) || '';
    if (!prev || eventBeats(props, at, prev, prevAt)) {
      latest.set(hash, props);
      latestAt.set(hash, at);
    }
    if (typeof props.leadId === 'string' && props.leadId) {
      const prevLinked = linkedLatest.get(hash);
      if (!prevLinked || eventBeats(props, at, prevLinked, linkedLatestAt.get(hash) || '')) {
        linkedLatest.set(hash, props);
        linkedLatestAt.set(hash, at);
      }
    }
    if (typeof props.sessionHash === 'string' && props.sessionHash) {
      const prevLinked = sessionLinkedLatest.get(hash);
      if (!prevLinked || eventBeats(props, at, prevLinked, sessionLinkedLatestAt.get(hash) || '')) {
        sessionLinkedLatest.set(hash, props);
        sessionLinkedLatestAt.set(hash, at);
      }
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
  const preLatestProps = new Map<string, any>();
  const preLatestAt = new Map<string, string>();
  // Same lead-link tracking pre-window (dash2032): paid+linked
  // before the window, bare refund inside it — the link only
  // exists on the pre-window event.
  const preLinkedLatest = new Map<string, any>();
  const preLinkedLatestAt = new Map<string, string>();
  const preSessionLinkedLatest = new Map<string, any>();
  const preSessionLinkedLatestAt = new Map<string, string>();
  let preScannedEvents = 0;
  let preTotalEvents = 0;
  if (latest.size > 0) {
    try {
      const preScanTotal = db
        .prepare(
          `SELECT COUNT(*) AS c FROM analytics_events
           WHERE tenant_id = ? AND event = 'order_purchase' AND occurred_at < ?`,
        )
        .get(tenantId, since) as any;
      preTotalEvents = Number(preScanTotal?.c) || 0;
      const preRows = db
        .prepare(
          `SELECT properties, occurred_at FROM analytics_events
           WHERE tenant_id = ? AND event = 'order_purchase' AND occurred_at < ?
           ORDER BY occurred_at DESC LIMIT ${ORDER_SCAN_LIMIT}`,
        )
        .all(tenantId, since) as any[];
      preScannedEvents = preRows.length;
      for (const row of preRows) {
        let props: any = {};
        try {
          props = typeof row.properties === 'string' ? JSON.parse(row.properties) : (row.properties || {});
        } catch { continue; }
        if (!props.orderHash) continue;
        const hash = String(props.orderHash);
        if (!latest.has(hash)) continue;
        const at = String(row.occurred_at || '');
        const prevProps = preLatestProps.get(hash);
        const prevAt = preLatestAt.get(hash) || '';
        if (prevProps === undefined || eventBeats(props, at, prevProps, prevAt)) {
          preLatestStatus.set(hash, String(props.status || ''));
          preLatestProps.set(hash, props);
          preLatestAt.set(hash, at);
        }
        if (typeof props.leadId === 'string' && props.leadId) {
          const prevLinked = preLinkedLatest.get(hash);
          if (!prevLinked || eventBeats(props, at, prevLinked, preLinkedLatestAt.get(hash) || '')) {
            preLinkedLatest.set(hash, props);
            preLinkedLatestAt.set(hash, at);
          }
        }
        if (typeof props.sessionHash === 'string' && props.sessionHash) {
          const prevLinked = preSessionLinkedLatest.get(hash);
          if (!prevLinked || eventBeats(props, at, prevLinked, preSessionLinkedLatestAt.get(hash) || '')) {
            preSessionLinkedLatest.set(hash, props);
            preSessionLinkedLatestAt.set(hash, at);
          }
        }
      }
    } catch {
      // Pre-window state unreadable: keep the in-window result
      // rather than dropping real orders. No pre-window coverage
      // numbers ship for a scan that did not complete.
      preScannedEvents = 0;
      preTotalEvents = 0;
      preLatestStatus.clear();
      preLatestProps.clear();
      preLinkedLatest.clear();
      preSessionLinkedLatest.clear();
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
        : statusTieRank(a.status) - statusTieRank(b.status) || a.seq - b.seq);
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
  const linkedSessionHashes = new Set<string>();
  let linkedOrders = 0;
  let orders = 0;
  // The order's current lead link: the latest lead-linked event,
  // in-window first (it is newer than any pre-window link).
  const linkedLeadId = (hash: string): string | null => {
    const linked = linkedLatest.get(hash) || preLinkedLatest.get(hash);
    return linked && typeof linked.leadId === 'string' && linked.leadId
      ? linked.leadId
      : null;
  };
  for (const [hash, props] of latest.entries()) {
    if (!COUNTED_STATUSES.has(String(props.status))) {
      // Refunded/cancelled (dash2032): not a bought order, but the
      // lead it references holds manual revenue for that same
      // sale — dedupe it, or the refunded sale reappears as Bought
      // through the typed revenue. The link is read from the
      // latest lead-linked event, as refund notices are bare.
      const leadId = linkedLeadId(hash);
      if (leadId) leadIds.add(leadId);
      continue;
    }
    if (belongsToEarlierWindow(hash)) continue;
    orders += 1;
    const leadId = linkedLeadId(hash);
    if (leadId) leadIds.add(leadId);
    const sessionLinked = sessionLinkedLatest.get(hash) || preSessionLinkedLatest.get(hash);
    if (sessionLinked && typeof sessionLinked.sessionHash === 'string' && sessionLinked.sessionHash) {
      linkedOrders += 1;
      linkedSessionHashes.add(sessionLinked.sessionHash);
    }
    const amount = Number(props.amount);
    const currency = typeof props.currency === 'string' ? props.currency : '';
    // amount >= 0, not > 0 (dash-jan1): a free order adds 0 to the
    // currency total but is still one of that currency's orders —
    // excluding it left the dashboard revenue label reading
    // "(1 order)" under a Bought count of 2. A missing amount
    // reads NaN and stays out, as before.
    if (Number.isFinite(amount) && amount >= 0 && /^[A-Z]{3}$/.test(currency)) {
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
    linkedOrders,
    linkedSessions: linkedSessionHashes.size,
    truncated: totalEvents > rows.length
      || (preTotalEvents > preScannedEvents
        && [...latest.keys()].some((hash) => !preLatestStatus.has(hash))),
    scannedEvents: rows.length,
    totalEvents,
    preWindowScannedEvents: preScannedEvents,
    preWindowTotalEvents: preTotalEvents,
  };
}
