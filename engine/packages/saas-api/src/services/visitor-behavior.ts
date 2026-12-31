/**
 * Visitor behavior + proactive-help MVP (privacy-aggregate by design).
 *
 * What is collected: coarse, first-party funnel signals only — page type,
 * sanitized pathname (no query string / hash), an allowlisted event type,
 * a dwell/scroll bucket, an allowlisted traffic-source bucket (the widget
 * derives it locally from the referrer domain category / utm_source; the
 * full referrer URL and raw utm values never reach the server), a client
 * sequence number + timestamp for journey ordering, and a one-way hash of
 * an ephemeral per-tab session key. What is NEVER collected or stored:
 * names, emails, phones, form values, page titles, referrer URLs, user
 * agents, IP addresses, canvas or device fingerprints, keystrokes, mouse
 * trails or session replay.
 *
 * Consent: consent-granted-only (privacy decision 2026-12-30). The
 * widget only sends after the visitor explicitly grants consent;
 * no signal ('not_denied'), Do Not Track, a site-level denied flag,
 * or data-behavior="off" all mean nothing leaves the page. The
 * server independently rejects any payload that does not carry an
 * explicit 'granted' consent marker, and strips every field
 * outside the allowlist below, so a stale/tampered client cannot
 * record a visitor who never granted consent.
 *
 * Storage reuses the existing tenant-scoped `analytics_events` table
 * (event = `visitor_<type>`), so no migration is needed on either backend.
 * Owners only ever see aggregates (counts / distinct hashed sessions /
 * top paths) — there is no per-visitor listing endpoint.
 */
import { createHash, randomUUID } from 'crypto';
import {
  kindMayRecordOrders,
  resolveTenantBusinessKind,
  summarizeOrderFeed,
  type BusinessKind,
  type OrderFeedSummary,
} from './order-feed';
import { recordedRevenue } from './revenue-attribution';
import { isValidTimezone, zonedTimeToUtc } from './booking-calendar';

export const VISITOR_EVENT_TYPES = [
  'page_view',
  'page_exit',
  'product_view',
  'cart_view',
  'add_to_cart',
  'checkout_view',
  'hesitation',
  'exit_intent',
  'proactive_shown',
  'proactive_clicked',
  'proactive_dismissed',
  'widget_open',
  'message_sent',
] as const;
export type VisitorEventType = (typeof VISITOR_EVENT_TYPES)[number];

export const VISITOR_PAGE_TYPES = [
  'home',
  'product',
  'cart',
  'checkout',
  'pricing',
  'other',
] as const;
export type VisitorPageType = (typeof VISITOR_PAGE_TYPES)[number];

export const PROACTIVE_TRIGGERS = ['hesitation', 'exit_intent'] as const;
export type ProactiveTrigger = (typeof PROACTIVE_TRIGGERS)[number];

/**
 * Proactive playbook A/B variants. The widget assigns one variant per
 * tab session deterministically from its ephemeral session key, so the
 * same session always sees the same playbook copy. Only the variant
 * letter is reported, and only on proactive_* events — it carries no
 * visitor identity and cannot be joined to a person.
 */
export const PROACTIVE_VARIANTS = ['a', 'b'] as const;
export type ProactiveVariant = (typeof PROACTIVE_VARIANTS)[number];
/** Both variants need at least this many shown prompts before a leader is named. */
export const PROACTIVE_AB_MIN_SHOWN = 30;

/** Source buckets the widget may report; anything else is dropped. */
export const VISITOR_SOURCES = [
  'direct', 'google', 'bing', 'duckduckgo', 'facebook', 'instagram',
  'tiktok', 'youtube', 'x', 'linkedin', 'whatsapp', 'email', 'newsletter',
  'search', 'social', 'campaign', 'referral',
] as const;
export type VisitorSource = (typeof VISITOR_SOURCES)[number];

/** Dwell buckets in display order (page_exit carries the dwell signal). */
export const DWELL_BUCKETS = ['<10s', '10-30s', '30-60s', '60-180s', '180s+'] as const;

export interface SanitizedVisitorEvent {
  type: VisitorEventType;
  path: string;
  pageType: VisitorPageType;
  trigger?: ProactiveTrigger;
  /** Playbook variant; present only on proactive_* events. */
  variant?: ProactiveVariant;
  dwellBucket?: string;
  scrollBucket?: string;
  source?: VisitorSource;
  /** Client per-session sequence number (journey ordering). */
  seq?: number;
  /** Client epoch-ms timestamp, sanity-window checked. */
  clientTs?: number;
}

export interface VisitorBehaviorBatch {
  sessionHash: string;
  events: SanitizedVisitorEvent[];
}

const MAX_EVENTS_PER_BATCH = 20;
const MAX_PATH_LENGTH = 200;
const SESSION_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** One unbroken run inside a segment that is credential-shaped on
 *  its own: UUID, long hex, long mixed letter+digit token, or a
 *  long digit run (phone / order id). Word slugs separate words
 *  with hyphens and stay readable; tokens are one mixed run (a
 *  hyphen or two in a long mixed run is still token-shaped). */
function credentialShapedPart(part: string): boolean {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)) return true;
  if (/^[0-9a-f]{24,}$/i.test(part)) return true;
  // Decimal digits in any script (Arabic-Indic ٠١٢٣… included):
  // a phone/order run does not stop being one in the visitor's
  // own numerals, and the stored form now keeps Unicode letters.
  if (/\p{Nd}{7,}/u.test(part)) return true;
  return part.length >= 24
    && /\p{L}/u.test(part) && /\p{Nd}/u.test(part)
    && (part.match(/-/g) || []).length <= 2
    && !/^[\p{L}\p{M}]+(-[\p{L}\p{M}]+)+(-\p{Nd}+)?$/u.test(part);
}

/**
 * Strip parameter syntax from one decoded path segment (fe0232),
 * or return null when the segment must be redacted whole. A
 * credential that IS the segment was already caught (fe2232/
 * fe0032), but a credential carried as a parameter VALUE inside a
 * segment bypassed every whole-segment shape check: matrix params
 * (/account;jsessionid=<hex>), key=value (/reset/token=<hex>),
 * encoded query/fragment delimiters (/vest%3Ftoken%3D<hex>,
 * /magic%23access_token%3D<jwt>) and separator-prefixed tokens
 * (/reset/token:<hex>, /reset%2F<hex>) were stored verbatim.
 * Query/fragment/matrix tails are parameters, never page identity,
 * so everything from the first ? # ; or & is dropped; a bare
 * key=value tail drops its value; any credential-shaped sub-run
 * behind any separator, an email, or a sensitive key with a short
 * value (token:abc123) redacts the segment. Mirrored in the widget
 * twin sanitizeBehaviorPath — keep both in step.
 */
function stripSegmentParameters(decoded: string): string | null {
  const cut = decoded.split(/[?#;&]/)[0];
  if (!cut) return null;
  if (/@/.test(cut)) return null;
  if (/\p{Nd}{7,}/u.test(cut.replace(/[\s().+-]/g, ''))) return null;
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cut)) return null;
  const parts = cut.split(/[^\p{L}\p{M}\p{N}_-]+/u).filter(Boolean);
  if (parts.some(credentialShapedPart)) return null;
  if (/^(token|access[-_]?token|refresh[-_]?token|session|sessionid|jsessionid|auth|api[-_]?key|apikey|secret|password|passwd|otp|code|key|signature|sig|email|phone|username)[^A-Za-z0-9_-]/i.test(cut)) return null;
  const bare = cut.split('=')[0];
  return bare || null;
}

/**
 * One canonical stored form for a slug segment (fe0432), mirrored
 * in the widget twin sanitizeBehaviorPath — keep both in step.
 * The widget used to emit the raw percent-encoded segment while
 * ingest decoded it and dashed every non-ASCII character, so an
 * Arabic cart stored as /----- : unreadable in the dashboard and
 * colliding with every other Arabic page of the same length.
 * Both twins now converge on the decoded Unicode slug: NFC (so
 * composed/decomposed accents from different platforms are one
 * page), letters/marks/numbers in any script kept, ZWNJ/ZWJ kept
 * (ordinary orthography in Persian/Urdu/Indic slugs), everything
 * else — spaces, controls, bidi overrides that could spoof the
 * dashboard reading — dashed. Segment capped at 80 code points.
 */
function canonicalSlugSegment(bare: string): string {
  const cleaned = bare.normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\-._~!$&'()*+,;=:@\u200C\u200D]/gu, '-');
  return Array.from(cleaned).slice(0, 80).join('');
}

/**
 * Pathname only, with anything that could identify a person removed:
 * query/hash dropped, email-like, long-digit (phone / order id) and
 * credential-shaped path segments replaced, length capped. Returns
 * '/' for unusable input. Credential shapes mirror the widget twin
 * sanitizeBehaviorPath (fe2232): the widget redacts before emit, but
 * ingest must not trust that — a pre-fe2232 cached widget or tampered
 * client sending /reset-password/<hex>, /checkout/<uuid> or
 * /magic/<jwt> would otherwise store the live token verbatim for the
 * owner dashboard top-paths/journey. Ordinary hyphenated word slugs
 * (dog-cooling-vest-australia, summer-sale-2026, vest-2-pack) never
 * match and pass untouched; localized slugs store in the decoded
 * Unicode form above, so /السلة and /zamówienie read as themselves
 * and distinct pages never collapse into one dash row.
 */
export function sanitizePath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '/';
  let path = raw.split(/[?#]/)[0].trim();
  // Accept a full URL defensively, but keep only its pathname.
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return '/';
    }
  }
  if (!path.startsWith('/')) path = `/${path}`;
  path = path
    .split('/')
    .map((segment) => {
      if (!segment) return segment;
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        /* keep raw segment */
      }
      const bare = stripSegmentParameters(decoded);
      if (bare === null) return ':redacted';
      return canonicalSlugSegment(bare);
    })
    .join('/');
  path = path.replace(/\/{2,}/g, '/');
  return Array.from(path).slice(0, MAX_PATH_LENGTH).join('') || '/';
}

export function classifyPageType(path: string): VisitorPageType {
  // Percent-encoded non-ASCII slugs (Arabic cart/checkout) decode
  // before matching, same as the widget twin classifyBehaviorPath:
  // this fallback page type feeds the per-kind commerce gate, so a
  // localized store slug must classify identically on both sides.
  let decoded = path;
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw */ }
  // NFC so a decomposed zamówienie matches the composed slug list.
  const p = decoded.normalize('NFC').toLowerCase();
  if (p === '/' || p === '') return 'home';
  if (/(^|\/)(checkout|check-out|kasse|commande|afrekenen|finalizar-compra|cassa|zamowienie|zamówienie|إتمام-الشراء)(\/|$)/.test(p)) return 'checkout';
  if (/(^|\/)(cart|basket|bag|warenkorb|panier|winkelwagen|winkelmand|carrito|carrello|carrinho|koszyk|السلة)(\/|$)/.test(p)) return 'cart';
  if (/(^|\/)(pricing|plans?|preise|tarifs|prijzen|precios|prezzi|precos|preços|cennik)(\/|$)/.test(p)) return 'pricing';
  if (/(^|\/)(products?|item|shop|store|collections?|produkte?|produits?|productos?|prodott[oi]|produtos?|منتج)(\/|$)/.test(p)) return 'product';
  return 'other';
}

