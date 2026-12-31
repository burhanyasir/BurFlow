import { ChatWidget } from './chat-ui';
import { WidgetConfig } from './types';

export { ChatWidget } from './chat-ui';
export { streamChat } from './stream-client';
export type { WidgetConfig, ChatMessage, StreamEvent, StreamClientOptions } from './types';
export { BehaviorTracker, classifyBehaviorPath, proactivePromptFor, assignProactiveVariant, behaviorSourceBucket, BEHAVIOR_SOURCES } from './behavior';
export type { ProactiveVariant } from './behavior';
export type { BehaviorEvent, BehaviorEventType, BehaviorSource } from './behavior';

  // Capture the script element IMMEDIATELY during execution — currentScript is null after this.
// Bundles loaded with async/defer or as modules report currentScript as null even during
// execution, so autoInit falls back to scanning the DOM (resolveScriptEl).
const _scriptEl = typeof document !== 'undefined' ? document.currentScript as HTMLScriptElement | null : null;

/** Synchronous guard: prevents overlapping autoInit() calls from both triggering
 *  async token-fetch → initChatWidget chains before the first one resolves. */
let _autoInitRunning = false;

/** Bound for one public-token exchange attempt (lat2032). A failed
 *  exchange already surfaces a visible error state and retries in
 *  60s, but a cold-wake socket that never answers left the fetch
 *  unsettled forever: no token, no error state, no retry — a
 *  silent dead bubble for the whole session (and on the
 *  pre-expiry refresh, an expired token with no retry).
 *  Freeze/chip 0232: 15s (was 30s) plus a 5s/15s/60s retry
 *  ladder (was flat 60s) — a chip clicked pre-token queues
 *  behind a 25s watchdog, so a flat 60s token retry guaranteed
 *  the first chip settled "did not go through" even when the
 *  server recovered seconds later (homepage pricing chip, VM
 *  visual 2026-12-31 01:55 PKT, connection-error toast up).
 *  Fast retry lets the queued chip flush automatically once,
 *  no duplicate, inside its watchdog. */
const TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;
const TOKEN_RETRY_LADDER_MS = [5_000, 15_000, 60_000];

/**
 * Best-effort resolution of the widget's script element. Prefers the script
 * that is currently executing (document.currentScript); when that is null
 * (async/defer/module loading) finds the last script tagged with widget
 * bootstrap attributes in the document (last wins, matching typical
 * single-widget-per-page usage).
 */
function resolveScriptEl(): HTMLScriptElement | null {
  if (typeof document === 'undefined') return null;
  const current = document.currentScript as HTMLScriptElement | null;
  if (current) return current;
  // querySelectorAll returns in document order; reverse to prefer the last
  // script tag (most recently added), which is the one the page author just
  // pasted rather than an older or bundled copy.
  const candidates = document.querySelectorAll<HTMLScriptElement>(
    'script[data-tenant-id], script[data-token]',
  );
  return candidates.length > 0 ? candidates[candidates.length - 1] : null;
}

export function initChatWidget(config: WidgetConfig): ChatWidget {
  // fe1853: strict singleton. A duplicate init (SPA remount, embed
  // snippet pasted twice, onboarding re-init) previously mounted
  // nothing — mount() aborts on the live widget's DOM — yet still
  // overwrote both globals with the never-mounted instance and
  // returned it: the host got a dead handle, and the autoInit
  // token-refresh chain (`__BurFlowWidgetInstance !== widget`
  // guard) silently stopped refreshing the LIVE widget's token.
  // Return the live instance instead; a stale (unmounted /
  // destroyed) global does not block a fresh mount.
  if (typeof window !== 'undefined') {
    const existing = (window as any).__BurFlowWidgetInstance
      || (window as any).__CURRENT_WIDGET;
    if (existing && typeof existing.isMounted === 'function' && existing.isMounted()) {
      return existing;
    }
  }
  const widget = new ChatWidget(config);
  if (!widget.mount()) {
    // Blocked by a foreign widget that never claimed the globals:
    // do not register this dead instance over it.
    return widget;
  }
  if (typeof window !== 'undefined') {
    (window as any).__CURRENT_WIDGET = widget;
    (window as any).__BurFlowWidgetInstance = widget;
  }
  return widget;
}

declare global {
  interface Window {
    ChatWidget: typeof ChatWidget;
    initChatWidget: typeof initChatWidget;
    __CURRENT_WIDGET?: ChatWidget;
    /** Strict singleton — exactly one ChatWidget instance per page context. */
    __BurFlowWidgetInstance?: ChatWidget;
  }
}

