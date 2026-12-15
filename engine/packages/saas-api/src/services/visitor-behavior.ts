/**
 * Visitor behavior + proactive-help MVP (privacy-aggregate by design).
 *
 * What is collected: coarse, first-party funnel signals only — page type,
 * sanitized pathname (no query string / hash), an allowlisted event type,
 * a dwell/scroll bucket, and a one-way hash of an ephemeral per-tab
 * session key. What is NEVER collected or stored: names, emails, phones,
 * form values, page titles, referrers, user agents, IP addresses, canvas
 * or device fingerprints, keystrokes, mouse trails or session replay.
 *
 * Consent: the widget only sends when the visitor has not opted out
 * (Do Not Track, a site-level denied flag, or data-behavior="off" all stop
 * collection before anything leaves the page). The server independently
 * rejects any payload that does not carry an explicit non-denied consent
 * marker, and strips every field outside the allowlist below, so a
 * tampered client cannot smuggle personal data into storage.
 *
 * Storage reuses the existing tenant-scoped `analytics_events` table
 * (event = `visitor_<type>`), so no migration is needed on either backend.
 * Owners only ever see aggregates (counts / distinct hashed sessions /
 * top paths) — there is no per-visitor listing endpoint.
 */
import { createHash, randomUUID } from 'crypto';

export const VISITOR_EVENT_TYPES = [
  'page_view',
  'product_view',
  'cart_view',
  'add_to_cart',
  'checkout_view',
  'hesitation',
  'exit_intent',
  'proactive_shown',
  'proactive_clicked',
  'proactive_dismissed',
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

export interface SanitizedVisitorEvent {
  type: VisitorEventType;
  path: string;
  pageType: VisitorPageType;
  trigger?: ProactiveTrigger;
  dwellBucket?: string;
  scrollBucket?: string;
}

export interface VisitorBehaviorBatch {
  sessionHash: string;
  events: SanitizedVisitorEvent[];
}

const MAX_EVENTS_PER_BATCH = 20;
const MAX_PATH_LENGTH = 200;
const SESSION_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Pathname only, with anything that could identify a person removed:
 * query/hash dropped, email-like and long-digit (phone / order id) path
 * segments replaced, length capped. Returns '/' for unusable input.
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
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        /* keep raw segment */
      }
      if (/@/.test(decoded)) return ':redacted';
      if (/\d{7,}/.test(decoded.replace(/[\s().+-]/g, ''))) return ':redacted';
      // Keep URL-safe slug characters only.
      return decoded.replace(/[^A-Za-z0-9\-._~!$&'()*+,;=:@]/g, '-').slice(0, 80);
    })
    .join('/');
  path = path.replace(/\/{2,}/g, '/');
  return path.slice(0, MAX_PATH_LENGTH) || '/';
}

export function classifyPageType(path: string): VisitorPageType {
  const p = path.toLowerCase();
  if (p === '/' || p === '') return 'home';
  if (/(^|\/)(checkout|check-out)(\/|$)/.test(p)) return 'checkout';
  if (/(^|\/)(cart|basket|bag)(\/|$)/.test(p)) return 'cart';
  if (/(^|\/)(pricing|plans?)(\/|$)/.test(p)) return 'pricing';
  if (/(^|\/)(products?|item|shop|store|collections?)(\/|$)/.test(p)) return 'product';
  return 'other';
}