function dwellBucket(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  const seconds = Math.min(raw, 3_600_000) / 1000;
  if (seconds < 10) return '<10s';
  if (seconds < 30) return '10-30s';
  if (seconds < 60) return '30-60s';
  if (seconds < 180) return '60-180s';
  return '180s+';
}

const MAX_SEQ = 100_000;
/** Client clocks may skew a little; anything wilder is dropped, not stored. */
const CLIENT_TS_FUTURE_SKEW_MS = 5 * 60_000;
const CLIENT_TS_MAX_AGE_MS = 7 * 86_400_000;

function sanitizeSeq(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return undefined;
  if (raw < 1 || raw > MAX_SEQ) return undefined;
  return raw;
}

function sanitizeClientTs(raw: unknown, nowMs: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  if (raw > nowMs + CLIENT_TS_FUTURE_SKEW_MS) return undefined;
  if (raw < nowMs - CLIENT_TS_MAX_AGE_MS) return undefined;
  return Math.floor(raw);
}

function scrollBucket(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const pct = Math.max(0, Math.min(100, raw));
  if (pct < 25) return '<25%';
  if (pct < 50) return '25-50%';
  if (pct < 75) return '50-75%';
  return '75-100%';
}

export type ValidationResult =
  | { ok: true; batch: VisitorBehaviorBatch }
  | { ok: false; error: string };

/**
 * Validate + sanitize an ingest payload. Unknown fields are dropped, never
 * stored. `consent` must be 'granted' (explicit visitor consent);
 * anything else — 'not_denied' (no signal), a missing marker, or
 * 'denied' — is rejected so a visitor who never granted consent
 * can never be recorded.
 */
export function validateVisitorBatch(
  body: unknown,
  tenantId: string,
  nowMs: number = Date.now(),
): ValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const input = body as Record<string, unknown>;
  if (input.consent !== 'granted') {
    return { ok: false, error: 'Explicit consent not granted; event not recorded' };
  }
  if (typeof input.sessionKey !== 'string' || !SESSION_KEY_RE.test(input.sessionKey)) {
    return { ok: false, error: 'sessionKey must be an opaque 8-128 character key' };
  }
  const rawEvents = Array.isArray(input.events)
    ? input.events
    : input.type
      ? [input]
      : null;
  if (!rawEvents || rawEvents.length === 0) {
    return { ok: false, error: 'events must be a non-empty array' };
  }
  if (rawEvents.length > MAX_EVENTS_PER_BATCH) {
    return { ok: false, error: `events is limited to ${MAX_EVENTS_PER_BATCH} per batch` };
  }

  const events: SanitizedVisitorEvent[] = [];
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Each event must be an object' };
    }
    const e = raw as Record<string, unknown>;
    if (!(VISITOR_EVENT_TYPES as readonly string[]).includes(e.type as string)) {
      return { ok: false, error: `Unsupported event type: ${String(e.type).slice(0, 40)}` };
    }
    const path = sanitizePath(e.path);
    // Page type is derived server-side from the sanitized path,
    // never trusted from the client (sup2232). The widget derives
    // it from the path alone (classifyBehaviorPath twin), so a
    // client value carries no extra information — but a valid-but-
    // wrong one (pre-dash1553 cached widget sending 'other' for
    // /السلة, or a tampered 'home' for /cart) was stored verbatim
    // and every read-side per-kind gate keys off the stored type:
    // commerce pages leaked into a booking/SaaS owner's totals,
    // top/entry/exit paths and dwell as own-page visits, while an
    // own page labelled 'cart' was gated out and the visitor lost.
    const pageType = classifyPageType(path);
    const event: SanitizedVisitorEvent = {
      type: e.type as VisitorEventType,
      path,
      pageType,
    };
    if ((PROACTIVE_TRIGGERS as readonly string[]).includes(e.trigger as string)) {
      event.trigger = e.trigger as ProactiveTrigger;
    }
    // Variant is allowlisted ('a' | 'b') and scoped to proactive events;
    // anything else a tampered client sends is dropped, never stored.
    if (
      event.type.startsWith('proactive_')
      && (PROACTIVE_VARIANTS as readonly string[]).includes(e.variant as string)
    ) {
      event.variant = e.variant as ProactiveVariant;
    }
    const dwell = dwellBucket(e.dwellMs);
    if (dwell) event.dwellBucket = dwell;
    const scroll = scrollBucket(e.scrollDepthPct);
    if (scroll) event.scrollBucket = scroll;
    // Source is a bucket name from the allowlist only — a raw referrer URL
    // or utm value sent by a tampered client is dropped, never stored.
    if ((VISITOR_SOURCES as readonly string[]).includes(e.source as string)) {
      event.source = e.source as VisitorSource;
    }
    const seq = sanitizeSeq(e.seq);
    if (seq !== undefined) event.seq = seq;
    const clientTs = sanitizeClientTs(e.ts, nowMs);
    if (clientTs !== undefined) event.clientTs = clientTs;
    events.push(event);
  }

  // One-way, tenant-scoped hash: the raw ephemeral key is never stored and
  // the same key hashes differently for different tenants.
  const sessionHash = createHash('sha256')
    .update(`${tenantId}:${input.sessionKey}`)
    .digest('hex')
    .slice(0, 32);
  return { ok: true, batch: { sessionHash, events } };
}

interface BehaviorDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

/** Structural slice of AsyncSqlDatabase (saas-core) this service
 *  needs, so the service stays free of a package import. */
export interface AsyncBehaviorDb {
  dialect?: string;
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<unknown>;
}

// Replay dedupe: the widget's seq is unique per event within a tab
// session (persisted in sessionStorage beside the session key), so
// the same session+type+seq arriving again is the same event — a
// double widget embed or a retried POST — never a second page view /
// add-to-cart / dwell exit. Events without seq (legacy clients)
// cannot be told apart from a genuine repeat and always record.
// The check-then-insert is not atomic, so two truly simultaneous
// copies can still both land; sequential replays cannot.
function dedupeSql(dialect: string | undefined): string {
  const jsonExpr = (field: string) =>
    dialect === 'postgres'
      ? `CAST(properties AS jsonb)->>'${field}'`
      : `json_extract(properties, '$.${field}')`;
  return `SELECT event, ${jsonExpr('seq')} AS seq FROM analytics_events
           WHERE tenant_id = ? AND event LIKE 'visitor_%'
             AND ${jsonExpr('sessionHash')} = ? AND ${jsonExpr('seq')} IS NOT NULL
           ORDER BY occurred_at DESC LIMIT 1000`;
}

function seenFromRows(rows: any[]): Set<string> {
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(`${String(row.event).replace(/^visitor_/, '')}:${Number(row.seq)}`);
  }
  return seen;
}

