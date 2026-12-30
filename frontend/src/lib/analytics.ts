/**
 * Landing page analytics.
 *
 * Safe no-op wrapper: when PostHog is configured via
 * VITE_POSTHOG_API_KEY the events are forwarded; otherwise events are
 * logged to the dev console only.
 */

let ready = false;
let initStarted = false;

// Pre-init queue (ops 0632): posthog-js loads via dynamic import, so
// events tracked in that window used to fall through to a dev-console
// log and vanish in production — on the landing page that is exactly
// the first-surface events fired right after initAnalytics()
// (section_view, scroll_depth, scan_input_focus, a fast CTA click),
// and trackOnce() had already marked them seen so they never
// re-fired. Queue them bounded FIFO (drop-oldest past the cap, so a
// hung import cannot retain unbounded visitor events) and flush in
// order once init lands. Props are sanitized before queueing.
export const MAX_PENDING_ANALYTICS_EVENTS = 50;

export interface PendingAnalyticsEvent {
  event: string;
  props: Record<string, unknown>;
}

const pendingAnalyticsEvents: PendingAnalyticsEvent[] = [];

export function queuePendingAnalyticsEvent(
  queue: PendingAnalyticsEvent[],
  event: string,
  props: Record<string, unknown>,
) {
  queue.push({ event, props });
  while (queue.length > MAX_PENDING_ANALYTICS_EVENTS) queue.shift();
}

export function flushPendingAnalyticsEvents(
  queue: PendingAnalyticsEvent[],
  capture: (event: string, props: Record<string, unknown>) => void,
) {
  for (const { event, props } of queue.splice(0)) {
    try {
      capture(event, props);
    } catch {
      /* one bad event must not lose the rest of the flush */
    }
  }
}