function dwellBucket(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  const seconds = Math.min(raw, 3_600_000) / 1000;
  if (seconds < 10) return '<10s';
  if (seconds < 30) return '10-30s';
  if (seconds < 60) return '30-60s';
  return '60s+';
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
 * stored. `consent` must be 'granted' (explicit) or 'not_denied' (no
 * opt-out signal present); anything else — including a missing marker or
 * 'denied' — is rejected so opted-out visitors can never be recorded.
 */
export function validateVisitorBatch(body: unknown, tenantId: string): ValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const input = body as Record<string, unknown>;
  if (input.consent !== 'granted' && input.consent !== 'not_denied') {
    return { ok: false, error: 'Consent marker missing or denied; event not recorded' };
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
    const pageType = (VISITOR_PAGE_TYPES as readonly string[]).includes(e.pageType as string)
      ? (e.pageType as VisitorPageType)
      : classifyPageType(path);
    const event: SanitizedVisitorEvent = {
      type: e.type as VisitorEventType,
      path,
      pageType,
    };
    if ((PROACTIVE_TRIGGERS as readonly string[]).includes(e.trigger as string)) {
      event.trigger = e.trigger as ProactiveTrigger;
    }
    const dwell = dwellBucket(e.dwellMs);
    if (dwell) event.dwellBucket = dwell;
    const scroll = scrollBucket(e.scrollDepthPct);
    if (scroll) event.scrollBucket = scroll;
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

export function recordVisitorEvents(
  db: BehaviorDb,
  tenantId: string,
  batch: VisitorBehaviorBatch,
  now: Date = new Date(),
): number {
  const stmt = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const occurredAt = now.toISOString();
  for (const event of batch.events) {
    stmt.run(
      randomUUID(),
      tenantId,
      `visitor_${event.type}`,
      JSON.stringify({ ...event, type: undefined, sessionHash: batch.sessionHash }),
      occurredAt,
    );
  }
  return batch.events.length;
}

export interface VisitorFunnelStage {
  type: VisitorEventType;
  events: number;
  sessions: number;
  /** Share of page-view sessions reaching this stage, 0-100, or null. */
  conversionFromPageViewPct: number | null;
}

export interface VisitorFunnelSummary {
  days: number;
  stages: VisitorFunnelStage[];
  topPaths: { path: string; pageType: string; views: number }[];
  proactive: { shown: number; clicked: number; dismissed: number; clickRatePct: number | null };
  privacyNote: string;
}

export const FUNNEL_PRIVACY_NOTE =
  'Aggregate only: coarse page types and sanitized paths, hashed ephemeral sessions. No names, contacts, fingerprints, replay, or per-visitor records.';

export function getVisitorFunnelSummary(
  db: BehaviorDb,
  tenantId: string,
  days = 30,
  now: Date = new Date(),
): VisitorFunnelSummary {
  const windowDays = Math.max(1, Math.min(90, Math.floor(days) || 30));
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const sessionExpr =
    db.dialect === 'postgres'
      ? "CAST(properties AS jsonb)->>'sessionHash'"
      : "json_extract(properties, '$.sessionHash')";
  const pathExpr =
    db.dialect === 'postgres'
      ? "CAST(properties AS jsonb)->>'path'"
      : "json_extract(properties, '$.path')";
  const pageTypeExpr =
    db.dialect === 'postgres'
      ? "CAST(properties AS jsonb)->>'pageType'"
      : "json_extract(properties, '$.pageType')";

  const rows = db
    .prepare(
      `SELECT event, COUNT(*) AS events, COUNT(DISTINCT ${sessionExpr}) AS sessions
       FROM analytics_events
       WHERE tenant_id = ? AND event LIKE 'visitor_%' AND occurred_at >= ?
       GROUP BY event`,
    )
    .all(tenantId, since) as any[];
  const byType = new Map<string, { events: number; sessions: number }>();
  for (const row of rows) {
    byType.set(String(row.event).replace(/^visitor_/, ''), {
      events: Number(row.events) || 0,
      sessions: Number(row.sessions) || 0,
    });
  }
  const pageViewSessions = byType.get('page_view')?.sessions || 0;
  const stages: VisitorFunnelStage[] = VISITOR_EVENT_TYPES.map((type) => {
    const counts = byType.get(type) || { events: 0, sessions: 0 };
    return {
      type,
      events: counts.events,
      sessions: counts.sessions,
      conversionFromPageViewPct:
        pageViewSessions > 0
          ? Math.round((counts.sessions / pageViewSessions) * 1000) / 10
          : null,
    };
  });

  const topPaths = (
    db
      .prepare(
        `SELECT ${pathExpr} AS path, ${pageTypeExpr} AS page_type, COUNT(*) AS views
         FROM analytics_events
         WHERE tenant_id = ? AND event = 'visitor_page_view' AND occurred_at >= ?
         GROUP BY path, page_type
         ORDER BY views DESC, path ASC
         LIMIT 10`,
      )
      .all(tenantId, since) as any[]
  ).map((row) => ({
    path: String(row.path || '/'),
    pageType: String(row.page_type || 'other'),
    views: Number(row.views) || 0,
  }));

  const shown = byType.get('proactive_shown')?.events || 0;
  const clicked = byType.get('proactive_clicked')?.events || 0;
  return {
    days: windowDays,
    stages,
    topPaths,
    proactive: {
      shown,
      clicked,
      dismissed: byType.get('proactive_dismissed')?.events || 0,
      clickRatePct: shown > 0 ? Math.round((clicked / shown) * 1000) / 10 : null,
    },
    privacyNote: FUNNEL_PRIVACY_NOTE,
  };
}