if (typeof window !== 'undefined') {
  window.ChatWidget = ChatWidget;
  window.initChatWidget = initChatWidget;

  // Auto-initialize from script tag data attributes. Two modes are supported:
  //  - legacy `data-token="..."`: the token is embedded directly in the page
  //  - `data-tenant-id="..."`: the widget exchanges the public tenant
  //    identifier for a fresh token at runtime via /api/widget/public-token,
  //    so the pasted snippet never hardcodes an expiring JWT. When
  //    `data-api-url` is omitted the exchange (and all API traffic) resolves
  //    against the page's own origin — same-origin setups such as the Vite dev
  //    proxy or an nginx /api reverse proxy need no extra configuration.
  function autoInit() {
    try {
      // Prevent double-mount: if a widget is already mounted on this page, skip.
      if ((window as any).__CURRENT_WIDGET || (window as any).__BurFlowWidgetInstance) return;
      // Synchronous guard: blocks overlapping async autoInit chains before the
      // first fetch() resolves and sets __CURRENT_WIDGET.
      if (_autoInitRunning) return;
      _autoInitRunning = true;
      // Prefer the live currentScript at call time, fall back to the captured
      // reference, then DOM scan. This handles async/defer loading where
      // _scriptEl was null at module eval time.
      const script = (document.currentScript as HTMLScriptElement | null) || _scriptEl || resolveScriptEl();
      if (!script) return;
      let apiUrl = script.getAttribute('data-api-url') || '';
      if (!apiUrl) {
        const src = script.src || '';
        try {
          const scriptOrigin = new URL(src, location.href).origin;
          // Only set apiUrl when the script is hosted on a different origin
          // than the page (cross-origin widget hosting). Same-origin keeps
          // apiUrl empty so requests use relative /api/ paths.
          if (scriptOrigin && scriptOrigin !== location.origin) {
            apiUrl = scriptOrigin;
          }
        } catch {}
      }
      const primaryColor = script.getAttribute('data-primary-color') || undefined;
      const position = script.getAttribute('data-position') as any || undefined;
      const title = script.getAttribute('data-title') || undefined;
      const logoUrl = script.getAttribute('data-logo-url') || undefined;
      const lang = script.getAttribute('data-lang') || undefined;
      const behaviorEnabled = script.getAttribute('data-behavior') !== 'off';
      const proactiveEnabled = script.getAttribute('data-proactive') !== 'off';
      const consentAttr = script.getAttribute('data-consent');
      const behaviorConsent = consentAttr === 'granted' || consentAttr === 'denied' ? consentAttr : undefined;
      // Owner with their own consent banner opts out of the built-in
      // prompt + privacy link; their BurFlowConsent flag then rules.
      const consentPromptEnabled = script.getAttribute('data-consent-prompt') !== 'off';

      const token = script.getAttribute('data-token');
      if (token) {
        initChatWidget({ widgetToken: token, apiUrl, primaryColor, position, title, logoUrl, locale: lang, behaviorEnabled, proactiveEnabled, behaviorConsent, consentPromptEnabled });
        return;
      }

      const tenantId = script.getAttribute('data-tenant-id');
      if (tenantId) {
        // MOUNT IMMEDIATELY — the bubble appears instantly using embed
        // attributes (color, position, title) without waiting for a network
        // round-trip. tenantId is passed up front so the widget generates and
        // persists a sessionId keyed by tenant (session continuity across
        // page loads) instead of starting a fresh, unpersisted session.
        const widget = initChatWidget({ apiUrl, tenantId, primaryColor, position, title, logoUrl, locale: lang, behaviorEnabled, proactiveEnabled, behaviorConsent, consentPromptEnabled });

        // Background token exchange — runs after the bubble is already
        // visible. Widget tokens live 30 minutes (expiresIn from the API),
        // so schedule a refresh shortly before expiry and keep refreshing;
        // a failed exchange surfaces a visible error state on the widget
        // (never a silent dead bubble) and retries.
        let refreshTimer: ReturnType<typeof setTimeout> | null = null;
        let tokenRetryStep = 0;
        const schedule = (delayMs: number) => {
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(exchangeToken, delayMs);
        };
        const exchangeToken = () => {
          // Stop if this widget was torn down / replaced on the page.
          if ((window as any).__BurFlowWidgetInstance !== widget) return;
          // Empty apiUrl = same-origin: relative /api/... resolves against
          // the page origin. Guard against a fetch that throws synchronously
          // or resolves with no response so the retry path below runs
          // instead of an unhandled throw (also on refresh-timer calls).
          const controller = typeof AbortController !== 'undefined'
            ? new AbortController()
            : undefined;
          const timer = controller
            ? setTimeout(() => controller.abort(), TOKEN_EXCHANGE_TIMEOUT_MS)
            : undefined;
          let pending: Promise<Response>;
          try {
            pending = Promise.resolve(
              fetch(`${apiUrl}/api/widget/public-token?tenantId=${encodeURIComponent(tenantId)}`, {
                signal: controller?.signal,
              }),
            );
          } catch (err) {
            pending = Promise.reject(err);
          }
          pending
            .then((res) => {
              if (!res?.ok) throw new Error(`public-token request failed (${res?.status})`);
              return res.json();
            })
            .then((data) => {
              if (!data || !data.token) throw new Error('public-token response missing token');
              tokenRetryStep = 0;
              (widget as any).fetchTokenInBackground(data.token, data.tenantId || tenantId);
              const ttlSeconds = typeof data.expiresIn === 'number' && data.expiresIn > 0
                ? data.expiresIn
                : 1800;
              // Refresh 2 minutes before expiry (floor 30s for short TTLs).
              schedule(Math.max(30_000, ttlSeconds * 1000 - 120_000));
            })
            .catch(() => {
              // Includes the lat2032 timeout abort (hung socket or
              // hung response body): same visible error + retry.
              // No copy passed: the widget renders its localized
              // default (fe0553) — hardcoded English here showed an
              // LTR English alert on Arabic/Urdu/German tenants.
              (widget as any).setConnectionError?.();
              // Chip 0232: fast first retries so a queued first
              // chip/typed send flushes inside its 25s watchdog
              // once the server wakes; ladder caps at 60s.
              const delay = TOKEN_RETRY_LADDER_MS[
                Math.min(tokenRetryStep, TOKEN_RETRY_LADDER_MS.length - 1)];
              tokenRetryStep += 1;
              schedule(delay);
            })
            .finally(() => {
              // Cleared only once the whole chain settles, so the
              // bound also covers a body that never finishes; a
              // fast success is never aborted afterwards.
              if (timer) clearTimeout(timer);
            });
        };
        exchangeToken();
      }
    } catch {} finally {
      _autoInitRunning = false;
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoInit);
  } else {
    autoInit();
  }
}