// Dashboard paste shapes (ops 0432): build-time env values arrive
// padded or quoted often enough that the raw value cannot be trusted
// as-is — a whitespace-only token is truthy, so init ran with junk,
// `ready` flipped, and every event silently died; a padded real
// token failed provider auth the same way. Trim + strip one quote
// pair; blank/quote-only/internal-whitespace is not a credential,
// so analytics stays inert instead of pretending to be on.
function unquoteEnvValue(raw: string | undefined): string {
  let value = (raw ?? '').trim();
  if (value.length >= 2
    && ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

export function normalizePostHogToken(raw: string | undefined): string | undefined {
  const token = unquoteEnvValue(raw);
  if (!token || /\s/.test(token)) return undefined;
  return token;
}

// Region was exact 'us': 'US' / ' us ' / '"us"' silently sent events
// to the EU host (wrong data-residency region; dead ingestion for a
// US project). Normalise case/space/quotes; anything unrecognised
// stays EU, the privacy-safe default.
export function resolvePostHogApiHost(rawRegion: string | undefined): string {
  return unquoteEnvValue(rawRegion).toLowerCase() === 'us'
    ? 'https://us.i.posthog.com'
    : 'https://eu.i.posthog.com';
}

/**
 * Browser opt-out parity (fe1032): the widget honors DNT + Global
 * Privacy Control before recording journey signals (behavior.ts
 * browserOptedOut) and the behavior ingest drops Sec-GPC: 1 / DNT: 1
 * server-side (fe0753/fe0832), but this landing analytics ingest only
 * set respect_dnt — GPC was never read, so an opted-out visitor still
 * had pageviews and track() events sent to PostHog. Mirror the widget
 * exactly: only the spec values (DNT === '1', GPC === true) opt out;
 * '0'/absent/lookalikes ingest as before. Injectable for tests;
 * defaults to the live navigator. Both signals are static for the
 * page load, so gating init + track() covers the pre-init queue too.
 */
export function analyticsOptedOut(
  nav?: { doNotTrack?: unknown; globalPrivacyControl?: unknown },
): boolean {
  const n = nav ?? (typeof navigator !== 'undefined' ? (navigator as any) : undefined);
  if (!n) return false;
  return n.doNotTrack === '1' || n.globalPrivacyControl === true;
}

/**
 * Credential-bearing URL guard (security149): PostHog's automatic URL
 * properties ($current_url, $initial_current_url, $session_entry_url,
 * $referrer, ...) carry the full location.href — query and fragment
 * included. This app puts live credentials in URLs: password-reset and
 * email-verification tokens in the query, the team-invite token as a
 * path segment, and the Google callback's access + refresh tokens in
 * the fragment. sanitizeAnalyticsProps only strips explicit track()
 * keys and never sees those automatic properties, so any event captured
 * while such a URL is current (or is the referrer/session-entry URL)
 * would ship the credential to PostHog event storage. Rewrite every
 * URL-shaped string to origin + pathname: userinfo, query and fragment
 * dropped, the /invite/<token> segment redacted. Page paths survive;
 * utm_* campaign properties are separate keys and are untouched.
 */
export function sanitizeAnalyticsUrl(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return value;
  const pathname = url.pathname.replace(/^(\/invite\/)[^/]+/, '$1[redacted]');
  return `${url.origin}${pathname}`;
}

/** PostHog before_send hook: clean URL-shaped properties in place. */
export function sanitizeAnalyticsEvent<T extends { properties?: Record<string, unknown> }>(
  event: T | null,
): T | null {
  if (!event || !event.properties || typeof event.properties !== 'object') return event;
  for (const [key, value] of Object.entries(event.properties)) {
    if (typeof value === 'string') {
      event.properties[key] = sanitizeAnalyticsUrl(value);
    } else if (key === '$elements' && Array.isArray(value)) {
      // Autocapture is off; defence-in-depth for element hrefs.
      for (const el of value) {
        if (el && typeof el === 'object') {
          for (const [elKey, elValue] of Object.entries(el as Record<string, unknown>)) {
            if (typeof elValue === 'string') {
              (el as Record<string, unknown>)[elKey] = sanitizeAnalyticsUrl(elValue);
            }
          }
        }
      }
    }
  }
  return event;
}

export function initAnalytics() {
  // initStarted guards the async-import window: `ready` only flips
  // after posthog-js loads, so a second call before then (StrictMode
  // double effect, landing remount) initialised PostHog twice.
  if (ready || initStarted || typeof window === 'undefined') return;
  // fe1032: opted-out (DNT/GPC) visitors never load posthog-js at
  // all — no capture_pageview, no third-party script fetch.
  if (analyticsOptedOut()) return;
  const token = normalizePostHogToken(import.meta.env.VITE_POSTHOG_API_KEY as string | undefined);
  if (!token) return;
  initStarted = true;
  // PostHog is an optional dependency; only load when configured at build time.
  void import('posthog-js')
    .then(({ posthog }) => {
      posthog.init(token, {
        api_host: resolvePostHogApiHost(import.meta.env.VITE_POSTHOG_REGION),
        capture_pageview: true,
        person_profiles: 'identified_only',
        // Privacy defaults matching the published cookie/privacy policy
        // ("no analytics/tracking cookies, no similar trackers"): store
        // nothing on the visitor's device, capture only explicit
        // track() events (no autocapture of clicks/form interactions),
        // no session recording, and respect Do Not Track (the DNT/GPC
        // gate above already kept opted-out visitors from loading
        // posthog-js; respect_dnt stays as defence-in-depth).
        persistence: 'memory',
        // security149: never ship credential-bearing URLs (reset /
        // verify / invite tokens, Google callback fragment tokens) in
        // PostHog's automatic URL properties.
        before_send: sanitizeAnalyticsEvent,
        disable_capture_url_hashes: true,
        autocapture: false,
        disable_session_recording: true,
        respect_dnt: true,
      });
      ready = true;
      // Same tick as ready flips: queued pre-init events flush FIFO
      // before any later track() can capture ahead of them.
      flushPendingAnalyticsEvents(pendingAnalyticsEvents, (event, props) => posthog.capture(event, props));
    })
    .catch(() => {
      /* posthog-js unavailable — analytics stay inert; reset the
         in-flight guard so a later init call can retry. Queued
         events are kept (bounded) for that retry's flush. */
      initStarted = false;
    });
}

// Visitor-typed free text never belongs in an analytics event: a typed
// URL can carry path/query tokens and userinfo, a seed/email is personal
// text. Call sites send shape only (booleans/counts/actions); this strip
// is defense-in-depth so a future call site cannot reintroduce the class
// (team4 2026-12-26: raw url/seed reached track() at 4 call sites).
const VISITOR_TEXT_KEYS = new Set([
  'url', 'websiteUrl', 'email', 'seed', 'query', 'input', 'message', 'text',
]);

function sanitizeAnalyticsProps(props: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!VISITOR_TEXT_KEYS.has(key)) clean[key] = value;
  }
  return clean;
}

export function track(event: string, props: Record<string, unknown> = {}) {
  if (typeof window === 'undefined') return;
  // fe1032: opted-out (DNT/GPC) events are neither captured nor
  // queued for the pre-init flush — the queue must not become a
  // side channel around the init gate.
  if (analyticsOptedOut()) return;
  props = sanitizeAnalyticsProps(props);
  if (ready) {
    void import('posthog-js').then(({ posthog }) => posthog.capture(event, props));
    return;
  }
  // Configured but the import has not resolved (or init was never
  // called — only the landing page calls initAnalytics(), so tool/
  // blog surfaces dropped every event for the whole session): queue
  // bounded and make sure init is running; flush happens in init.
  // No usable token = analytics inert by configuration, queue
  // nothing and keep the dev-console visibility.
  if (normalizePostHogToken(import.meta.env?.VITE_POSTHOG_API_KEY as string | undefined)) {
    queuePendingAnalyticsEvent(pendingAnalyticsEvents, event, props);
    initAnalytics();
  }
  if (import.meta.env?.DEV) console.info('[analytics]', event, props);
}

const seen = new Set<string>();

export function trackOnce(event: string, props: Record<string, unknown> = {}) {
  const key = `${event}:${JSON.stringify(props)}`;
  if (seen.has(key)) return;
  seen.add(key);
  track(event, props);
}