function freshEvents(
  batch: VisitorBehaviorBatch,
  seen: Set<string>,
): SanitizedVisitorEvent[] {
  const fresh: SanitizedVisitorEvent[] = [];
  for (const event of batch.events) {
    if (event.seq !== undefined) {
      const key = `${event.type}:${event.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    fresh.push(event);
  }
  return fresh;
}

function eventRowParams(
  tenantId: string,
  batch: VisitorBehaviorBatch,
  event: SanitizedVisitorEvent,
  occurredAt: string,
): unknown[] {
  return [
    randomUUID(),
    tenantId,
    `visitor_${event.type}`,
    JSON.stringify({ ...event, type: undefined, sessionHash: batch.sessionHash }),
    occurredAt,
  ];
}

export function recordVisitorEvents(
  db: BehaviorDb,
  tenantId: string,
  batch: VisitorBehaviorBatch,
  now: Date = new Date(),
): number {
  let seen = new Set<string>();
  if (batch.events.some((event) => event.seq !== undefined)) {
    try {
      const rows = db
        .prepare(dedupeSql(db.dialect))
        .all(tenantId, batch.sessionHash) as any[];
      seen = seenFromRows(rows);
    } catch {
      // Unreadable history (test doubles): record as before rather
      // than dropping real visitor events.
    }
  }
  const stmt = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const occurredAt = now.toISOString();
  let recorded = 0;
  for (const event of freshEvents(batch, seen)) {
    stmt.run(...eventRowParams(tenantId, batch, event, occurredAt));
    recorded += 1;
  }
  return recorded;
}

/**
 * Async-pool twin of recordVisitorEvents (lat0032): the ingest route
 * is the hottest visitor path in the product, and on the sync bridge
 * every batch froze the event loop for a dedupe scan plus up to 20
 * inserts. Same dedupe, same rows, same recorded count — but the
 * fresh events land in ONE multi-row INSERT (all-or-nothing, where
 * the sync loop could leave a partial batch behind on a mid-loop
 * failure). Dedupe-read failure still records, exactly like sync;
 * insert failure propagates to the handler's 500.
 */
export async function recordVisitorEventsAsync(
  asyncDb: AsyncBehaviorDb,
  tenantId: string,
  batch: VisitorBehaviorBatch,
  now: Date = new Date(),
): Promise<number> {
  let seen = new Set<string>();
  if (batch.events.some((event) => event.seq !== undefined)) {
    try {
      const rows = await asyncDb.query(
        dedupeSql(asyncDb.dialect),
        [tenantId, batch.sessionHash],
      );
      seen = seenFromRows(rows as any[]);
    } catch {
      // Unreadable history: record as before rather than dropping
      // real visitor events (sync twin behaviour).
    }
  }
  const fresh = freshEvents(batch, seen);
  if (fresh.length === 0) return 0;
  const occurredAt = now.toISOString();
  const values = fresh.map(() => '(?, ?, ?, ?, ?)').join(', ');
  const params = fresh.flatMap((event) =>
    eventRowParams(tenantId, batch, event, occurredAt));
  await asyncDb.run(
    `INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES ${values}`,
    params,
  );
  return fresh.length;
}

export interface VisitorFunnelStage {
  type: VisitorEventType;
  events: number;
  sessions: number;
  /**
   * Sessions at this stage as a percentage of page-view sessions.
   * These stages are NOT a sequential funnel: a session can open the
   * widget without a recorded page view, so the ratio can exceed the
   * page-view base — then it is null rather than a >100% "conversion".
   */
  conversionFromPageViewPct: number | null;
  basis: 'any_session';
}

export interface VisitorSourceStat {
  source: string;
  sessions: number;
  pageViews: number;
  /**
   * Share of page-view sessions from this source, 0-100, or null.
   * Null also when source buckets overlap (one session recorded
   * under two buckets), rather than shares summing past 100%.
   */
  sharePct: number | null;
}

export interface VisitorPathStat {
  path: string;
  pageType: string;
  sessions: number;
}

export interface VisitorDwellStat {
  bucket: string;
  exits: number;
  sessions: number;
  /** Share of measured page exits in this bucket, 0-100, or null. */
  sharePct: number | null;
}

/**
 * Commerce milestones for the sequential funnel, in display order.
 * A milestone counts when it happens after a page view in the same
 * session — skipping an earlier milestone does not erase it: a
 * quick-add from the home/search page never views a product page,
 * and buy-now goes straight to checkout, yet both are real
 * add-to-cart / checkout sessions the owner must see (the raw
 * stages and trend rows already counted them, so the funnel rows
 * disagreed with the same panel). A milestone before any page view
 * still does not count.
 */
export const SEQUENTIAL_FUNNEL_STAGES = [
  'page_view', 'product_view', 'add_to_cart', 'checkout_view',
] as const;

export interface SequentialFunnelStage {
  type: (typeof SEQUENTIAL_FUNNEL_STAGES)[number];
  /** Sessions reaching this milestone after a page view. */
  sessions: number;
  /**
   * Share of the previous milestone, 0-100, or null — null also
   * when this milestone has MORE sessions than the previous one
   * (quick-add/buy-now skips), rather than a >100% "conversion".
   */
  conversionFromPreviousPct: number | null;
  /** Share of sequential page-view sessions, 0-100, or null. */
  conversionFromFirstPct: number | null;
}

/**
 * Engagement funnel: page_view -> widget_open -> message_sent are true
 * in-order steps on the same hashed visitor session. Lead / booking /
 * purchase cannot be joined to that hashed session (by design — the
 * hash is one-way and carries no identity), so those stages are
 * recorded counts in the same window, labelled basis='recorded' with
 * no sequential conversion percentage. Purchase counts real orders
 * from the store order feed (services/order-feed) plus leads with
 * manually recorded revenue that no feed order already references.
 * A known booking/SaaS workspace gets no purchase stage at all —
 * "bought" is a store signal and must not leak across types.
 * Symmetrically a known store gets no booking stage: booking/demo
 * is an appointment signal, and the gate is server-side, not just
 * frontend hiding. An unknown kind keeps both stages so recorded
 * data rescues a tenant that skipped onboarding.
 */
export const ENGAGEMENT_SEQUENTIAL_STAGES = ['page_view', 'widget_open', 'message_sent'] as const;
export interface EngagementFunnelStage {
  type: 'page_view' | 'widget_open' | 'message_sent' | 'lead' | 'booking' | 'purchase';
  count: number;
  basis: 'sequential_session' | 'recorded';
  /** What the count actually counts — booking counts leads, purchase
   *  counts feed orders plus recorded-revenue leads. */
  unit: 'sessions' | 'leads' | 'leads_with_booking' | 'orders_and_recorded_sales';
  conversionFromPreviousPct: number | null;
  conversionFromFirstPct: number | null;
}
export interface EngagementFunnel {
  stages: EngagementFunnelStage[];
  /**
   * True when the bounded recorded-stage lead scan (newest 5000
   * leads created or updated in the window) cut leads off, so the
   * booking/purchase recorded counts are partial. The lead stage
   * itself is an exact COUNT(*) and is never partial. Order-feed
   * truncation is separate: orderFeed.truncated (dash0753 — the two
   * caps used to merge into this one boolean, so the owner could
   * not tell which count was partial, and no scanned/total shipped).
   */
  recordedTruncated: boolean;
  /** Leads actually scanned for the recorded booking/purchase counts. */
  recordedScannedLeads: number;
  /** Leads matching the scan predicate (created or updated in-window). */
  recordedTotalLeads: number;
  /**
   * True when the bounded sequential-event scan (newest 20,000
   * funnel-step events) actually cut events off, so the in-order
   * page-view/open/message counts are partial (hunt0953 — the flag
   * used to be rows >= cap, so exactly 20,000 flagged truncated
   * when nothing was cut, and no scanned/total shipped).
   */
  sequentialTruncated: boolean;
  /** Funnel-step events actually scanned for the sequential counts. */
  sequentialScannedEvents: number;
  /** Funnel-step events matching the exact scan predicate. */
  sequentialTotalEvents: number;
  note: string;
}

/** Commerce-only visitor signals: a store signal, gated server-side
 *  for known booking/SaaS kinds everywhere they could surface (raw
 *  stages, comparison, commerce paths) — not just frontend hiding.
 *  Store + unknown (recorded-data rescue) keep them. */
export const COMMERCE_EVENT_TYPES = [
  'product_view', 'cart_view', 'add_to_cart', 'checkout_view',
] as const;
export const COMMERCE_PAGE_TYPES = ['product', 'cart', 'checkout'] as const;

export interface FunnelComparison {
  /** Length of each compared window, in days. */
  days: number;
  current: { totalSessions: number; stages: { type: VisitorEventType; events: number; sessions: number }[] };
  previous: { totalSessions: number; stages: { type: VisitorEventType; events: number; sessions: number }[] };
  /** Per-stage session change vs the previous window; pct null when previous is 0. */
  stageDeltas: { type: VisitorEventType; sessionsDelta: number; sessionsDeltaPct: number | null }[];
  totalSessionsDelta: number;
  totalSessionsDeltaPct: number | null;
}

export interface ProactiveVariantStat {
  variant: ProactiveVariant | 'unassigned';
  shown: number;
  clicked: number;
  dismissed: number;
  clickRatePct: number | null;
  dismissRatePct: number | null;
}

export interface VisitorFunnelSummary {
  days: number;
  /** Distinct hashed sessions with any visitor event in the window. */
  totalSessions: number;
  /** Raw per-type stage counts. Commerce types (product/cart/
   *  checkout) are omitted entirely for a known booking/SaaS kind. */
  stages: VisitorFunnelStage[];
  /**
   * Commerce milestones after a page view (quick-add / buy-now
   * skips still count). Empty for a known booking/SaaS workspace — product/cart/
   * checkout is a store signal and must not leak across types even
   * when a stray /shop page recorded commerce events there. A store
   * and an unknown kind (recorded-data rescue) get the full funnel.
   */
  sequentialFunnel: SequentialFunnelStage[];
  /**
   * True when the bounded sequential-event scan (newest 20,000
   * funnel-step events) actually cut events off (total > scanned,
   * hunt0953); the sequential/engagement step counts may
   * undercount. Exactly at the cap nothing was cut, so no flag.
   */
  sequentialTruncated: boolean;
  /** Funnel-step events actually scanned for the sequential counts. */
  sequentialScannedEvents: number;
  /** Funnel-step events matching the exact scan predicate. */
  sequentialTotalEvents: number;
  /**
   * True when the bounded journey scan (newest 20,000
   * page_view/page_exit events) actually cut events off
   * (total > scanned, hunt0953); entry/exit/journey counts may
   * undercount. A session spanning the cut is left out of those
   * counts entirely rather than shown from its first scanned
   * view (hunt0753), so no mid-journey page reads as a landing
   * page. Exactly at the cap nothing was cut, so no flag.
   */
  journeysTruncated: boolean;
  /** Page view/exit events actually scanned for entry/exit/journeys. */
  journeysScannedEvents: number;
  /** Page view/exit events matching the exact scan predicate. */
  journeysTotalEvents: number;
  engagementFunnel: EngagementFunnel;
  /**
   * Store order-feed aggregate for the window, or null for a known
   * booking/SaaS workspace (no bought row, no order feed — the store
   * signal does not leak across types).
   */
  orderFeed: (Omit<OrderFeedSummary, 'leadIds'> & { businessKind: BusinessKind }) | null;
  /** Previous equal-length window comparison, when requested.
   *  Commerce stage types are omitted for known booking/SaaS kinds,
   *  in both windows and the deltas. */
  comparison?: FunnelComparison;
  /** Most-viewed paths; commerce page types (product/cart/checkout)
   *  are omitted for known booking/SaaS kinds, as they are from
   *  entryPages/exitPages/topJourneys. */
  topPaths: { path: string; pageType: string; views: number; sessions: number }[];
  /**
   * True when the bounded topPaths aggregate (1,000 most-viewed
   * raw path/page-type groups, before redaction merging) actually
   * cut groups off (total > scanned, sup1032); a page split
   * across many address variants may show fewer views than it
   * really got or miss the ranking. Exactly at the cap nothing
   * was cut, so no flag. The top-10 cut itself is presentation,
   * disclosed via topPathsTotal (dash0953), not scan truncation.
   */
  topPathsTruncated: boolean;
  /** Raw path/page-type groups actually scanned for topPaths. */
  topPathsScannedGroups: number;
  /** Raw path/page-type groups matching the exact aggregate
   *  predicate, commerce gate included. */
  topPathsTotalGroups: number;
  /** Where sessions came from (source bucket on page_view). */
  sources: VisitorSourceStat[];
  /**
   * True when the bounded source aggregate (20 most-visited raw
   * source groups) actually cut groups off (total > scanned,
   * sup0832-dash); shown shares are of all page-view sessions, so
   * past the cap they silently summed below 100% under a "where
   * visitors came from" heading. Exactly at the cap nothing was
   * cut, so no flag.
   */
  sourcesTruncated: boolean;
  /** Raw source groups actually scanned for sources. */
  sourcesScannedGroups: number;
  /** Raw source groups matching the exact aggregate predicate,
   *  own-signal gate included. */
  sourcesTotalGroups: number;
  /** Distinct most-viewed pages after redaction merging and the
   *  per-kind commerce gate, before the top-10 presentation cut
   *  (dash0953) — so the panel can say "top 5 of M" instead of a
   *  heading that reads as every page. When topPathsTruncated the
   *  scan itself was bounded and the truncation note names that. */
  topPathsTotal: number;
  /** First page viewed per session (top 10 shipped). */
  entryPages: VisitorPathStat[];
  /** Distinct entry pages after the commerce gate, before the
   *  top-10 cut (dash0953); gated pages count in neither. */
  entryPagesTotal: number;
  /** Last page before leaving per session: the final page_exit
   *  with no later page view after it in the same session. */
  exitPages: VisitorPathStat[];
  /** Distinct exit pages after the commerce gate, before the
   *  top-10 cut (dash0953); gated pages count in neither. */
  exitPagesTotal: number;
  /** Dwell distribution across measured page exits; commerce page
   *  exits are excluded for known booking/SaaS kinds. */
  dwellBuckets: VisitorDwellStat[];
  /** Most common ordered page journeys, by session. A return to
   *  an already-seen page (widget de-dupes its page_view) still
   *  appears as a leg, evidenced by that page's sequenced exit.
   *  A gated commerce step (known booking/SaaS) reads as '…' so
   *  no direct transition is fabricated and no commerce path is
   *  named. */
  topJourneys: { journey: string; sessions: number }[];
  /** Distinct journeys after the commerce gate, before the top-8
   *  cut (dash0953); a gated step never adds to the count. */
  topJourneysTotal: number;
  proactive: {
    shown: number;
    clicked: number;
    dismissed: number;
    /**
     * Opened/dismissed as a share of shown, 0-100, or null. Null
     * also when opened/dismissed exceed shown in-window (prompt
     * shown before the window, acted on inside it), rather than a
     * capped 100% — the same refusal the raw stages, sequential
     * funnel and source shares already apply (dash1953).
     */
    clickRatePct: number | null;
    dismissRatePct: number | null;
    /**
     * Distinct hashed sessions behind the event counts above
     * (dash2053): shown/clicked/dismissed are prompt events, so a
     * visitor shown the prompt on three pages counted three times
     * under a "Visitors who…" label. Visitor rates divide by
     * shownSessions and refuse (null) past it, same as event rates.
     */
    shownSessions: number;
    clickedSessions: number;
    dismissedSessions: number;
    clickVisitorRatePct: number | null;
    dismissVisitorRatePct: number | null;
    /** Per-variant playbook results ('unassigned' = pre-A/B events). */
    variants: ProactiveVariantStat[];
    /**
     * Variant with the higher click rate, named only once both variants
     * reach PROACTIVE_AB_MIN_SHOWN shown prompts; otherwise null, so a
     * handful of clicks is never presented as a winner.
     */
    leadingVariant: ProactiveVariant | null;
    minShownForLeader: number;
  };
  /** Distinct visitor sessions + page views per calendar day in the
   *  owner's timezone (UTC when none/invalid), oldest first,
   *  zero-filled for every local date the rolling window touches —
   *  the first a partial day from `since` (visitors chart, dash2153). */
  dailySessions: { date: string; sessions: number; pageViews: number }[];
  privacyNote: string;
}

/** Cap for the journey and sequential event scans (hunt0953). */
const VISITOR_EVENT_SCAN_LIMIT = 20_000;

export const FUNNEL_PRIVACY_NOTE =
  'Aggregate only: coarse page types, sanitized paths and source buckets with hashed ephemeral sessions. No names, contacts, referrer URLs, fingerprints, replay, or per-visitor records.';

/**
 * Commerce page slugs, mirroring the checkout/cart/product segment
 * lists in classifyPageType above (keep in step). Read-side gates
 * derive commerce-ness from the stored PATH, never the stored
 * pageType (dash0353): sup2232 fixed ingest classification, but
 * rows stored before it — a pre-dash1553 cached widget labelling
 * /السلة 'other', a tampered client labelling /cart 'home' or
 * /services 'cart' — stay in analytics_events for the whole
 * dashboard window, and gates keyed off the stored pageType kept
 * leaking commerce visits into a clinic/SaaS owner's totals,
 * top/entry/exit pages, journeys, dwell, sources and daily chart
 * (and gating out a real own page labelled 'cart') until they aged
 * out. The path is the only source of page type the widget ever
 * had, so deriving from it loses nothing. Segment-bounded LIKE on
 * a separator-normalized path (parameter tails ; ? # & = and their
 * percent-encoded forms become segment breaks, exactly as
 * sanitizePath cuts them; %2F does not, matching its segment-wise
 * decode), portable across SQLite/Postgres. Non-ASCII slugs also
 * match percent-encoded, decomposed and SQLite-LOWER-resistant
 * uppercase forms, as classifyPageType decodes + NFC + lowercases.
 * A row with no stored path cannot be proven commerce and stays.
 */
const COMMERCE_PATH_SLUGS = [
  'checkout', 'check-out', 'kasse', 'commande', 'afrekenen',
  'finalizar-compra', 'cassa', 'zamowienie', 'zamówienie', 'إتمام-الشراء',
  'cart', 'basket', 'bag', 'warenkorb', 'panier', 'winkelwagen',
  'winkelmand', 'carrito', 'carrello', 'carrinho', 'koszyk', 'السلة',
  'product', 'products', 'item', 'shop', 'store', 'collection',
  'collections', 'produkt', 'produkte', 'produit', 'produits',
  'producto', 'productos', 'prodotto', 'prodotti', 'produto',
  'produtos', 'منتج',
] as const;

function commercePathSql(pathExpr: string): string {
  let normalized = `LOWER(COALESCE(${pathExpr}, ''))`;
  for (const sep of ['%3f', '%23', '%3b', '%26', '%3d', ';', '?', '#', '&', '=']) {
    normalized = `replace(${normalized}, '${sep}', '/')`;
  }
  normalized = `('/' || ${normalized} || '/')`;
  const variants = new Set<string>();
  for (const slug of COMMERCE_PATH_SLUGS) {
    variants.add(slug);
    if (/[^\x00-\x7F]/.test(slug)) {
      variants.add(encodeURIComponent(slug).toLowerCase());
      variants.add(slug.normalize('NFD'));
      // SQLite LOWER() folds ASCII only, so an uppercase stored
      // slug reaches the LIKE as zamÓwienie, not zamówienie.
      variants.add([...slug].map(
        (c) => (/[A-Za-z]/.test(c) ? c.toLowerCase() : c.toUpperCase()),
      ).join(''));
    }
  }
  const likes = [...variants].map(
    (slug) => `${normalized} LIKE '%/${slug.replace(/%/g, '\\%')}/%' ESCAPE '\\'`,
  );
  return `(${likes.join(' OR ')})`;
}

/** Calendar date (yyyy-mm-dd) an instant falls on in `tz`. */
function localDateInTimezone(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** yyyy-mm-dd plus whole days (calendar arithmetic, DST-free). */
function addCalendarDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function getVisitorFunnelSummary(
  db: BehaviorDb,
  tenantId: string,
  days = 30,
  now: Date = new Date(),
  options: { compare?: boolean; timezone?: string } = {},
): VisitorFunnelSummary {
  const windowDays = Math.max(1, Math.min(90, Math.floor(days) || 30));
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const jsonExpr = (field: string) =>
    db.dialect === 'postgres'
      ? `CAST(properties AS jsonb)->>'${field}'`
      : `json_extract(properties, '$.${field}')`;
  const sessionExpr = jsonExpr('sessionHash');
  const pathExpr = jsonExpr('path');
  const pageTypeExpr = jsonExpr('pageType');
  const sourceExpr = jsonExpr('source');
  const dwellExpr = jsonExpr('dwellBucket');
  const seqExpr = jsonExpr('seq');

  // Per-type gating, resolved server-side from the saved business
  // type up front so every surface below (raw stages, comparison,
  // paths, sequential/engagement funnels, order feed) applies the
  // same gate: a known booking/SaaS workspace never receives store
  // signals even if a client renders whatever the API returns.
  // Unknown kind keeps them (recorded-data rescue for a tenant that
  // skipped onboarding).
  const businessKind = resolveTenantBusinessKind(db, tenantId);
  const mayRecordOrders = kindMayRecordOrders(businessKind);
  // The same gate for aggregate totals (dash1632): commerce-typed
  // events and page views/exits on commerce pages are store signals,
  // so for a known booking/SaaS kind they must not inflate
  // totalSessions, the page_view stage, the source mix, the daily
  // visitors chart or the engagement page_view step — the owner
  // would see visitors no visible surface can explain, and every
  // conversion percentage would divide by commerce page views.
  // Neutral signals (widget_open, message_sent, proactive) count on
  // any page, as they do in the engagement funnel — their own rows
  // explain them. The trigger signals are not neutral on a commerce
  // page (sup1232): hesitation fires only where a buying decision
  // happens (product/cart/checkout/pricing) and exit_intent on the
  // current page, and neither has a panel row, so a commerce-only
  // session that hesitated on a stray /shop page still inflated
  // totalSessions/daily/comparison while every page surface read
  // zero. On the tenant's own pages (pricing, services) both stay.
  // Commerce-ness derives from the stored path (dash0353), so a
  // legacy row's wrong stored pageType neither leaks a commerce
  // page nor gates out an own page; a row with no path stays.
  const commercePath = commercePathSql(pathExpr);
  const ownSignalFilter = mayRecordOrders
    ? ''
    : `AND event NOT IN ('visitor_product_view', 'visitor_cart_view', 'visitor_add_to_cart', 'visitor_checkout_view')
       AND NOT (event IN ('visitor_page_view', 'visitor_page_exit', 'visitor_hesitation', 'visitor_exit_intent')
         AND ${commercePath})`;

  const stageCounts = (from: string, to?: string) => {
    const rows = db
      .prepare(
        `SELECT event, COUNT(*) AS events, COUNT(DISTINCT ${sessionExpr}) AS sessions
         FROM analytics_events
         WHERE tenant_id = ? AND event LIKE 'visitor_%' AND occurred_at >= ?
           ${to ? 'AND occurred_at < ?' : ''} ${ownSignalFilter}
         GROUP BY event`,
      )
      .all(...(to ? [tenantId, from, to] : [tenantId, from])) as any[];
    const map = new Map<string, { events: number; sessions: number }>();
    for (const row of rows) {
      map.set(String(row.event).replace(/^visitor_/, ''), {
        events: Number(row.events) || 0,
        sessions: Number(row.sessions) || 0,
      });
    }
    const total = db
      .prepare(
        `SELECT COUNT(DISTINCT ${sessionExpr}) AS sessions
         FROM analytics_events
         WHERE tenant_id = ? AND event LIKE 'visitor_%' AND occurred_at >= ?
           ${to ? 'AND occurred_at < ?' : ''} ${ownSignalFilter}`,
      )
      .get(...(to ? [tenantId, from, to] : [tenantId, from])) as any;
    return { byType: map, totalSessions: Number(total?.sessions) || 0 };
  };
  const visibleEventTypes = VISITOR_EVENT_TYPES.filter(
    (type) => mayRecordOrders
      || !(COMMERCE_EVENT_TYPES as readonly string[]).includes(type),
  );
  const isCommercePath = (pageType: string) =>
    !mayRecordOrders
    && (COMMERCE_PAGE_TYPES as readonly string[]).includes(pageType);

  const currentWindow = stageCounts(since);
  const byType = currentWindow.byType;
  const pageViewSessions = byType.get('page_view')?.sessions || 0;
  const stages: VisitorFunnelStage[] = visibleEventTypes.map((type) => {
    const counts = byType.get(type) || { events: 0, sessions: 0 };
    return {
      type,
      events: counts.events,
      sessions: counts.sessions,
      conversionFromPageViewPct:
        pageViewSessions > 0 && counts.sessions <= pageViewSessions
          ? Math.round((counts.sessions / pageViewSessions) * 1000) / 10
          : null,
      basis: 'any_session' as const,
    };
  });

  // Commerce paths are a store signal, gated in the SQL before the
  // LIMIT (dash1832): filtering a top-50 window afterwards let many
  // stray commerce paths crowd a clinic/SaaS tenant's own pages out
  // of the list entirely, so the owner saw visits (dash1632 totals)
  // with a short/empty top-pages list and no truncation flag. The
  // LIMIT now applies to the tenant's own pages. The gate derives
  // commerce-ness from the stored path (dash0353), so a legacy
  // row's wrong stored pageType cannot leak or crowd out either.
  // Read-side redaction (fe0353): rows stored before the widget/
  // ingest path fixes (fe2232/fe0032/fe0232) still hold raw
  // credential/parameter-token/email paths, and returning them
  // verbatim kept surfacing live tokens in the owner dashboard for
  // the whole window. Re-apply sanitizePath to every stored path
  // surfaced here and in the journey rows below. Token variants are
  // one raw group each, so fetch wide and merge rows that redact to
  // the same page before the top-10 cut — merging after a LIMIT 10
  // let distinct pre-fix tokens crowd the tenant's own pages out.
  // Merged sessions are the distinct union across variants
  // (dash0753-dec29): summing per-variant distinct counts counted
  // one visitor twice when their views merged from two raw groups
  // (two reset/magic links in one session, or /services stored
  // under two pageTypes across a widget update) — "2 views ·
  // 2 visits" for a single visit, past totalSessions itself. The
  // aggregate ships each group's distinct session hashes (server-
  // side only, never in the payload) so the merge can union them;
  // hashes are hex, so the comma join cannot split one.
  // The LIMIT 1000 bounds raw groups before that merge, so past
  // 1,000 distinct groups a variant-split page can undercount or
  // miss the ranking with no sign anything was cut (sup1032, the
  // dash0753/sup0832/hunt0953 class in aggregate shape). Count
  // the exact grouped predicate — commerce gate included, so a
  // booking/SaaS tenant's gated pages are in neither scanned nor
  // total — and flag truncated only when total > scanned.
  const topPathsGate = mayRecordOrders
    ? ''
    : `AND NOT ${commercePath}`;
  const topPathsTotalGroups = Number((db
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT 1 FROM analytics_events
         WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ?
           ${topPathsGate}
         GROUP BY ${pathExpr}, ${pageTypeExpr}
       ) AS top_path_groups`,
    )
    .get(tenantId, since) as any)?.c) || 0;
  const sessionListExpr = db.dialect === 'postgres'
    ? `string_agg(DISTINCT ${sessionExpr}, ',')`
    : `group_concat(DISTINCT ${sessionExpr})`;
  const topPathsRows = db
    .prepare(
      `SELECT ${pathExpr} AS path, ${pageTypeExpr} AS page_type, COUNT(*) AS views,
              ${sessionListExpr} AS session_list
       FROM analytics_events
       WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ?
         ${topPathsGate}
       GROUP BY path, page_type
       ORDER BY views DESC, path ASC
       LIMIT 1000`,
    )
    .all(tenantId, since) as any[];
  const topPathsScannedGroups = topPathsRows.length;
  const topPathsTruncated = topPathsTotalGroups > topPathsScannedGroups;
  const topPathsByPage = new Map<string, { path: string; pageType: string; views: number; sessionSet: Set<string> }>();
  for (const row of topPathsRows) {
    const path = sanitizePath(row.path);
    // dash0353: type derives from the sanitized path, so legacy
    // rows stored with a wrong pageType merge into their real page
    // instead of splitting /services into a phantom 'cart' row.
    const pageType = classifyPageType(path);
    const key = `${path}\n${pageType}`;
    const entry = topPathsByPage.get(key)
      || { path, pageType, views: 0, sessionSet: new Set<string>() };
    entry.views += Number(row.views) || 0;
    // A null list means every view in the group was hashless
    // (legacy row) — views count, no visit is invented. An empty
    // string is one stored empty hash, which COUNT(DISTINCT)
    // counted as a session before; keep that reading.
    if (typeof row.session_list === 'string') {
      for (const hash of row.session_list.split(',')) entry.sessionSet.add(hash);
    }
    topPathsByPage.set(key, entry);
  }
  const topPathsTotal = topPathsByPage.size;
  const topPaths = [...topPathsByPage.values()]
    .map(({ sessionSet, ...page }) => ({ ...page, sessions: sessionSet.size }))
    .sort((a, b) => b.views - a.views || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, 10);

  const totalSessions = currentWindow.totalSessions;

  // Source mix from page_view buckets; pre-source events read as
  // 'unknown'. A session can still land in two buckets — a legacy
  // pre-source view beside a later sourced view in the same hashed
  // session, or a stored source key lost mid-session re-deriving a
  // second bucket — and per-bucket distinct sessions then sum past
  // the distinct page-view sessions, so shares divided by that
  // denominator summed past 100% under a "where they came from"
  // heading that reads as a partition (dash0432: two visitors
  // showed google/instagram/unknown at 50% each). Counts stay
  // exact; when buckets overlap the share is null, the same
  // honesty rule the funnel stages use instead of a >100%
  // conversion. Overlap is measured over every bucket, not just
  // the LIMIT 20 shown, so a legacy crowd of stored source strings
  // cannot hide it. The LIMIT 20 itself bounds raw source groups,
  // so past 20 stored strings the shown shares (each divided by
  // ALL page-view sessions) silently summed below 100% with no
  // sign anything was cut (sup0832-dash, the sup1032 class).
  // Count the exact grouped predicate — own-signal gate included,
  // so a booking/SaaS tenant's gated commerce page views are in
  // neither scanned nor total — and flag truncated only when
  // total > scanned.
  const sourcesTotalGroups = Number((db
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT 1 FROM analytics_events
         WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ?
           ${ownSignalFilter}
         GROUP BY COALESCE(${sourceExpr}, 'unknown')
       ) AS source_groups`,
    )
    .get(tenantId, since) as any)?.c) || 0;
  const sourceRows = db
    .prepare(
      `SELECT COALESCE(${sourceExpr}, 'unknown') AS source, COUNT(*) AS page_views,
              COUNT(DISTINCT ${sessionExpr}) AS sessions
       FROM analytics_events
       WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ? ${ownSignalFilter}
       GROUP BY source
       ORDER BY sessions DESC, page_views DESC, source ASC
       LIMIT 20`,
    )
    .all(tenantId, since) as any[];
  const sourcesScannedGroups = sourceRows.length;
  const sourcesTruncated = sourcesTotalGroups > sourcesScannedGroups;
  const attributedSourceSessions = Number((db
    .prepare(
      `SELECT COALESCE(SUM(sessions), 0) AS attributed FROM (
         SELECT COUNT(DISTINCT ${sessionExpr}) AS sessions
         FROM analytics_events
         WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ? ${ownSignalFilter}
         GROUP BY COALESCE(${sourceExpr}, 'unknown')
       ) AS source_groups`,
    )
    .get(tenantId, since) as any)?.attributed) || 0;
  const sourcesOverlap = attributedSourceSessions > pageViewSessions;
  const sources = sourceRows.map((row) => {
    const sessions = Number(row.sessions) || 0;
    return {
      source: String(row.source || 'unknown'),
      sessions,
      pageViews: Number(row.page_views) || 0,
      sharePct:
        pageViewSessions > 0 && !sourcesOverlap
          ? Math.round((sessions / pageViewSessions) * 1000) / 10
          : null,
    };
  });

  // Dwell distribution across page exits (legacy hesitation/exit_intent
  // dwell is a different signal and stays out of this distribution).
  // Commerce page exits are a store signal: for a known booking/SaaS
  // kind, time stayed on a stray product/cart/checkout page must not
  // enter the tenant's time-stayed mix (same gate as topPaths/entry/
  // exit). Commerce-ness derives from the stored path (dash0353);
  // an exit with no stored path cannot be proven commerce and stays.
  const dwellRows = db
    .prepare(
      `SELECT ${dwellExpr} AS bucket, COUNT(*) AS exits,
              COUNT(DISTINCT ${sessionExpr}) AS sessions
       FROM analytics_events
       WHERE tenant_id = ? AND event = 'visitor_page_exit' AND occurred_at >= ?
         AND ${dwellExpr} IS NOT NULL
         ${mayRecordOrders ? '' : `AND NOT ${commercePath}`}
       GROUP BY bucket`,
    )
    .all(tenantId, since) as any[];
  const dwellByBucket = new Map<string, { exits: number; sessions: number }>();
  let totalExits = 0;
  for (const row of dwellRows) {
    const exits = Number(row.exits) || 0;
    totalExits += exits;
    dwellByBucket.set(String(row.bucket), { exits, sessions: Number(row.sessions) || 0 });
  }
  const dwellBuckets: VisitorDwellStat[] = DWELL_BUCKETS.map((bucket) => {
    const counts = dwellByBucket.get(bucket) || { exits: 0, sessions: 0 };
    return {
      bucket,
      exits: counts.exits,
      sessions: counts.sessions,
      sharePct: totalExits > 0 ? Math.round((counts.exits / totalExits) * 1000) / 10 : null,
    };
  });

  // Entry / exit / journey need per-session ordering. Client seq is the
  // primary key (batches can land out of order); occurred_at breaks ties
  // for legacy events without seq. Bounded scan of the newest rows keeps
  // this aggregate cheap on either dialect without window functions.
  // Total over the exact scan predicate, so scanned/total is
  // honest and exactly-at-cap is not flagged truncated when
  // nothing was cut (hunt0953, the dash0753/sup0832 class). The
  // journey scan carries no own-signal gate — commerce legs are
  // marked '…' below — so the count carries none either.
  const journeysTotalEvents = Number((db
    .prepare(
      `SELECT COUNT(*) AS c FROM analytics_events
       WHERE tenant_id = ? AND event IN ('visitor_page_view', 'visitor_page_exit')
         AND occurred_at >= ?`,
    )
    .get(tenantId, since) as any)?.c) || 0;
  const journeyRows = db
    .prepare(
      `SELECT id, event, occurred_at, ${sessionExpr} AS session, ${pathExpr} AS path,
              ${pageTypeExpr} AS page_type, ${seqExpr} AS seq
       FROM analytics_events
       WHERE tenant_id = ? AND event IN ('visitor_page_view', 'visitor_page_exit')
         AND occurred_at >= ?
       ORDER BY occurred_at DESC, id DESC
       LIMIT ${VISITOR_EVENT_SCAN_LIMIT}`,
    )
    .all(tenantId, since) as any[];
  const journeysScannedEvents = journeyRows.length;
  const journeysTruncated = journeysTotalEvents > journeysScannedEvents;
  // Partial sessions (hunt0753): the scan keeps the newest events,
  // so a session that started before the cut and continued after
  // it would enter entry/journeys from its first SCANNED view — a
  // mid-journey page presented as the landing page and a truncated
  // journey presented as the whole journey, which the hunt0953
  // "counts may be lower" note does not cover. Identify scanned
  // sessions that also have an unscanned in-window view/exit and
  // leave them out of entry/exit/journeys entirely: counts read
  // lower, as the note says, but nothing is fabricated. The id
  // tie-break above makes the cut a deterministic (occurred_at,
  // id) boundary, so an unscanned event sharing the boundary
  // timestamp still marks its session partial. The EXISTS keeps
  // the result to scanned sessions only, however large the
  // unscanned tail is.
  const partialJourneySessions = new Set<string>();
  if (journeysTruncated && journeyRows.length > 0) {
    const boundary = journeyRows[journeyRows.length - 1];
    const boundaryAt = String(boundary.occurred_at || '');
    const boundaryId = String(boundary.id || '');
    const sessionExprE = sessionExpr.replace('properties', 'e.properties');
    const partialRows = db
      .prepare(
        `SELECT DISTINCT ${sessionExprE} AS session
         FROM analytics_events e
         WHERE e.tenant_id = ? AND e.event IN ('visitor_page_view', 'visitor_page_exit')
           AND e.occurred_at >= ?
           AND (e.occurred_at < ? OR (e.occurred_at = ? AND e.id < ?))
           AND EXISTS (
             SELECT 1 FROM (
               SELECT ${sessionExpr} AS session FROM analytics_events
               WHERE tenant_id = ? AND event IN ('visitor_page_view', 'visitor_page_exit')
                 AND occurred_at >= ?
               ORDER BY occurred_at DESC, id DESC
               LIMIT ${VISITOR_EVENT_SCAN_LIMIT}
             ) AS scanned
             WHERE scanned.session = ${sessionExprE}
           )`,
      )
      .all(tenantId, since, boundaryAt, boundaryAt, boundaryId, tenantId, since) as any[];
    for (const row of partialRows) {
      const session = String(row.session || '');
      if (session) partialJourneySessions.add(session);
    }
  }
  interface JourneyStep { path: string; pageType: string; seq: number; at: string }
  const viewsBySession = new Map<string, JourneyStep[]>();
  const exitsBySession = new Map<string, JourneyStep[]>();
  for (const row of journeyRows) {
    const session = String(row.session || '');
    if (!session || partialJourneySessions.has(session)) continue;
    const seqNum = Number(row.seq);
    const step: JourneyStep = {
      // fe0353: entry/exit/journey legs get the same read-side
      // redaction as topPaths — a pre-fix stored token path must
      // not surface here either. Sanitizing both views and exits
      // keeps return-leg matching on the redacted page identity.
      path: sanitizePath(row.path),
      // dash0353: gate/mask from the path-derived type, not the
      // stored pageType a legacy row may carry wrong.
      pageType: classifyPageType(sanitizePath(row.path)),
      seq: Number.isFinite(seqNum) && seqNum > 0 ? seqNum : Number.MAX_SAFE_INTEGER,
      at: String(row.occurred_at || ''),
    };
    const map = row.event === 'visitor_page_exit' ? exitsBySession : viewsBySession;
    const list = map.get(session) || [];
    list.push(step);
    map.set(session, list);
  }
  const byOrder = (a: JourneyStep, b: JourneyStep) =>
    a.seq - b.seq || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  // dash0953: total is the distinct count after the caller's
  // commerce gate, before the top-10 presentation cut, so the
  // panel's "top N of M" never counts a gated page.
  const countPaths = (picks: JourneyStep[]): { rows: VisitorPathStat[]; total: number } => {
    const counts = new Map<string, VisitorPathStat>();
    for (const step of picks) {
      const key = `${step.path}\n${step.pageType}`;
      const entry = counts.get(key) || { path: step.path, pageType: step.pageType, sessions: 0 };
      entry.sessions += 1;
      counts.set(key, entry);
    }
    return {
      rows: [...counts.values()]
        .sort((a, b) => b.sessions - a.sessions || (a.path < b.path ? -1 : 1))
        .slice(0, 10),
      total: counts.size,
    };
  };
  const ownSteps = (steps: JourneyStep[]) =>
    steps.filter((step) => !isCommercePath(step.pageType));
  // "First page they landed on" must mean landed: pick the first
  // view overall, then gate it. Gating first promoted the next page
  // into a landing page it never was (a clinic session that landed
  // on a stray /shop page was reported as landing on /services).
  // A gated landing page contributes no entry — it neither leaks
  // nor promotes its successor. Symmetric with exitPages below.
  const { rows: entryPages, total: entryPagesTotal } = countPaths(
    [...viewsBySession.values()]
      .map((steps) => [...steps].sort(byOrder)[0])
      .filter((step) => step && !isCommercePath(step.pageType)),
  );
  // "Last page before leaving" must mean leaving: the widget emits
  // page_exit on every SPA route change and tab hide, so the last
  // exit of a session that then viewed another page is a page the
  // visitor moved FROM, not the page they left the site from (a
  // session still on /pricing was reported as leaving from home).
  // An exit counts only when no later page view in the same
  // session follows it. The comparison runs against ALL views —
  // including commerce pages gated out of the list itself — so a
  // clinic session that moved on to a stray /shop page neither
  // reports its previous page as an exit nor leaks the shop page.
  // Hide/show dwell segments and an SPA return to an already-seen
  // path (widget de-dupes that page_view) still count: their final
  // exit has no later view after it. Legacy events without seq
  // share one order key, so an exit at the same key as the last
  // view still counts, as it did before.
  // The gated page itself needs no view to suppress (dash0832):
  // on a revisit the widget de-dupes its page_view, so a clinic
  // session that returned to a stray /shop page and left from
  // there carries only the gated page_exit after its own exit —
  // checking views alone promoted /services into the leaving page.
  // A gated exit strictly later than the own candidate suppresses
  // it, exactly like a gated view; an equal order key (legacy
  // no-seq tie) keeps the previous behaviour.
  const { rows: exitPages, total: exitPagesTotal } = countPaths(
    [...exitsBySession.entries()]
      .map(([session, steps]) => {
        const views = [...(viewsBySession.get(session) || [])].sort(byOrder);
        const lastView = views[views.length - 1];
        const sorted = [...steps].sort(byOrder);
        const own = ownSteps(sorted)
          .filter((step) => !lastView || byOrder(step, lastView) >= 0);
        const candidate = own[own.length - 1];
        if (!candidate) return undefined;
        const leftFromGatedPage = sorted.some(
          (step) => isCommercePath(step.pageType) && byOrder(step, candidate) > 0,
        );
        return leftFromGatedPage ? undefined : candidate;
      })
      .filter((step): step is JourneyStep => Boolean(step)),
  );
  const journeyCounts = new Map<string, number>();
  for (const [session, steps] of viewsBySession.entries()) {
    // A gated commerce step is marked '…', never silently joined
    // over: dropping it fabricated a direct transition that never
    // happened (home -> stray /shop -> /pricing read as
    // home -> /pricing) and promoted the next page into a landing
    // page — the same promotion entryPages above refuses. The marker
    // names no commerce path, so nothing leaks; store/unknown kinds
    // gate nothing and keep the full journey.
    // Return legs (dash1032): the widget de-dupes page_view per
    // path within a tab session, so a visitor who returns to a
    // page they already saw emits only its page_exit — reading
    // views alone ended the journey on the previous page while
    // exitPages above reported the return page, and the panel
    // contradicted itself on page from/to. A sequenced exit for
    // a page this session already viewed is evidence of that
    // return leg and joins the journey in seq order (consecutive
    // duplicates collapse, so hide/show dwell segments add no
    // leg). An exit for a never-viewed page invents no leg, and
    // a legacy no-seq exit shares one order key with every view,
    // so it cannot be ordered into a return leg either.
    const viewedPaths = new Set(steps.map((step) => step.path));
    const returnLegs = (exitsBySession.get(session) || []).filter(
      (step) => step.seq !== Number.MAX_SAFE_INTEGER && viewedPaths.has(step.path),
    );
    const legs: string[] = [];
    for (const step of [...steps, ...returnLegs].sort(byOrder)) {
      const leg = isCommercePath(step.pageType) ? '…' : step.path;
      if (legs[legs.length - 1] !== leg) legs.push(leg);
    }
    // Cap at 8 legs without inventing an ending (dash0232): a
    // plain slice(0, 8) showed a longer journey ending on its 8th
    // page while exitPages reported the real final page, and
    // sessions sharing the first 8 pages but leaving from
    // different pages merged into one journey neither took. Keep
    // the landing and leaving legs and mark the omitted middle
    // with the same '…' as a gated step.
    const collapsed = (legs.length > 8
      ? [...legs.slice(0, 6), '…', legs[legs.length - 1]]
      : legs
    ).filter((leg, i, all) => leg !== '…' || all[i - 1] !== '…');
    if (!collapsed.some((leg) => leg !== '…')) continue;
    const journey = collapsed.join(' → ');
    journeyCounts.set(journey, (journeyCounts.get(journey) || 0) + 1);
  }
  const topJourneysTotal = journeyCounts.size;
  const topJourneys = [...journeyCounts.entries()]
    .map(([journey, sessions]) => ({ journey, sessions }))
    .sort((a, b) => b.sessions - a.sessions || (a.journey < b.journey ? -1 : 1))
    .slice(0, 8);

  // Sequential funnel: a commerce milestone counts when it fires
  // after a page view in the same session (client seq first,
  // occurred_at breaks ties). Skipping an earlier milestone —
  // quick-add with no product page, buy-now straight to checkout —
  // does not erase the milestone; one fired before any page view
  // does not count. The engagement funnel below stays strict
  // in-order (visit -> open -> message).
  const seqStageTypes = [...new Set([...SEQUENTIAL_FUNNEL_STAGES, ...ENGAGEMENT_SEQUENTIAL_STAGES])];
  // Total over the exact scan predicate — own-signal gate included,
  // so a booking/SaaS tenant's gated commerce steps are in neither
  // scanned nor total (hunt0953, the dash0753/sup0832 class).
  const sequentialTotalEvents = Number((db
    .prepare(
      `SELECT COUNT(*) AS c FROM analytics_events
       WHERE tenant_id = ? AND occurred_at >= ? ${ownSignalFilter}
         AND event IN (${seqStageTypes.map((t) => `'visitor_${t}'`).join(', ')})`,
    )
    .get(tenantId, since) as any)?.c) || 0;
  const seqRows = db
    .prepare(
      `SELECT event, occurred_at, ${sessionExpr} AS session, ${seqExpr} AS seq
       FROM analytics_events
       WHERE tenant_id = ? AND occurred_at >= ? ${ownSignalFilter}
         AND event IN (${seqStageTypes.map((t) => `'visitor_${t}'`).join(', ')})
       ORDER BY occurred_at DESC
       LIMIT ${VISITOR_EVENT_SCAN_LIMIT}`,
    )
    .all(tenantId, since) as any[];
  const seqBySession = new Map<string, { type: string; seq: number; at: string }[]>();
  for (const row of seqRows) {
    const session = String(row.session || '');
    if (!session) continue;
    const seqNum = Number(row.seq);
    const list = seqBySession.get(session) || [];
    list.push({
      type: String(row.event).replace(/^visitor_/, ''),
      seq: Number.isFinite(seqNum) && seqNum > 0 ? seqNum : Number.MAX_SAFE_INTEGER,
      at: String(row.occurred_at || ''),
    });
    seqBySession.set(session, list);
  }
  const sequentialScannedEvents = seqRows.length;
  const sequentialTruncated = sequentialTotalEvents > sequentialScannedEvents;
  const sequentialCounts = SEQUENTIAL_FUNNEL_STAGES.map(() => 0);
  const engagementCounts = ENGAGEMENT_SEQUENTIAL_STAGES.map(() => 0);
  for (const events of seqBySession.values()) {
    const ordered = [...events].sort((a, b) =>
      a.seq - b.seq || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    let visited = false;
    const reached = new Set<string>();
    for (const event of ordered) {
      if (event.type === 'page_view') {
        if (!visited) {
          visited = true;
          sequentialCounts[0] += 1;
        }
        continue;
      }
      const stageIndex = (SEQUENTIAL_FUNNEL_STAGES as readonly string[]).indexOf(event.type);
      if (visited && stageIndex > 0 && !reached.has(event.type)) {
        reached.add(event.type);
        sequentialCounts[stageIndex] += 1;
      }
    }
    let eStep = 0;
    for (const event of ordered) {
      if (event.type === ENGAGEMENT_SEQUENTIAL_STAGES[eStep]) eStep += 1;
      if (eStep >= ENGAGEMENT_SEQUENTIAL_STAGES.length) break;
    }
    for (let i = 0; i < eStep; i += 1) engagementCounts[i] += 1;
  }
  const pctOf = (value: number, base: number) =>
    base > 0 ? Math.round((value / base) * 1000) / 10 : null;
  const sequentialFunnel: SequentialFunnelStage[] = SEQUENTIAL_FUNNEL_STAGES.map((type, i) => ({
    type,
    sessions: sequentialCounts[i],
    // More sessions than the previous milestone (skipped step) is
    // not a conversion rate; present null, never >100%.
    conversionFromPreviousPct: i === 0 || sequentialCounts[i] > sequentialCounts[i - 1]
      ? null
      : pctOf(sequentialCounts[i], sequentialCounts[i - 1]),
    conversionFromFirstPct: pctOf(sequentialCounts[i], sequentialCounts[0]),
  }));

  // Purchase stage / order feed use the same gate resolved above:
  // unknown kind keeps the stage (a real store that skipped
  // onboarding); the dashboard shows its row only when a
  // sale/order was actually recorded.
  const orderFeedSummary = mayRecordOrders
    ? summarizeOrderFeed(db, tenantId, since)
    : null;
  const feedLeadIds = new Set(orderFeedSummary?.leadIds || []);

  // Recorded stages (lead / booking / purchase) from the leads table.
  // Bounded metadata scan; counts are labelled recorded, never presented
  // as session-sequential conversions.
  let recordedLeadCount = 0;
  let recordedBookingCount = 0;
  let recordedPurchaseCount = 0;
  let recordedScannedLeads = 0;
  let recordedTotalLeads = 0;
  try {
    const leadTotal = db
      .prepare('SELECT COUNT(*) AS c FROM leads WHERE tenant_id = ? AND created_at >= ?')
      .get(tenantId, since) as any;
    recordedLeadCount = Number(leadTotal?.c) || 0;
    const RECORDED_SCAN_LIMIT = 5000;
    // Total over the exact scan predicate, so scanned/total is
    // honest and exactly-at-cap is not flagged truncated when
    // nothing was cut (the old rows >= limit check did that).
    const scanTotal = db
      .prepare(
        `SELECT COUNT(*) AS c FROM leads
         WHERE tenant_id = ? AND (created_at >= ? OR updated_at >= ?)`,
      )
      .get(tenantId, since, since) as any;
    recordedTotalLeads = Number(scanTotal?.c) || 0;
    // Order by activity, not creation (dash0632): the owner note
    // says the counts cover the newest scanned-of-total leads
    // ACTIVE in the period, but created_at DESC kept the
    // newest-created — a sale/booking recorded today on an old
    // lead (updateLead bumps updated_at; that is the normal
    // record-an-outcome flow) was the first row cut past the cap,
    // so Bought read 0 on the day the owner recorded it while
    // untouched early-window leads kept their scan slots.
    // updated_at DESC makes scanned really the newest-active set
    // the note names; created_at breaks ties.
    const leadRows = db
      .prepare(
        `SELECT id, metadata, created_at FROM leads
         WHERE tenant_id = ? AND (created_at >= ? OR updated_at >= ?)
         ORDER BY updated_at DESC, created_at DESC LIMIT ${RECORDED_SCAN_LIMIT}`,
      )
      .all(tenantId, since, since) as any[];
    recordedScannedLeads = leadRows.length;
    // A recorded stage belongs to this window only when its own
    // timestamp parses and lands inside [since, now] (sup0032-dash).
    // The old lexicographic `>= since` counted a garbage timestamp
    // ('not-a-date' sorts after every ISO `since`) and a future one
    // in every window, while the copilot ROI report (Date.parse)
    // never counts the booking — surfaces disagreed on the same
    // lead. Legacy rows without the timestamp fall back to lead
    // creation, as before.
    const sinceMs = Date.parse(since);
    // Same 5-minute future skew the ingest paths allow (clientTs /
    // order occurredAt): a just-recorded sale must not fall out of
    // its own window over clock jitter, a future-dated one must.
    const nowMs = now.getTime() + 5 * 60_000;
    const recordedInWindow = (raw: unknown, fallback: unknown): boolean => {
      const candidate = raw || fallback;
      if (typeof candidate !== 'string' || !candidate) return false;
      const ms = Date.parse(candidate);
      return Number.isFinite(ms) && ms >= sinceMs && ms <= nowMs;
    };
    for (const row of leadRows) {
      let metadata: any = {};
      try { metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {}); } catch { metadata = {}; }
      const bookings = Array.isArray(metadata?.bookingRequests)
        ? metadata.bookingRequests
        : metadata?.booking ? [metadata.booking] : [];
      // Only a booking that actually stood counts: declined /
      // cancelled requests, the abandoned-draft 'cancelled'
      // tombstone and an unfinished 'collecting' draft are not a
      // booking outcome — the booking-side twin of a refunded
      // order not counting as Bought. Completed / no_show stood,
      // so they count; unknown or missing status matches the
      // booking list, which shows valid lifecycle statuses only.
      if (bookings.some((b: any) => b
        && ['requested', 'confirmed', 'completed', 'no_show'].includes(String(b.status || ''))
        && recordedInWindow(b.requestedAt, row.created_at))) {
        recordedBookingCount += 1;
      }
      // Same validity as the ROI centre (sup0032-dash): a stored
      // revenue the ROI centre rejects as malformed (string amount,
      // missing/invalid currency, past the recorded cap) is not a
      // bought sale here either — the old Number(amount) > 0 check
      // showed Bought for a sale no other surface could explain.
      const revenue = recordedRevenue({
        id: String(row.id || ''),
        createdAt: String(row.created_at || ''),
        metadata,
      });
      if (revenue
        && recordedInWindow(revenue.recordedAt, row.created_at)
        // A feed order that references this lead is the same sale;
        // count it once, as the order.
        && !feedLeadIds.has(String(row.id || ''))) {
        recordedPurchaseCount += 1;
      }
    }
  } catch {
    // Leads table absent in some test doubles: recorded stages read 0.
  }
  const engagementFunnel: EngagementFunnel = {
    stages: [
      ...ENGAGEMENT_SEQUENTIAL_STAGES.map((type, i) => ({
        type,
        count: engagementCounts[i],
        basis: 'sequential_session' as const,
        unit: 'sessions' as const,
        conversionFromPreviousPct: i === 0 ? null : pctOf(engagementCounts[i], engagementCounts[i - 1]),
        conversionFromFirstPct: pctOf(engagementCounts[i], engagementCounts[0]),
      })),
      { type: 'lead' as const, count: recordedLeadCount, basis: 'recorded' as const, unit: 'leads' as const, conversionFromPreviousPct: null, conversionFromFirstPct: null },
      // Booking/demo is an appointment signal: a known store gets no
      // booking stage at all (server-side gate, symmetric with the
      // purchase gate below). Booking/SaaS always get it; unknown
      // keeps it so recorded bookings rescue a skipped onboarding.
      ...(businessKind !== 'store'
        ? [{
            type: 'booking' as const,
            count: recordedBookingCount,
            basis: 'recorded' as const,
            unit: 'leads_with_booking' as const,
            conversionFromPreviousPct: null,
            conversionFromFirstPct: null,
          }]
        : []),
      // Store/unknown only: a known booking/SaaS workspace gets no
      // purchase stage at all (server-side gate, not just UI hiding).
      ...(mayRecordOrders
        ? [{
            type: 'purchase' as const,
            count: (orderFeedSummary?.orders || 0) + recordedPurchaseCount,
            basis: 'recorded' as const,
            unit: 'orders_and_recorded_sales' as const,
            conversionFromPreviousPct: null,
            conversionFromFirstPct: null,
          }]
        : []),
    ],
    recordedTruncated: recordedTotalLeads > recordedScannedLeads,
    recordedScannedLeads,
    recordedTotalLeads,
    sequentialTruncated,
    sequentialScannedEvents,
    sequentialTotalEvents,
    note: businessKind === 'store'
      ? 'Page view, widget open and first message are in-order steps on the same anonymous visitor session. Lead and purchase are recorded counts in the same window — they cannot be joined to an anonymous session, so no sequential conversion is shown for them. Purchase counts orders reported to the store order feed plus leads with recorded revenue that no feed order already references.'
      : mayRecordOrders
        ? 'Page view, widget open and first message are in-order steps on the same anonymous visitor session. Lead, booking and purchase are recorded counts in the same window — they cannot be joined to an anonymous session, so no sequential conversion is shown for them. Booking counts leads whose booking request stood (requested, confirmed, completed or no-show; declined or cancelled requests do not count); purchase counts orders reported to the store order feed plus leads with recorded revenue that no feed order already references.'
        : 'Page view, widget open and first message are in-order steps on the same anonymous visitor session. Lead and booking are recorded counts in the same window — they cannot be joined to an anonymous session, so no sequential conversion is shown for them. Booking counts leads whose booking request stood (requested, confirmed, completed or no-show; declined or cancelled requests do not count).',
  };
  const orderFeed = orderFeedSummary
    ? {
        businessKind,
        orders: orderFeedSummary.orders,
        // dashqa-dec30: bought orders the store linked to an
        // anonymous visitor session (counts only, never the hash).
        linkedOrders: orderFeedSummary.linkedOrders,
        linkedSessions: orderFeedSummary.linkedSessions,
        revenueByCurrency: orderFeedSummary.revenueByCurrency,
        truncated: orderFeedSummary.truncated,
        // sup0832: scanned/total for both bounded order scans, so
        // the owner note names the coverage instead of a bare flag.
        scannedEvents: orderFeedSummary.scannedEvents,
        totalEvents: orderFeedSummary.totalEvents,
        preWindowScannedEvents: orderFeedSummary.preWindowScannedEvents,
        preWindowTotalEvents: orderFeedSummary.preWindowTotalEvents,
      }
    : null;

  let comparison: FunnelComparison | undefined;
  if (options.compare) {
    const prevSince = new Date(now.getTime() - windowDays * 2 * 86_400_000).toISOString();
    const previousWindow = stageCounts(prevSince, since);
    const stageList = (window: typeof currentWindow) => visibleEventTypes.map((type) => ({
      type,
      events: window.byType.get(type)?.events || 0,
      sessions: window.byType.get(type)?.sessions || 0,
    }));
    const deltaPct = (current: number, previous: number) =>
      previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
    comparison = {
      days: windowDays,
      current: { totalSessions, stages: stageList(currentWindow) },
      previous: { totalSessions: previousWindow.totalSessions, stages: stageList(previousWindow) },
      stageDeltas: visibleEventTypes.map((type) => {
        const current = byType.get(type)?.sessions || 0;
        const previous = previousWindow.byType.get(type)?.sessions || 0;
        return { type, sessionsDelta: current - previous, sessionsDeltaPct: deltaPct(current, previous) };
      }),
      totalSessionsDelta: totalSessions - previousWindow.totalSessions,
      totalSessionsDeltaPct: deltaPct(totalSessions, previousWindow.totalSessions),
    };
  }

  const shown = byType.get('proactive_shown')?.events || 0;
  const clicked = byType.get('proactive_clicked')?.events || 0;

  // Playbook A/B split. Legacy proactive events (recorded before variants
  // existed) have no variant field and read as 'unassigned' so the split
  // still reconciles with the totals above.
  const variantExpr = jsonExpr('variant');
  const variantRows = db
    .prepare(
      `SELECT event, COALESCE(${variantExpr}, 'unassigned') AS variant, COUNT(*) AS events
       FROM analytics_events
       WHERE tenant_id = ? AND event IN ('visitor_proactive_shown', 'visitor_proactive_clicked', 'visitor_proactive_dismissed')
         AND occurred_at >= ?
       GROUP BY event, variant`,
    )
    .all(tenantId, since) as any[];
  const variantCounts = new Map<string, { shown: number; clicked: number; dismissed: number }>();
  for (const row of variantRows) {
    const variant = ['a', 'b'].includes(String(row.variant)) ? String(row.variant) : 'unassigned';
    const entry = variantCounts.get(variant) || { shown: 0, clicked: 0, dismissed: 0 };
    const events = Number(row.events) || 0;
    if (row.event === 'visitor_proactive_shown') entry.shown += events;
    else if (row.event === 'visitor_proactive_clicked') entry.clicked += events;
    else if (row.event === 'visitor_proactive_dismissed') entry.dismissed += events;
    variantCounts.set(variant, entry);
  }
  // dash1953: part past whole (shown before the window or under a
  // variant tag the click lost) is not a 100% rate; refuse it like
  // every other dashboard percent, so no leader is named on a cap.
  const pct = (part: number, whole: number): number | null =>
    whole > 0 && part <= whole ? Math.round((part / whole) * 1000) / 10 : null;
  const variantStat = (variant: ProactiveVariant | 'unassigned'): ProactiveVariantStat => {
    const counts = variantCounts.get(variant) || { shown: 0, clicked: 0, dismissed: 0 };
    return {
      variant,
      ...counts,
      clickRatePct: pct(counts.clicked, counts.shown),
      dismissRatePct: pct(counts.dismissed, counts.shown),
    };
  };
  const variants: ProactiveVariantStat[] = [variantStat('a'), variantStat('b')];
  if ((variantCounts.get('unassigned')?.shown || 0) > 0
    || (variantCounts.get('unassigned')?.clicked || 0) > 0
    || (variantCounts.get('unassigned')?.dismissed || 0) > 0) {
    variants.push(variantStat('unassigned'));
  }
  const [statA, statB] = variants;
  const leadingVariant: ProactiveVariant | null =
    statA.shown >= PROACTIVE_AB_MIN_SHOWN
    && statB.shown >= PROACTIVE_AB_MIN_SHOWN
    && statA.clickRatePct !== null
    && statB.clickRatePct !== null
    && statA.clickRatePct !== statB.clickRatePct
      ? (statA.clickRatePct > statB.clickRatePct ? 'a' : 'b')
      : null;

  // Visitors per day in the owner's timezone (dash2153): distinct
  // hashed sessions + page views per local calendar day. Bucketing
  // by UTC day put an owner ahead of UTC's morning visitors on
  // "yesterday" and last evening's on the bar the dashboard labels
  // "Today" (behind UTC, the reverse). No/invalid zone keeps the
  // UTC chart — a zone is never invented. Day bounds are the UTC
  // instants of local midnights (23/25h on DST days), computed in
  // JS so one CASE-column query stays portable across dialects;
  // occurred_at is ISO TEXT on both, so range compares are exact.
  const dailyTimezone = isValidTimezone(options.timezone) ? options.timezone : 'UTC';
  // The rolling window (now - windowDays) touches every local date
  // from `since` to `now`: the first date contributes only the
  // hours after `since`. Building the chart from fewer dates
  // dropped that partial day, so its visitors inflated totalSessions
  // and the page_view stage while appearing on no chart day and the
  // chart page views never summed to the stage (dash1432). Include
  // every date the window touches, first partial day included.
  const dailyDates: string[] = [];
  const lastDailyDate = localDateInTimezone(now, dailyTimezone);
  for (
    let date = localDateInTimezone(new Date(since), dailyTimezone);
    date <= lastDailyDate && dailyDates.length <= windowDays + 2;
    date = addCalendarDays(date, 1)
  ) {
    dailyDates.push(date);
  }
  const dailyBounds = dailyDates.map((date) => ({
    start: (zonedTimeToUtc(date, '00:00', dailyTimezone) || new Date(`${date}T00:00:00.000Z`)).toISOString(),
    end: (zonedTimeToUtc(addCalendarDays(date, 1), '00:00', dailyTimezone)
      || new Date(`${addCalendarDays(date, 1)}T00:00:00.000Z`)).toISOString(),
  }));
  const dailyColumns = dailyBounds.map((_, i) =>
    `COUNT(DISTINCT CASE WHEN occurred_at >= ? AND occurred_at < ? THEN ${sessionExpr} END) AS s${i}, `
    + `SUM(CASE WHEN event = 'visitor_page_view' AND occurred_at >= ? AND occurred_at < ? THEN 1 ELSE 0 END) AS p${i}`,
  ).join(', ');
  const dailyRow = db
    .prepare(
      `SELECT ${dailyColumns}
       FROM analytics_events
       WHERE tenant_id = ? AND event LIKE 'visitor_%' AND occurred_at >= ? ${ownSignalFilter}`,
    )
    .get(
      ...dailyBounds.flatMap((b) => [b.start, b.end, b.start, b.end]),
      tenantId, since,
    ) as any;
  const dailySessions = dailyDates.map((date, i) => ({
    date,
    sessions: Number(dailyRow?.[`s${i}`]) || 0,
    pageViews: Number(dailyRow?.[`p${i}`]) || 0,
  }));

  return {
    days: windowDays,
    totalSessions,
    dailySessions,
    stages,
    // Commerce steps are a store signal: known booking/SaaS kinds
    // get an empty funnel server-side, not just hidden rows.
    sequentialFunnel: mayRecordOrders ? sequentialFunnel : [],
    sequentialTruncated,
    sequentialScannedEvents,
    sequentialTotalEvents,
    journeysTruncated,
    journeysScannedEvents,
    journeysTotalEvents,
    engagementFunnel,
    orderFeed,
    ...(comparison ? { comparison } : {}),
    topPaths,
    topPathsTotal,
    topPathsTruncated,
    topPathsScannedGroups,
    topPathsTotalGroups,
    sources,
    sourcesTruncated,
    sourcesScannedGroups,
    sourcesTotalGroups,
    entryPages,
    entryPagesTotal,
    exitPages,
    exitPagesTotal,
    dwellBuckets,
    topJourneys,
    topJourneysTotal,
    proactive: {
      shown,
      clicked,
      dismissed: byType.get('proactive_dismissed')?.events || 0,
      clickRatePct: pct(clicked, shown),
      dismissRatePct: pct(byType.get('proactive_dismissed')?.events || 0, shown),
      // dash2053: distinct visitors behind the prompt events —
      // byType already counted distinct hashed sessions per type.
      shownSessions: byType.get('proactive_shown')?.sessions || 0,
      clickedSessions: byType.get('proactive_clicked')?.sessions || 0,
      dismissedSessions: byType.get('proactive_dismissed')?.sessions || 0,
      clickVisitorRatePct: pct(
        byType.get('proactive_clicked')?.sessions || 0,
        byType.get('proactive_shown')?.sessions || 0,
      ),
      dismissVisitorRatePct: pct(
        byType.get('proactive_dismissed')?.sessions || 0,
        byType.get('proactive_shown')?.sessions || 0,
      ),
      variants,
      leadingVariant,
      minShownForLeader: PROACTIVE_AB_MIN_SHOWN,
    },
    privacyNote: FUNNEL_PRIVACY_NOTE,
  };
}
