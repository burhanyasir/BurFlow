/**
 * Landing page analytics.
 *
 * Safe no-op wrapper: when PostHog is configured via
 * VITE_POSTHOG_API_KEY the events are forwarded; otherwise events are
 * logged to the dev console only.
 */

let ready = false;

export function initAnalytics() {
  if (ready || typeof window === 'undefined') return;
  const token = import.meta.env.VITE_POSTHOG_API_KEY as string | undefined;
  if (!token) return;
  // PostHog is an optional dependency; only load when configured at build time.
  void import('posthog-js')
    .then(({ posthog }) => {
      const region = import.meta.env.VITE_POSTHOG_REGION || 'eu';
      posthog.init(token, {
        api_host: region === 'us' ? 'https://us.i.posthog.com' : 'https://eu.i.posthog.com',
        capture_pageview: true,
        person_profiles: 'identified_only',
        // Privacy defaults matching the published cookie/privacy policy
        // ("no analytics/tracking cookies, no similar trackers"): store
        // nothing on the visitor's device, capture only explicit
        // track() events (no autocapture of clicks/form interactions),
        // no session recording, and respect Do Not Track.
        persistence: 'memory',
        autocapture: false,
        disable_session_recording: true,
        respect_dnt: true,
      });
      ready = true;
    })
    .catch(() => {
      /* posthog-js unavailable — analytics stay inert */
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
  props = sanitizeAnalyticsProps(props);
  if (ready) {
    void import('posthog-js').then(({ posthog }) => posthog.capture(event, props));
    return;
  }
  if (import.meta.env.DEV) console.info('[analytics]', event, props);
}

const seen = new Set<string>();

export function trackOnce(event: string, props: Record<string, unknown> = {}) {
  const key = `${event}:${JSON.stringify(props)}`;
  if (seen.has(key)) return;
  seen.add(key);
  track(event, props);
}