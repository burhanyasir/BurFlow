import { WidgetConfig, ChatMessage, ConversationUIState, SmartButton } from './types';
import { streamChat, CHAT_BUSY_MESSAGE, CONVERSATION_QUOTA_MESSAGE, MONTHLY_SPEND_LIMIT_MESSAGE, WIDGET_GATE_MESSAGE, RATE_LIMITED_MESSAGE, CHAT_FALLBACK_RESPONSE, UNAVAILABLE_WARMING_UP_MESSAGE, UNAVAILABLE_TIMEOUT_MESSAGE, UNAVAILABLE_GENERIC_MESSAGE } from './stream-client';
import { t, detectLocale, dirForLocale, dirForText, langForText, formLocaleForVisitorMessage, localizeStarterLabel, LOCALES } from './i18n';

/** Widget font stack (groupC jan2 tofu): the old stack named no
 *  Arabic-capable family, so on hosts without a system Arabic
 *  fallback (Linux Chromium VM visual) Arabic/Urdu chips rendered
 *  as tofu boxes. Named system families only — no webfont fetch
 *  (fonts stay self-hosted/none, privacy decision). */
const WIDGET_FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Naskh Arabic','Noto Sans Arabic',Tahoma,'Geeza Pro',sans-serif";
import { BehaviorTracker, ProactivePrompt, browserOptedOut } from './behavior';
import { ConsentChoice, ConsentPromptInputs, consentFeatureActive, shouldShowConsentPrompt, readStoredConsentChoice, storeConsentChoice } from './consent';
import { nextHistoryPollDelayMs, nextConfigPollDelayMs, nextSseReconnectDelayMs } from './poll-schedule';
import { isSafeCustomCss } from './custom-css';
import { localFallbackAnswer } from './local-fallback';
import { readOkJson } from './ok-json';

/**
 * lat2232: request-human bound. The click claims the cross-tab
 * send lock and sets humanRequestInFlight, both released only in
 * the fetch's finally — a cold-wake socket that never answers
 * left both latched (retry blocked all session, other tabs'
 * sends blocked until the lock TTL) with a streaming bubble that
 * never settled. 30s gives a waking backend generous time to
 * answer while keeping the wait bounded; the abort takes the
 * existing network-error path.
 */
const HUMAN_REQUEST_TIMEOUT_MS = 30_000;

/**
 * lat2353: handoff-submit bound, same class as lat2232. Submit
 * sets handoffSubmitting (and aria-disables the button), both
 * released only in the fetch's finally — a cold-wake socket that
 * never answers left the lead form stuck "submitting" with no
 * honest error and the latch blocking every retry for the whole
 * session. 30s gives a waking backend generous time while
 * keeping the wait bounded; the abort takes the existing
 * network-error path, which keeps the form and typed values.
 */
const HANDOFF_SUBMIT_TIMEOUT_MS = 30_000;

/**
 * lat0032: remote-config bound, same hung-socket class. The
 * config poll ticks every ~45-75s and called fetchRemoteConfig
 * unconditionally with no timeout and no in-flight guard, so a
 * cold-wake socket that never answers piled another hung
 * GET /api/widget/config onto the browser's per-host connection
 * pool every tick — enough hung sockets starve the visitor's
 * actual chat/history requests queued behind them. 30s gives a
 * waking backend generous time while keeping each attempt
 * bounded (and under the shortest poll delay); the in-flight
 * guard in fetchRemoteConfig keeps concurrency at one, and
 * unmount aborts the attempt instead of leaving it hung.
 */
const CONFIG_FETCH_TIMEOUT_MS = 30_000;

/**
 * lat0053: history-poll bound, same hung-socket class. The
 * operator-message poll used the one long-lived
 * agentPollController signal with no per-attempt timeout, and
 * the self-rescheduling tick awaits it before scheduling the
 * next poll — a cold-wake / silently-dropped socket that never
 * answers killed operator-message polling for the whole session
 * (failure backoff never engaged; SSE was the only cover), and
 * every visibilitychange return stacked another concurrent
 * history fetch on top. 15s is generous for a small JSON poll
 * (healthy answer is sub-second) while keeping the attempt
 * bounded; the abort counts as a failure, so the existing
 * backoff + retry loop takes over. Single-flight in
 * pollForAgentMessages keeps concurrency at one.
 */
const HISTORY_POLL_TIMEOUT_MS = 15_000;

/**
 * lat1053: takeover-SSE idle bound, same half-open class. The
 * stream resubscribes after it settles (ops2353), but a silently
 * dropped socket (proxy/NAT/mobile network switch) never settles
 * reader.read(), so sseConnected latched true forever, history
 * polling idled at the 20s SSE-fallback cadence, and operator
 * messages stopped arriving live with no reconnect ever running.
 * The server heartbeats `: ping` every 15s on this stream, so 45s
 * of silence (3 missed heartbeats) proves the path dead: abort the
 * attempt and let the ops2353 reconnect ladder run. Any chunk
 * re-arms the bound.
 */
const TAKEOVER_SSE_IDLE_TIMEOUT_MS = 45_000;

/**
 * IME composition Enter (Team4 2026-12-26 12:32): visitors type in any
 * language; CJK visitors compose with an IME where Enter CONFIRMS the
 * candidate — it is not "send". Enter-to-submit handlers must ignore
 * it (and not preventDefault, which breaks the composition). Legacy
 * keyCode 229 covers Safari/older IMEs that report it instead of
 * isComposing on the confirming keydown.
 */
export function isCompositionEnter(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && (e.isComposing || e.keyCode === 229);
}

/**
 * Message timestamp (Team4 2026-12-26 16:32): config.locale arrives
 * raw from the embed (data-lang="ur_PK" POSIX spelling) and from
 * remote config (explicit stored locale returned unchecked), while
 * every other chrome string tolerates those spellings via
 * t()/detectLocale(). Feeding the raw tag to toLocaleTimeString
 * throws RangeError for underscore/garbage tags — inside
 * renderMessage, before the row is appended, so the bubble never
 * renders. Normalize underscores to BCP-47 hyphens (keeping the
 * region, e.g. en-GB 24h), and fall back to the detected chrome
 * locale for anything Intl still rejects.
 */
export function formatMessageTime(timestamp: number, locale?: string): string {
  const raw = (locale || (typeof navigator !== 'undefined' ? navigator.language : '') || 'en')
    .trim().replace(/_/g, '-');
  // A restored transcript from an earlier day showed bare times
  // ("12:00 AM") with no date, so a returning visitor's old
  // conversation read as pre-seeded that morning (VM visual
  // 2026-12-31). Same-day keeps the bare time; any other day
  // carries its date. Invalid stamps render as now, never epoch.
  const when = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp) : new Date();
  const now = new Date();
  const sameDay = when.getFullYear() === now.getFullYear()
    && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
  const format = (tag: string): string => sameDay
    ? when.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' })
    : `${when.toLocaleDateString(tag, { day: 'numeric', month: 'short' })}, ${when.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' })}`;
  try {
    return format(raw);
  } catch {
    return format(detectLocale(locale));
  }
}

/**
 * Host-font independence (Team4 2026-12-25): widget chrome icons must
 * never be emoji/font glyphs — an embed host or VM browser without an
 * emoji font renders them as tofu boxes (header Restart U+21BB and
 * teaser chevron were the first two; message/action/takeover icons
 * were the same class). Inline SVG, currentColor, decorative.
 */
const CHROME_ICON_PATHS: Record<string, string> = {
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/>',
  demo: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  plans: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  guidance: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  sales: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  faq: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  products: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
};

export function chromeIconSvg(name: string, size = 14): string {
  const paths = CHROME_ICON_PATHS[name] || CHROME_ICON_PATHS.sparkles;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

/**
 * Label + decorative inline-SVG icon (check/arrow) for chrome whose
 * i18n strings used to carry ✓/→ glyphs (Team4 2026-12-25 10:32) —
 * same host-font tofu class. Text stays the accessible name; the
 * arrow mirrors in RTL so it still points inline-end.
 */
/**
 * Numeric amount of a card price string ("A$59.95", "€29,95",
 * "$1,299.00", "1.299,00 €") or null when it carries no plain amount
 * (ranges, "from …" copy) — callers then keep tenant text as-is.
 * Only used to suppress a compare-at that is not actually higher.
 */
export function cardPriceAmount(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = raw.match(/\d[\d.,\s]*\d|\d/);
  if (!m) return null;
  let s = m[0].replace(/\s/g, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Later separator is the decimal one; the other groups thousands.
    s = lastComma > lastDot
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    // "29,95" decimal comma vs "1,299" thousands: 1-2 digits after = decimal.
    s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function chromeLabelWithIcon(el: HTMLElement, text: string, icon: string, locale?: string): void {
  el.textContent = text;
  const span = document.createElement('span');
  span.setAttribute('aria-hidden', 'true');
  span.style.cssText = 'display:inline-flex;vertical-align:-2px;margin-inline-start:5px;' +
    (icon === 'arrow' && dirForLocale(locale) === 'rtl' ? 'transform:scaleX(-1);' : '');
  span.innerHTML = chromeIconSvg(icon, 13);
  el.appendChild(span);
}

/**
 * URL sanitization for every server/tenant-supplied URL the widget renders
 * or opens (product cards, citations, chips, CTAs, logos). Scraped tenant
 * content is attacker-influencable, so a card/citation URL must never be
 * assigned to href/src or window.open raw: `javascript:`/`data:`/
 * `vbscript:` (incl. whitespace/control-char obfuscation) would execute in
 * the host page on click. Returns the parser-normalized href (safe to
 * interpolate into an attribute) or null when not allowlisted.
 */
export function sanitizeWidgetUrl(raw: unknown, base?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const fallbackBase = typeof window !== 'undefined' && window.location?.href
      ? window.location.href : 'https://burflow.invalid/';
    const parsed = new URL(trimmed, base || fallbackBase);
    if (!['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol)) return null;
    if ((parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') && !parsed.pathname) return null;
    // security129: credential-bearing http(s) URLs are refused, like
    // frontend safeWebsiteHref and the API website-url normalizer
    // already do. `https://trusted-shop.example@evil.example/` reads
    // as the shop but the real host is evil.example (the trusted name
    // is only the username), and a user:pass@ form ships those
    // credentials to the destination as Basic auth — via an image
    // URL that request fires with no click at all.
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.username || parsed.password)) return null;
    // security134: a clickable link must not name a private/loopback/
    // link-local/local host either (security132 fenced auto-loaded
    // images only). Card CTAs, citations, chat links and navigate
    // payloads are scraped/tenant/model-supplied, so
    // `http://192.168.1.1/admin` turned one visitor click into a
    // navigation into the visitor's own LAN. Compared by parsed
    // origin, so protocol-relative and backslash forms are caught and
    // relative links (incl. local-dev embeds) keep inheriting the
    // host page's own origin. Literal-host check only, like the
    // image guard; DNS names are not resolved in the browser.
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && isPrivateWidgetHostname(parsed.hostname)) {
      let baseOrigin: string | null = null;
      try { baseOrigin = new URL(base || fallbackBase).origin; } catch { /* no base origin */ }
      if (parsed.origin !== baseOrigin) return null;
    }
    // security127: mailto:/tel: are not inert destinations. A mailto
    // query is parsed by the mail client as headers, so a scraped/
    // prompt-injected `mailto:support@shop?cc=attacker@evil&subject=
    // ...&body=...` prefilled the visitor's compose window (the
    // staff-dashboard sinks were closed in security124; the widget
    // was the missed surface), and a comma smuggled a second
    // recipient. Keep only the address, header/recipient delimiters
    // percent-encoded (% first so a stored %2C cannot decode back
    // into a separator). Likewise tel: parameters after ; or ,
    // (extension, pause-and-dial DTMF) are stripped to the dialable
    // number, mirroring frontend safeMailtoHref/safeTelHref.
    if (parsed.protocol === 'mailto:') {
      const address = parsed.pathname
        .replace(/%/g, '%25')
        .replace(/\?/g, '%3F')
        .replace(/&/g, '%26')
        .replace(/#/g, '%23')
        .replace(/=/g, '%3D')
        .replace(/,/g, '%2C')
        .replace(/\s/g, '%20');
      return address ? `mailto:${address}` : null;
    }
    if (parsed.protocol === 'tel:') {
      const number = parsed.pathname.split(/[;,]/)[0].replace(/[^+\d]/g, '');
      return /\d/.test(number) ? `tel:${number}` : null;
    }
    return parsed.href;
  } catch { return null; }
}

/** Literal private/loopback/link-local/local host check (security132),
 *  mirroring the API's isPrivateHostname for link/image hosts —
 *  including, since security155, the embedded-IPv4 forms the first
 *  mirror missed: NAT64 (64:ff9b::a9fe:a9fe translates to
 *  169.254.169.254), 6to4, IPv4-translated/compatible, Teredo,
 *  documentation/discard/site-local and the special IPv4 ranges
 *  (TEST-NETs, 192.0.0.0/29, AS112/AMT anycast). Keep the ranges in
 *  sync with saas-core ssrf-guard BLOCKED_V4/isPrivateIpv6. */
const WIDGET_BLOCKED_V4: Array<[number, number]> = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
  [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 29], [0xc0000200, 24],
  [0xc00c6d00, 24], [0xc01fc400, 24], [0xc034c100, 24], [0xc0586300, 24],
  [0xc0a80000, 16], [0xc0af3000, 24], [0xc6120000, 15], [0xc6336400, 24],
  [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];

function widgetIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n >>> 0;
}

function widgetIsPrivateIpv4Int(n: number): boolean {
  return WIDGET_BLOCKED_V4.some(([base, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (n & mask) === (base & mask);
  });
}

/** Expand an IPv6 literal to its 8 hextets, or null if unparseable. */
function widgetExpandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  const v4Tail = addr.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    const n = widgetIpv4ToInt(v4Tail[1]);
    if (n === null) return null;
    addr = addr.slice(0, addr.length - v4Tail[1].length)
      + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const out: number[] = [];
    for (const part of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const head = parseSide(halves[0]);
  const tail = halves.length === 2 ? parseSide(halves[1]) : [];
  if (head === null || tail === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function widgetIsPrivateIpv6(ip: string): boolean {
  const h = widgetExpandIpv6(ip);
  if (!h) return true; // unparseable — fail closed
  const embeddedV4 = ((h[6] << 16) | h[7]) >>> 0;
  if (h.every((x) => x === 0)) return true; // :: unspecified
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::a.b.c.d and
  // IPv4-translated ::ffff:0:0:0/96: judge the embedded address.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return widgetIsPrivateIpv4Int(embeddedV4);
  }
  if (h.slice(0, 6).every((x) => x === 0)) return widgetIsPrivateIpv4Int(embeddedV4);
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) {
    return widgetIsPrivateIpv4Int(embeddedV4);
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // NAT64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  // Teredo, benchmarking, documentation, ORCHID.
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8
    || (h[1] >= 0x0010 && h[1] <= 0x002f))) return true;
  if (h[0] === 0x2002) { // 6to4: judge the embedded IPv4
    return widgetIsPrivateIpv4Int(((h[1] << 16) | h[2]) >>> 0);
  }
  if (h[0] === 0x5f00) return true; // SRv6 SIDs
  return (h[0] & 0xfe00) === 0xfc00 // fc00::/7 unique local
    || (h[0] & 0xffc0) === 0xfe80 // fe80::/10 link-local
    || (h[0] & 0xffc0) === 0xfec0 // fec0::/10 site-local
    || (h[0] & 0xff00) === 0xff00; // ff00::/8 multicast
}

function isPrivateWidgetHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  // security158: bare home.arpa apex too (mirror of the API guard).
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')
    || lower.endsWith('.internal') || lower.endsWith('.intranet')
    || lower === 'home.arpa' || lower.endsWith('.home.arpa')) return true;
  // security157: mirror of the API guard — local-only suffixes
  // (.lan/.home/.corp/.localdomain) and dotless single-label names
  // resolve only on the visitor's LAN, never on the public internet.
  if (lower.endsWith('.lan') || lower.endsWith('.home')
    || lower.endsWith('.corp') || lower.endsWith('.localdomain')) return true;
  const bare = lower.replace(/^\[|\]$/g, '');
  const v4 = widgetIpv4ToInt(bare);
  if (v4 !== null) return widgetIsPrivateIpv4Int(v4);
  if (bare.includes(':')) return widgetIsPrivateIpv6(bare);
  if (!bare.includes('.')) return true;
  return false;
}

/** Images: http(s) (incl. relative) or raster data URIs only — no SVG data
 *  URIs (script-bearing) and no javascript:/vbscript:. security132: an
 *  ABSOLUTE (or protocol-relative) image URL must also name a public
 *  host — card/logo/avatar images auto-load in the visitor's browser,
 *  so a scraped http://192.168.1.1/... image was an intranet GET from
 *  every visitor. Relative URLs inherit the host page's own origin
 *  (visitor already there, incl. local-dev embeds) and stay allowed. */
export function sanitizeWidgetImageUrl(raw: unknown, base?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) return trimmed;
  const safe = sanitizeWidgetUrl(trimmed, base);
  if (!safe || !/^https?:/i.test(safe)) return null;
  if (/^(?:https?:)?\/\//i.test(trimmed)) {
    try {
      if (isPrivateWidgetHostname(new URL(safe).hostname)) return null;
    } catch { return null; }
  }
  return safe;
}

/** Cap what a widget-loaded image discloses about the host page.
 *  Outbound links already carry rel="noreferrer", but an <img> with no
 *  referrerPolicy inherits the host page's policy / UA default — on
 *  older browsers and embedded webviews (default
 *  no-referrer-when-downgrade) a cross-origin image host receives the
 *  full host-page URL, path and query included, for a visitor who may
 *  be on a checkout/account/reset page the widget does not control.
 *  strict-origin-when-cross-origin sends only the store origin
 *  cross-origin (domain-whitelist hotlink protection still passes,
 *  unlike no-referrer) and nothing on an https->http downgrade.
 *  Set before src so the cap is in place when the load starts. */
function capImageReferrer(img: HTMLImageElement): void {
  img.referrerPolicy = 'strict-origin-when-cross-origin';
}

/**
 * High-intent visitor language: asking for a human/sales contact, a demo,
 * a call, a quote, or a callback. When a visitor says this (or taps a CTA
 * that says it), the widget surfaces the handoff form so the sales agent
 * captures email + phone instead of letting the buying signal evaporate.
 */
const HIGH_INTENT_LEAD_RE = /\b(talk|speak|connect|chat|contact|reach|call|email|message)\b[^.!?]{0,40}\b(sales|human|agent|person|team|representative|rep|someone|expert|specialist)\b|\b(book|schedule|arrange|set up|request|get|want|need)\b[^.!?]{0,30}\b(demo|call|meeting|consultation|quote|callback|call back|trial)\b|\b(leave|send) (a |my )?message\b|\bcall me\b|\bget in touch\b|\bsales (team|rep|representative)\b|\bhuman (agent|support)\b|\b(demo|appointment|booking|table|consultation|call)\b[^.!?]{0,25}\b(book karna|book karni|book karo|chahiye|chaiye|karna hai|karni hai|kar dein|kar do)\b|\b(team|insan|bande|sales)\s+se\s+(baat|rabta)\b|\b(mujhe\s+)?call\s+(kar dein|kar do|karein)\b|\b(reservar|quiero|quisiera)\b[^.!?]{0,25}\b(demo|cita|demostracion)\b|\b(reserver|je veux)\b[^.!?]{0,25}\b(demo|rendez-vous|demonstration)\b|\b(termin|demo)\s+(buchen|vereinbaren)\b/i;

export function isHighIntentLeadMessage(text: string | undefined | null): boolean {
  return !!text && HIGH_INTENT_LEAD_RE.test(text.trim());
}

/**
 * Session ids are bearer capabilities within a tenant (operator
 * messages, takeover events, booking drafts), so mint them from the
 * CSPRNG. Timestamp + 8 Math.random base36 chars was ~41 bits with a
 * known timestamp — brute-forceable online. Falls back to a longer
 * Math.random string only where WebCrypto is unavailable (very old
 * browsers / non-secure contexts without randomUUID).
 */
export function generateSessionId(): string {
  const cryptoObj: any = (globalThis as any).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `session_${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return `session_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  return `session_${Date.now()}_${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Server-driven signals that the visitor should be offered the handoff form. */
export function shouldShowHandoffForUiState(
  uiState: ConversationUIState | null | undefined,
  cta?: Record<string, unknown> | null,
): boolean {
  if (uiState?.state === 'handoff') return true;
  const cardType = uiState?.activeCard?.type;
  if (cardType === 'lead_form' || cardType === 'demo_booking') return true;
  if (cta && typeof cta.label === 'string' && isHighIntentLeadMessage(cta.label)) return true;
  return false;
}

export interface RecommendationCard {
  type: 'product_recommendation' | 'service_recommendation';
  title: string;
  description: string;
  benefits: string[];
  badge?: string;
  primaryCta: SmartButton;
  secondaryCta?: SmartButton;
  icon?: string;
  groundingNote?: string;
  source?: { label: string; url?: string; kind: string };
  trustNote?: string;
}

interface BusinessContextLike {
  companyName?: string;
  industry?: string;
  businessType?: string;
  products?: string[];
  services?: string[];
  pricingModel?: string;
  valuePropositions?: string[];
  targetAudience?: string[];
  faqs?: string[];
  contactDetails?: string[];
  trustSignals?: string[];
  brandTone?: string;
  sourceUrls?: Record<string, string>;
}

export function buildBusinessProfileFromWidgetConfig(config: Partial<WidgetConfig> = {}): BusinessContextLike {
  // The stored business_profile JSON uses snake_case keys (e.g. business_type),
  // while the widget's internal profile uses camelCase — accept both.
  const persisted = (config.businessProfile || {}) as Record<string, unknown>;
  const pick = (camel: string, snake: string): unknown => persisted[camel] ?? persisted[snake];
  const titleText = (config.title || '').toLowerCase();
  const greetingText = (config.greeting || '').toLowerCase();
  const hasSalesLanguage = titleText.includes('sales') || greetingText.includes('demo') || greetingText.includes('plan') || greetingText.includes('pricing');
  const suggestedActions = (config.suggestedActions || []).map((action) => action.label.toLowerCase());
  const hasDemoAction = suggestedActions.some((label) => label.includes('demo'));
  const hasPricingAction = suggestedActions.some((label) => label.includes('plan') || label.includes('pricing'));

  const base: BusinessContextLike = {
    companyName: (pick('companyName', 'company_name') as string | undefined) || config.companyName || 'this business',
    industry: (pick('industry', 'industry') as string | undefined) || (hasSalesLanguage ? 'SaaS' : undefined),
    // One precedence everywhere (server canonicalizes both aliases;
    // business_type first for older payloads): a stale businessType
    // "salon" must not outrank business_type "ecommerce" here while
    // the brain resolves the pet store.
    businessType: (pick('business_type', 'businessType') as string | undefined) || (hasSalesLanguage ? 'saas' : undefined),
    products: ((pick('products', 'products') as string[] | undefined) || ['product guidance', hasDemoAction ? 'demo qualification' : 'core offering'].filter(Boolean)) as string[],
    services: ((pick('services', 'services') as string[] | undefined) || ['guided recommendations', hasDemoAction ? 'demo booking support' : 'support'].filter(Boolean)) as string[],
    pricingModel: (pick('pricingModel', 'pricing_model') as string | undefined) || (hasPricingAction ? 'guided plans' : 'flexible options'),
    valuePropositions: ((pick('valuePropositions', 'value_propositions') as string[] | undefined) || [hasDemoAction ? 'clear next steps' : 'clear guidance', 'fast, trustworthy responses']) as string[],
    targetAudience: ((pick('targetAudience', 'target_audience') as string[] | undefined) || ['prospective buyers', 'website visitors']) as string[],
    faqs: ((pick('faqs', 'faqs') as string[] | undefined) || ['How does this work?', 'What should I do next?']) as string[],
    contactDetails: ((pick('contactDetails', 'contact_details') as string[] | undefined) || ['sales contact']) as string[],
    trustSignals: ((pick('trustSignals', 'trust_signals') as string[] | undefined) || ['website-guided guidance', 'transparent next steps']) as string[],
    brandTone: (pick('brandTone', 'brand_tone') as string | undefined) || 'confident and helpful',
    sourceUrls: (pick('sourceUrls', 'source_urls') as Record<string, string> | undefined) || (config.companyName ? { pricing: '#', services: '#', faq: '#', about: '#' } : undefined),
  };

  return base;
}

/**
 * Canonical type text for placeholders/starters/CTA gating: a
 * specific businessType wins; a generic ecommerce default yields
 * to a specific industry (homepage SaaS tenant). Joining both
 * fields let whichever regex ran first decide per surface.
 */
export function canonicalWidgetTypeText(profile: BusinessContextLike = {}): string {
  const bt = (profile.businessType || '').toLowerCase().replace(/[^a-z]/g, '');
  const ind = (profile.industry || '').toLowerCase().replace(/[^a-z]/g, '');
  if (bt && bt !== 'ecommerce' && bt !== 'general' && bt !== 'generic' && bt !== 'other') return bt;
  if (ind && ind !== 'general' && ind !== 'generic' && ind !== 'other') return ind;
  return bt || ind;
}

export type CardCtaKind = 'order' | 'book' | 'reserve' | 'consult' | 'viewing' | 'demo' | 'about';

/**
 * Card CTA per business type (fix1753, VM visual 2026-12-25): a
 * dentist card said "Ask to order" and its click sent "I want to
 * order the Dental Checkup" — commerce wording leaked into a clinic.
 * The label AND the click payload follow the canonical type, the
 * same taxonomy placeholders/starters use. Only a known commerce
 * type orders; an unknown/general type gets a neutral ask, never a
 * commerce default. Engine card payloads carry no CTA, so this
 * resolver (fed by the tenant profile the widget already holds) is
 * the source of truth.
 */
export function cardCtaForProfile(
  profile: BusinessContextLike = {},
  locale?: string,
  title = '',
): { kind: CardCtaKind; label: string; payload: string; viewLabel: string; groupLabel: string } {
  const type = canonicalWidgetTypeText(profile);
  const name = String(title || '').trim();
  const kind: CardCtaKind =
    /restaurant|cafe|bistro|diner|bakery|food/.test(type) ? 'reserve'
    : /realestate|property|realtor|letting|rentals/.test(type) ? 'viewing'
    : /consulting|consultant|agency|legal|lawfirm|accounting/.test(type) ? 'consult'
    : /clinic|dental|healthcare|hospital|medical|salon|spa|fitness|gym|services|repair|cleaning/.test(type) ? 'book'
    : /saas|software|platform|tech/.test(type) ? 'demo'
    : /ecommerce|retail|store|shop|pharma|petsupplies|^pet$|^beauty$|^home$|fashion|electronics|furniture|clothing/.test(type) ? 'order'
    : 'about';
  const labelKey = {
    order: 'product.ask_order',
    book: 'product.ask_book',
    reserve: 'product.ask_reserve',
    consult: 'product.ask_consult',
    viewing: 'product.ask_viewing',
    demo: 'cta.book_demo',
    about: 'product.ask_about',
  }[kind];
  const payload = {
    order: `I want to order the ${name}`,
    book: `I want to book an appointment for ${name}`,
    reserve: name ? `I want to reserve a table (${name})` : 'I want to reserve a table',
    consult: `I want to book a consultation about ${name}`,
    viewing: `I want to book a viewing for ${name}`,
    demo: name ? `I want to book a demo for ${name}` : 'I want to book a demo',
    about: `Tell me more about ${name}`,
  }[kind];
  return {
    kind,
    label: t(labelKey, locale),
    payload,
    // "View product" is commerce wording too; other verticals view details.
    viewLabel: t(kind === 'order' ? 'product.view' : 'cta.view_details', locale),
    groupLabel: t(kind === 'order' ? 'chat.products' : 'chat.services', locale),
  };
}

export function buildSourceAttribution(topic: string, profile: BusinessContextLike = {}): { label: string; url?: string; kind: string } | null {
  const normalized = (topic || '').toLowerCase();
  const kind = normalized.includes('pricing') ? 'pricing'
    : normalized.includes('service') || normalized.includes('support') ? 'services'
    : normalized.includes('faq') || normalized.includes('question') ? 'faq'
    : normalized.includes('about') || normalized.includes('contact') || normalized.includes('trust') ? 'about'
    : null;

  if (!kind) return null;
  const url = profile.sourceUrls?.[kind];
  return { label: `${kind.charAt(0).toUpperCase() + kind.slice(1)}`, url, kind };
}

export function buildTrustNote(topic: string, confidence?: number, locale?: string): string {
  const normalized = (topic || '').toLowerCase();
  const key = normalized.includes('pricing') ? 'trust.high_pricing'
    : normalized.includes('service') || normalized.includes('support') ? 'trust.high_services'
    : normalized.includes('faq') || normalized.includes('question') ? 'trust.high_faq'
    : normalized.includes('about') || normalized.includes('contact') || normalized.includes('trust') ? 'trust.high_about'
    : 'trust.high_default';

  if (typeof confidence === 'number' && confidence >= 0.75) {
    return `${t(key, locale)}...`;
  }
  if (typeof confidence === 'number' && confidence >= 0.45) {
    return `${t('trust.mid', locale)}...`;
  }
  return t('trust.low', locale);
}

export function buildUnknownResponseGuide(topic: string, confidence?: number, locale?: string): string {
  const normalized = (topic || '').toLowerCase();
  const fallbackKey = normalized.includes('pricing') ? 'unknown.fallback_pricing'
    : normalized.includes('faq') || normalized.includes('question') ? 'unknown.fallback_faq'
    : normalized.includes('service') || normalized.includes('support') ? 'unknown.fallback_service'
    : 'unknown.fallback_default';
  const fallback = t(fallbackKey, locale);

  if (typeof confidence === 'number' && confidence < 0.45) {
    return t('unknown.low', locale).replace('{topic}', fallback);
  }

  return t('unknown.medium', locale).replace('{topic}', fallback);
}

export function buildContinuityCue(previousMessages: Array<{ role?: string; content?: string }>, newMessage: string, locale?: string): string {
  const prior = previousMessages.filter((message) => message.role === 'user' && typeof message.content === 'string').map((message) => message.content?.toLowerCase() || '').join(' ');
  const normalized = newMessage.toLowerCase();
  if (prior.includes('pricing') && normalized.includes('service')) {
    return t('continuity.pricing_to_service', locale);
  }
  if (prior.includes('service') && normalized.includes('pricing')) {
    return t('continuity.service_to_pricing', locale);
  }
  if (prior.includes('faq') && normalized.includes('contact')) {
    return t('continuity.faq_to_contact', locale);
  }
  return t('continuity.default', locale);
}

export function buildBusinessGreeting(profile: BusinessContextLike = {}, locale?: string): string {
  const industryLabel = profile.industry || profile.businessType || '';
  if (/restaurant|food|cafe|hotel|hospitality/i.test(industryLabel)) {
    return t('greeting.hospitality', locale).replace('{company}', profile.companyName || 'this business');
  }
  return t('greeting.default', locale);
}

export function buildRecommendationCardFromMessage(message: string, profile: BusinessContextLike = {}, locale?: string): RecommendationCard | null {
  const normalized = message.toLowerCase();
  const companyName = profile.companyName || 'this business';

  if (normalized.includes('pricing') || normalized.includes('plan') || normalized.includes('compare')) {
    const productName = profile.products?.[0] || 'the main offering';
    const pricingHint = profile.pricingModel || 'simple options';
    return {
      type: 'product_recommendation',
      title: t('card.pricing_title', locale).replace('{company}', companyName),
      description: t('card.pricing_desc', locale),
      benefits: [
        profile.valuePropositions?.[0] || 'Clear business value',
        profile.targetAudience?.[0] || 'Built for the right audience',
        profile.trustSignals?.[0] || 'Grounded in the website profile',
      ],
      badge: profile.industry ? `${profile.industry}` : t('card.popular_badge', locale),
      icon: 'products',
      groundingNote: t('card.grounding_pricing', locale),
      source: buildSourceAttribution('pricing', profile) ?? undefined,
      trustNote: buildTrustNote('pricing', 0.8, locale),
      primaryCta: { id: 'card-book-demo', label: t('cta.book_demo', locale), action: 'send_text', payload: 'I want to book a demo', variant: 'primary' },
      secondaryCta: { id: 'card-compare-plans', label: t('cta.compare_plans', locale), action: 'send_text', payload: 'Compare plans and pricing', variant: 'secondary' },
    };
  }

  if (normalized.includes('product') || normalized.includes('offer') || normalized.includes('service') || normalized.includes('what do you offer')) {
    const productName = profile.products?.[0] || profile.services?.[0] || 'the main offering';
    return {
      type: 'service_recommendation',
      title: t('card.products_title', locale).replace('{company}', companyName),
      description: t('card.products_desc', locale),
      benefits: [
        productName,
        profile.valuePropositions?.[0] || 'Clear business value',
        profile.trustSignals?.[0] || 'Backed by the website context',
      ],
      badge: t('card.products_badge', locale),
      icon: 'products',
      groundingNote: t('card.grounding_products', locale),
      source: buildSourceAttribution('services', profile) ?? undefined,
      trustNote: buildTrustNote('services', 0.7, locale),
      primaryCta: { id: 'card-book-demo', label: t('cta.book_demo', locale), action: 'send_text', payload: 'I want to book a demo', variant: 'primary' },
      secondaryCta: { id: 'card-contact-sales', label: t('cta.contact_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'secondary' },
    };
  }

  if (normalized.includes('faq') || normalized.includes('question') || normalized.includes('common')) {
    return {
      type: 'service_recommendation',
      title: t('card.faq_title', locale).replace('{company}', companyName),
      description: t('card.faq_desc', locale),
      benefits: [
        profile.faqs?.[0] || 'Answers to common questions',
        profile.contactDetails?.[0] || 'Direct next-step contact',
        profile.trustSignals?.[0] || 'Backed by the website context',
      ],
      badge: t('card.faq_badge', locale),
      icon: 'faq',
      groundingNote: t('card.grounding_faq', locale),
      source: buildSourceAttribution('faq', profile) ?? undefined,
      trustNote: buildTrustNote('faq', 0.72, locale),
      primaryCta: { id: 'card-contact-sales', label: t('cta.contact_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'primary' },
      secondaryCta: { id: 'card-book-demo', label: t('cta.book_demo', locale), action: 'send_text', payload: 'I want to book a demo', variant: 'secondary' },
    };
  }

  if (normalized.includes('contact') || normalized.includes('trust') || normalized.includes('about') || normalized.includes('who')) {
    return {
      type: 'service_recommendation',
      title: t('card.about_title', locale).replace('{company}', companyName),
      description: t('card.about_desc', locale),
      benefits: [
        profile.valuePropositions?.[0] || 'Outcome-focused delivery',
        profile.contactDetails?.[0] || 'Direct next-step contact',
        profile.trustSignals?.[0] || 'Backed by the website context',
      ],
      badge: t('card.contact_badge', locale),
      icon: 'sales',
      groundingNote: t('card.grounding_about', locale),
      source: buildSourceAttribution('about', profile) ?? undefined,
      trustNote: buildTrustNote('about', 0.68, locale),
      primaryCta: { id: 'card-talk-sales', label: t('cta.contact_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'primary' },
      secondaryCta: { id: 'card-view-details', label: t('cta.view_details', locale), action: 'send_text', payload: 'Tell me about your services', variant: 'secondary' },
    };
  }

  if (normalized.includes('service') || normalized.includes('support') || normalized.includes('implementation')) {
    const serviceName = profile.services?.[0] || 'the main service';
    return {
      type: 'service_recommendation',
      title: t('card.service_title', locale).replace('{service}', serviceName),
      description: t('card.service_desc', locale),
      benefits: [
        profile.valuePropositions?.[0] || 'Outcome-focused delivery',
        profile.contactDetails?.[0] || 'Direct next-step contact',
        profile.trustSignals?.[0] || 'Backed by the website context',
      ],
      badge: t('card.recommended_badge', locale),
      icon: 'guidance',
      groundingNote: t('card.grounding_service', locale),
      source: buildSourceAttribution('services', profile) ?? undefined,
      trustNote: buildTrustNote('services', 0.7, locale),
      primaryCta: { id: 'card-talk-sales', label: t('cta.contact_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'primary' },
      secondaryCta: { id: 'card-view-details', label: t('cta.view_details', locale), action: 'send_text', payload: 'Tell me about your services', variant: 'secondary' },
    };
  }

  return null;
}

export function deriveSuggestedActions(message: string, previousActions: SmartButton[] = [], locale?: string): SmartButton[] {
  const normalized = message.toLowerCase();
  const seen = new Set(previousActions.map((action) => action.label.toLowerCase()));

  const baseActions: SmartButton[] = [
    { id: 'compare-plans', label: t('suggested.compare_plans', locale), action: 'send_text', payload: 'Compare plans and pricing', variant: 'primary', category: 'plans' },
    { id: 'best-solution', label: t('suggested.best_fit', locale), action: 'send_text', payload: 'Recommend the best fit for my needs', variant: 'secondary', category: 'guidance' },
    { id: 'book-demo', label: t('suggested.book_demo', locale), action: 'send_text', payload: 'I want to book a demo', variant: 'primary', category: 'demo' },
    { id: 'talk-sales', label: t('suggested.talk_to_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'secondary', category: 'sales' },
    { id: 'faq', label: t('suggested.common_questions', locale), action: 'send_text', payload: 'What are the most common questions?', variant: 'secondary', category: 'faq' },
  ];

  if (normalized.includes('price') || normalized.includes('pricing') || normalized.includes('plan')) {
    const pricingActions = [
      { id: 'compare-plans', label: t('suggested.compare_plans', locale), action: 'send_text', payload: 'Compare plans and pricing', variant: 'primary', category: 'plans' },
      { id: 'enterprise-pricing', label: t('suggested.enterprise_pricing', locale), action: 'send_text', payload: 'Show enterprise pricing', variant: 'secondary', category: 'plans' },
      { id: 'roi-calculator', label: t('suggested.roi_fit', locale), action: 'send_text', payload: 'Help me calculate ROI', variant: 'secondary', category: 'guidance' },
      { id: 'book-demo', label: t('suggested.book_demo', locale), action: 'send_text', payload: 'I want to book a demo', variant: 'primary', category: 'demo' },
    ] as SmartButton[];
    return pricingActions.filter((action) => !seen.has(action.label.toLowerCase()));
  }

  if (normalized.includes('product') || normalized.includes('service') || normalized.includes('offer')) {
    const offerActions = [
      { id: 'compare-products', label: t('suggested.compare_products', locale), action: 'send_text', payload: 'Compare the main products', variant: 'secondary' },
      { id: 'implementation', label: t('suggested.implementation_time', locale), action: 'send_text', payload: 'What is the implementation timeline?', variant: 'secondary' },
      { id: 'customer-stories', label: t('suggested.customer_stories', locale), action: 'send_text', payload: 'Show customer stories', variant: 'secondary' },
      { id: 'talk-sales', label: t('suggested.talk_to_sales', locale), action: 'send_text', payload: 'Connect me with sales', variant: 'secondary' },
    ] as SmartButton[];
    return offerActions.filter((action) => !seen.has(action.label.toLowerCase()));
  }

  if (normalized.includes('demo') || normalized.includes('book') || normalized.includes('schedule')) {
    return [
      { id: 'schedule-call', label: t('suggested.book_demo', locale), action: 'send_text' as const, payload: 'Schedule a call', variant: 'primary' as const, category: 'demo' },
      { id: 'contact-sales', label: t('suggested.talk_to_sales', locale), action: 'send_text' as const, payload: 'Connect me with sales', variant: 'secondary' as const, category: 'sales' },
      { id: 'faq', label: t('suggested.common_questions', locale), action: 'send_text' as const, payload: 'What are the most common questions?', variant: 'secondary' as const, category: 'faq' },
      { id: 'compare-plans', label: t('suggested.compare_plans', locale), action: 'send_text' as const, payload: 'Compare plans and pricing', variant: 'secondary' as const, category: 'plans' },
    ].filter((action) => !seen.has(action.label.toLowerCase())) as SmartButton[];
  }

  return baseActions.filter((action) => !seen.has(action.label.toLowerCase())).slice(0, 4);
}

const DEFAULT_CONFIG: Required<Omit<WidgetConfig, 'tenantId' | 'apiKey' | 'widgetToken' | 'sessionId' | 'businessProfile' | 'behaviorConsent'>> & { tenantId?: string; apiKey?: string; widgetToken?: string; sessionId?: string; businessProfile?: Record<string, unknown>; behaviorConsent?: 'granted' | 'denied' } = {
  apiUrl: '',
  tenantId: undefined as any,
  apiKey: undefined as any,
  sessionId: undefined as any,
  widgetToken: undefined as any,
  title: '',
  subtitle: '',
  primaryColor: '#006248',
  accentColor: '#006248',
  avatarUrl: undefined as any,
  greeting: '',
  greetingText: undefined as any,
  position: 'bottom-right',
  widgetPosition: undefined as any,
  theme: 'light',
  themeMode: undefined as any,
  companyName: '',
  launcherText: '',
  logoUrl: undefined as any,
  autoOpen: false,
  autoOpenDelay: 3,
  customCss: '',
  starterOptions: [],
  suggestedActions: [],
  locale: 'en',
  behaviorEnabled: true,
  proactiveEnabled: true,
  behaviorConsent: undefined as any,
  consentPromptEnabled: true,
  hideBranding: false,
};

/**
 * A1 contrast guard (team4 2026-12-21): tenant/scanner/embed brand
 * colours only had format sanitising, so a light colour painted the
 * launcher/header/send/user-bubble behind white text at ~1-2:1.
 * Darken multiplicatively (hue preserved) until white text meets
 * WCAG AA 4.5:1; passing colours return untouched, invalid input
 * falls back to the default. Also correct for brand-coloured text
 * on white (same ratio).
 */
export function ensureWhiteTextContrast(color: string | undefined | null): string {
  if (!color || typeof color !== 'string') return '#006248';
  let hex = color.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(hex)) hex = hex.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) return '#006248';
  hex = hex.substring(0, 6);
  let [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.substring(i, i + 2), 16));
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const contrast = () => 1.05 / (0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) + 0.05);
  if (contrast() >= 4.5) return '#' + hex.toUpperCase() === color.trim().toUpperCase() ? color.trim() : '#' + hex;
  for (let i = 0; i < 60 && contrast() < 4.5; i++) {
    r = Math.floor(r * 0.92); g = Math.floor(g * 0.92); b = Math.floor(b * 0.92);
  }
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

let messageIdCounter = 0;
function nextId(): string {
  return `msg-${Date.now()}-${++messageIdCounter}`;
}

export class ChatWidget {
  private config: typeof DEFAULT_CONFIG;
  private messages: ChatMessage[] = [];
  private businessProfile: BusinessContextLike = {};
  private isOpen = false;
  private widgetState: 'closed' | 'open' = 'closed';
  private isStreaming = false;
  private abortController: AbortController | null = null;
  /** fe1653: generation of the live stream turn. Stop/Restart bump it
   *  so the stopped turn's late callbacks, watchdog and safety-net
   *  tail can never touch shared state (isStreaming, typing, send
   *  button) belonging to a newer turn sent immediately after. */
  private streamGeneration = 0;
  /** fe1753: generation of the conversation itself. Restart/unmount
   *  bump it so a Talk-to-Human or handoff-submit request started in
   *  the old session cannot, when it settles late, release the new
   *  session's send lock, clear its latches, pop/wipe its lead form,
   *  write a fake error into it, or mark it submitted. Stop does NOT
   *  bump this — stopping a stream must not cancel a lead submit. */
  private conversationGeneration = 0;
  private activeStreamMsg: ChatMessage | null = null;
  private container: HTMLDivElement | null = null;
  private messagesEl: HTMLDivElement | null = null;
  /** fe0653: passive transcript updates (streamed tokens, operator
   *  messages, cross-tab sync) only follow the bottom while the
   *  visitor is pinned near it; scrolling up to re-read history
   *  unpins, scrolling back (or own send / open) re-pins. */
  private stickToBottom = true;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendBtnEl: HTMLButtonElement | null = null;
  private bubbleEl: HTMLDivElement | null = null;
  private bubbleLabelEl: HTMLSpanElement | null = null;
  private preOpenBrandMarkEl: HTMLSpanElement | null = null;
  private preOpenBrandTextEl: HTMLSpanElement | null = null;
  /** Id of the welcome/greeting message, so late-arriving config can refresh it. */
  private welcomeMessageId: string | null = null;
  /** Visitor messages sent before the widget token resolved; flushed
   *  in order. Each entry owns its assistant placeholder + watchdog so
   *  the wait is visible and bounded (chip-no-reply 2026-12-26: a chip
   *  clicked pre-token queued silently for up to ~2min — 30s exchange
   *  bound + 60s retry + exchange — while typed afterwards worked). */
  private pendingSends: Array<{
    text: string;
    assistantMsg: ChatMessage;
    queuedAt: number;
    timer: ReturnType<typeof setTimeout> | null;
  }> = [];
  private flushingPendingSends = false;
  private headerTitleEl: HTMLDivElement | null = null;
  private headerSubtitleEl: HTMLDivElement | null = null;
  private headerEl: HTMLDivElement | null = null;
  private unreadCount = 0;
  private actionPanel: HTMLDivElement | null = null;
  private uiState: ConversationUIState | null = null;
  private cta: Record<string, unknown> | null = null;
  private suggestedOptions: string[] = [];
  private quickReplies: any[] = [];
  private unreadBadge: HTMLSpanElement | null = null;
  private preOpenPanelEl: HTMLDivElement | null = null;
  private configLoadPromise: Promise<void> | null = null;
  private configLoadApplied = false;
  private suggestionHistory: SmartButton[] = [];
  private preOpenDismissed = false;
  private preOpenShownCount = 0;

  /** Pre-open panel budget: at most once per tab session per tenant,
   *  and a dismissal is remembered for the session — previously the
   *  panel re-appeared on every page load and proactive prompts
   *  overrode an explicit dismissal. */
  private preOpenStorageKey(kind: 'shown' | 'dismissed'): string {
    return `burflow_preopen_${kind}_${this.config.tenantId || 'site'}`;
  }
  private preOpenSessionGet(kind: 'shown' | 'dismissed'): string | null {
    try { return window.sessionStorage.getItem(this.preOpenStorageKey(kind)); } catch { return null; }
  }
  private preOpenSessionSet(kind: 'shown' | 'dismissed', value: string): void {
    try { window.sessionStorage.setItem(this.preOpenStorageKey(kind), value); } catch { /* private mode */ }
  }
  private preOpenCapped(): boolean {
    if (this.preOpenDismissed || this.preOpenSessionGet('dismissed') === '1') {
      this.preOpenDismissed = true;
      return true;
    }
    return this.preOpenShownCount >= 1 || this.preOpenSessionGet('shown') === '1';
  }
  private markPreOpenShown(): void {
    this.preOpenShownCount += 1;
    this.preOpenSessionSet('shown', '1');
  }
  private markPreOpenDismissed(): void {
    this.preOpenDismissed = true;
    this.preOpenSessionSet('dismissed', '1');
  }
  private preOpenQuestionEl: HTMLDivElement | null = null;
  private preOpenStatusEl: HTMLSpanElement | null = null;
  private preOpenEscapeEl: HTMLButtonElement | null = null;
  // fe1953: the ONE auto-dismiss timer for the pre-open panel, owned
  // so each show replaces the previous window instead of stacking.
  private preOpenAutoDismissTimer: ReturnType<typeof setTimeout> | null = null;
  // fe2053: the pending auto-dismiss action (proactive expiry vs
  // plain dismiss), kept alongside the timer so a focus-deferred
  // dismiss still runs the action its show armed.
  private preOpenAutoDismissAction: (() => void) | null = null;
  private behaviorTracker: BehaviorTracker | null = null;
  private proactivePrompt: ProactivePrompt | null = null;
  /** Consent banner (2026-12-31): the visitor's stored choice, the
   *  fixed prompt card shown once while undecided, the in-chat panel
   *  reopened from the footer privacy link, and the watch that hides
   *  the card if the site's own banner decides first. */
  private consentChoice: ConsentChoice | null = null;
  /** Tenant identity for consent storage only (groupC jan2):
   *  data-token embeds mount with no tenantId, so the stored
   *  choice fell back to the shared 'site' key — one business's
   *  decision silently deciding for another tenant on the same
   *  origin. Remote config now names the tenant; adopt it here
   *  without touching session/transport identity. */
  private consentTenantId: string | undefined = undefined;
  private consentCardEl: HTMLDivElement | null = null;
  private consentPanelEl: HTMLDivElement | null = null;
  private consentRowEl: HTMLDivElement | null = null;
  private consentWatchTimer: ReturnType<typeof setInterval> | null = null;
  private widgetOpenedOnce = false;
  private handoffEl: HTMLDivElement | null = null;
  private handoffShown = false;
  private handoffDismissed = false;
  private takeoverEl: HTMLDivElement | null = null;
  private takeoverShown = false;
  private placeholderInterval: ReturnType<typeof setInterval> | null = null;
  /** Language the visitor is actually chatting in, detected from
   *  their own typed messages (Roman Urdu included). The reply and
   *  chips already switch with the visitor; the rotating composer
   *  placeholder read only the tenant-configured locale, so it kept
   *  rotating English after a Roman Urdu switch (VM visual
   *  2026-12-31). Null = follow the configured locale. */
  private visitorLocale: string | null = null;
  /** Explicit visitor pick from the header language selector. Wins
   *  over the tenant locale (incl. every remote-config poll) and is
   *  remembered per tenant; null = tenant locale rules. */
  private localeOverride: string | null = null;
  private languageSelectEl: HTMLSelectElement | null = null;
  /** Pointer is over / pressed inside the pre-open panel: its
   *  auto-dismiss must defer, never collapse under the visitor's
   *  cursor mid-click (VM visual 2026-12-31: popup collapsed and
   *  ate the first chip click). */
  private preOpenPointerInside = false;
  private preOpenPointerDown = false;
  private autoOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private autoOpenFired = false;
  private headerLogoEl: HTMLImageElement | null = null;
  private charCounterEl: HTMLDivElement | null = null;
  /** Visually-hidden over-limit reason, aria-describedby target for the
   *  input past 2000 chars. The threshold announcement is one-shot and
   *  the visual counter is aria-hidden, so without this an SR user who
   *  tabs away and back hears only "invalid" with no stated reason. */
  private inputLimitErrorEl: HTMLDivElement | null = null;
  /** Char-limit band last announced: 0 ok, 1 >1500, 2 >1900, 3 >2000.
   *  Announcements fire only when the band rises, so typing past 1500
   *  does not make the screen reader speak the count every keystroke;
   *  dropping back down re-arms the higher bands. */
  private charLimitBand = 0;
  private footerEl: HTMLDivElement | null = null;
  /** Composer wrapper: floating notices (connection error, busy)
   *  dock in-flow directly above it while the chat is open so they
   *  can never cover the input (design-defects-0232). */
  private inputAreaEl: HTMLDivElement | null = null;
  /** The primaryColor from the embed data-attribute — preserved over remote config. */
  private embedPrimaryColor: string | null = null;
  /** Long-lived SSE stream of takeover events (TAKEOVER_STARTED / OPERATOR_MESSAGE / TAKEOVER_ENDED). */
  private takeoverEventsController: AbortController | null = null;
  private takeoverEventsSubscribed = false;
  /** ops2353: pending SSE resubscribe after a drop + its backoff
   *  count. Cancelled on unmount / session rebind so a dead widget
   *  or abandoned session never reconnects. */
  private takeoverReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sseReconnectFailures = 0;
  /** Polls GET /api/chat/history for operator messages during a human takeover. */
  private agentPollTimer: ReturnType<typeof setTimeout> | null = null;
  private agentPollController: AbortController | null = null;
  /** lat0053: the one in-flight history poll, if any — the tick
   *  and visibilitychange returns join it instead of stacking a
   *  second (potentially hung) history socket. */
  private agentPollInFlight: Promise<boolean> | null = null;
  /** fe1853: controller of the current history-poll attempt, so a
   *  session change (Restart / token upgrade) can abort the attempt
   *  bound to the old session instead of letting it settle into the
   *  new conversation. Identity-checked on settle: a newer attempt
   *  may already have replaced it. */
  private agentPollAttemptController: AbortController | null = null;
  private agentPollFailures = 0;
  private sseConnected = false;
  private configPollTimer: ReturnType<typeof setTimeout> | null = null;
  /** lat0032: the one in-flight remote-config fetch, if any —
   *  poll ticks / token refreshes join it instead of piling a
   *  second hung socket onto the connection pool. */
  private configFetchInFlight: Promise<void> | null = null;
  private configFetchController: AbortController | null = null;
  private boundVisibilityPoll = (): void => {
    // Returning to the tab: catch up on operator messages immediately
    // instead of waiting out the hidden-tab poll delay.
    if (typeof document !== 'undefined' && !document.hidden && this.agentPollTimer) {
      this.pollForAgentMessages();
    }
  };
  /** Visible banner shown when the widget cannot reach the backend. */
  private connectionErrorEl: HTMLDivElement | null = null;
  /** fe0553: true while the banner shows the localized default copy, so
   *  a remote-config locale change can re-render it; caller-supplied
   *  copy is never clobbered. */
  private connectionErrorLocalized = false;
  /** fe1553: visible busy notice for a blocked send (chip/teaser/card/
   *  typed while a turn streams or another tab holds the send lock).
   *  The SR announcer alone left sighted visitors with a teaser that
   *  closed and no reply or explanation (VM visual 2026-12-28). */
  private busyNoticeEl: HTMLDivElement | null = null;
  private busyNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  /** fe1753: i18n key behind the visible busy notice, so a late
   *  remote-config locale change can relocalize it in place. */
  private busyNoticeKey: string | null = null;
  /** A4: body-level visually-hidden polite announcer. The messages log
   *  (role="log", aria-relevant="additions") never reliably announces a
   *  streamed reply because tokens mutate text inside an existing node,
   *  and while closed the container (with the log) is detached from the
   *  document entirely. This announcer speaks the final plain text once
   *  at completion instead — never token-by-token. */
  private srAnnouncerEl: HTMLDivElement | null = null;
  private srAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Clears the announcer text after the SR has picked it up, so the
   *  last reply/status does not persist in the DOM/a11y tree as a
   *  stale duplicate of the bubble (visual-0953 Notifications region). */
  private srAnnounceClearTimer: ReturnType<typeof setTimeout> | null = null;
  /** Message ids already announced, so a repeat update of a finished
   *  reply does not speak it twice. */
  private announcedMessageIds = new Set<string>();
  /** A2: inline box saved before the first visualViewport keyboard
   *  adjustment, restored exactly when the keyboard closes. */
  private keyboardSavedBox: Array<{ prop: string; value: string; priority: string }> | null = null;
  private boundVisualViewport = (): void => this.handleVisualViewport();
  /** fe0253: which side of the 640px layout breakpoint the container's
   *  inline box was built for. getContainerStyles bakes the mobile box
   *  (left/right:10px, width:auto) or the desktop box (380px corner
   *  panel) into the inline style, and the stylesheet media query only
   *  rescues wide->narrow — narrow->wide (rotate to landscape, unfold,
   *  exit split-screen, widen the window) kept the mobile box and the
   *  panel stretched edge-to-edge for the rest of the session. */
  private mobileLayout: boolean | null = null;
  private boundViewportResize = (): void => {
    if (typeof window === 'undefined') return;
    const narrow = window.innerWidth < 640;
    // Same breakpoint: leave the inline box alone — the visualViewport
    // keyboard adjustment lives in it and must not flicker away.
    if (narrow === this.mobileLayout) return;
    this.mobileLayout = narrow;
    this.updateBubbleAndContainerStyles();
  };
  /** True only when the visitor explicitly clicked "Talk to a human" + confirmed dialog.
   *  Guards against the backend returning humanTakeover:true on a stale session or
   *  the SSE stream pushing TAKEOVER_STARTED for a session that was already in
   *  human_takeover state from a prior page load. */
  private humanTakeoverRequested = false;
  private humanRequestInFlight = false;
  /** fe1753: conversation generation owning the in-flight human
   *  request — a stale settle may only clear its own latch. */
  private humanRequestGeneration: number | null = null;
  private lastAgentSeq = 0;
  /** Per-tab identity for the cross-tab send lock (P1-5). Persisted in
   *  sessionStorage so a hard refresh mid-turn reclaims its OWN lock
   *  instead of treating it as another tab's and silently dropping
   *  sends for the lock's 95s TTL (chip-no-reply 2026-12-26: chip
   *  click after refresh got no reply, typed ~2min later worked).
   *  sessionStorage is per-tab, so distinct tabs still contend; only
   *  a duplicated tab (which copies sessionStorage) shares the id. */
  private tabId = ChatWidget.resolveTabId();
  private static resolveTabId(): string {
    try {
      const existing = window.sessionStorage.getItem('cw_tab_id');
      if (existing) return existing;
      const minted = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem('cw_tab_id', minted);
      return minted;
    } catch {
      return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }
  /** Idempotency key claimed with the send lock for the in-flight turn. */
  private activeIdempotencyKey: string | null = null;
  /** Message ids removed locally (try-again error bubble) — merge-before-
   *  write must not resurrect them from another tab's stored copy. */
  private removedMessageIds = new Set<string>();
  private handoffSubmitting = false;
  /** fe1753: conversation generation owning the in-flight handoff
   *  submit — a stale settle may only clear its own latch. */
  private handoffSubmittingGeneration: number | null = null;
  private boundStorageSync = (e: StorageEvent) => this.handleStorageSync(e);
  /** fe0253: the host supplied the session identity — another tab's
   *  cw_session_* write must never rebind this tab away from it.
   *  Storage-managed sessions (the autoinit shape) adopt a reset
   *  from another tab instead of keeping the deleted conversation. */
  private hostProvidedSessionId = false;
  private localeOverrideKey(): string {
    return `cw_locale_${this.config.tenantId || 'site'}`;
  }

  /** Visitor picked a language in the header selector: chrome,
   *  direction (RTL for ar/ur), placeholders and starter chips all
   *  follow at once, and the pick is remembered per tenant. The
   *  tenant's configured locale is untouched server-side; clearing
   *  back to it happens by picking it in the same selector. */
  private setLocaleOverride(locale: string): void {
    if (locale !== 'ur-latn' && !(LOCALES as readonly string[]).includes(locale)) return;
    this.localeOverride = locale;
    this.visitorLocale = null;
    this.config.locale = locale;
    try { window.localStorage.setItem(this.localeOverrideKey(), locale); } catch { /* private mode */ }
    if (this.languageSelectEl) this.languageSelectEl.value = locale;
    this.applyLocaleChrome();
    this.updateHeaderText();
    this.refreshComposerPlaceholder();
  }

  /** Locale for visitor-facing composer copy: an explicit selector
   *  pick first, then the language the visitor is chatting in, then
   *  the tenant-configured locale. */
  private composerLocale(): string {
    return this.localeOverride || this.visitorLocale || this.config.locale || 'en';
  }

  /** Track the visitor's chat language from their own typed message
   *  so composer copy follows the switch the reply already made.
   *  A clear English message hands control back to the configured
   *  locale; an ambiguous one (bare price, email, "ok") changes
   *  nothing. Tenant chip copy never reaches here — chips are the
   *  business's words, not the visitor's language signal. */
  private noteVisitorMessageLanguage(text: string): void {
    const detected = formLocaleForVisitorMessage(text);
    let next = this.visitorLocale;
    if (detected) {
      next = detected;
    } else if (this.visitorLocale && this.visitorLocale !== 'en') {
      const englishHits = (text.toLowerCase()
        .match(/\b(the|what|how|can|you|please|price|much|does|do|is|are|i|want|need|book|buy|show|tell|me|my|your|this|that|for|and|with)\b/g) || []).length;
      if (englishHits >= 3) next = null;
    }
    if (next === this.visitorLocale) return;
    this.visitorLocale = next;
    this.syncLanguageSelect();
    this.refreshComposerPlaceholder();
  }

  /** The header selector must show the language the chat is
   *  actually in: replies/placeholder switched to Roman Urdu from
   *  the visitor's typed message while the selector still read
   *  "English" (live 2026-12-31, hunt-0553 persisted profile).
   *  Display sync only — no explicit override is set or persisted,
   *  and an explicit pick (which outranks visitorLocale in
   *  composerLocale) is never clobbered. Every path that changes
   *  visitorLocale (typed, restored transcript, restart, cross-tab
   *  merge) must land here or the selector lies in one direction. */
  private syncLanguageSelect(): void {
    if (this.languageSelectEl) {
      this.languageSelectEl.value = detectLocale(this.composerLocale());
    }
  }

  /** Repaint the composer placeholder in the current composer locale
   *  right away (the 3s rotation only ticks while unfocused, and a
   *  just-sent visitor is focused with an empty composer). Never
   *  touch a draft. */
  private refreshComposerPlaceholder(): void {
    if (this.inputEl && !this.inputEl.value && this.placeholders.length) {
      this.inputEl.placeholder = this.placeholders[0];
      this.inputEl.setAttribute('aria-label', t('input.label', this.composerLocale()));
    }
  }

  private get placeholders(): string[] {
    const type = canonicalWidgetTypeText(this.businessProfile);
    const locale = this.composerLocale();
    // Store signals beyond businessType: many tenants only have industry
    // or store-flavoured greeting/starters (WagBreeze showed SaaS
    // placeholders despite store chips). myshopify host counts too.
    const storeText = [
      this.config.greeting || '',
      ...(this.config.starterOptions || []),
      ...((this.config.suggestedActions || []).map((a: any) => a?.label || '')),
      typeof location !== 'undefined' ? location.hostname : '',
    ].join(' ').toLowerCase();
    const looksLikeStore = /shipping|delivery|returns?|exchange|size|cart|checkout|order|myshopify/.test(storeText);
    // A specific non-store vertical (homepage SaaS tenant: type
    // ecommerce, industry SaaS) must win over store-flavoured words in
    // greeting/starters — otherwise SaaS visitors rotate through
    // "How fast is delivery?" / return-policy placeholders.
    if (/saas|software|platform|tech/.test(type)) {
      return [t('placeholder.saas_0', locale), t('placeholder.saas_1', locale), t('placeholder.saas_2', locale), t('placeholder.saas_3', locale)];
    }
    if (/clinic|dental|healthcare|hospital/.test(type)) {
      return [t('placeholder.clinic_0', locale), t('placeholder.clinic_1', locale), t('placeholder.clinic_2', locale), t('placeholder.clinic_3', locale)];
    }
    // Every named vertical gets its own rotation; restaurant,
    // education and real-estate tenants previously fell through to
    // the default set ("Book a demo..." / "What products…"), and a
    // consultant got the SaaS set (demo/integrations).
    if (/restaurant|cafe|bistro|diner|bakery|food/.test(type)) {
      return [t('placeholder.restaurant_0', locale), t('placeholder.restaurant_1', locale), t('placeholder.restaurant_2', locale), t('placeholder.restaurant_3', locale)];
    }
    if (/education|school|university|college|academy|institute|tutoring|courses/.test(type)) {
      return [t('placeholder.education_0', locale), t('placeholder.education_1', locale), t('placeholder.education_2', locale), t('placeholder.education_3', locale)];
    }
    if (/realestate|property|realtor|letting|rentals/.test(type)) {
      return [t('placeholder.realestate_0', locale), t('placeholder.realestate_1', locale), t('placeholder.realestate_2', locale), t('placeholder.realestate_3', locale)];
    }
    if (/consulting|consultant|agency|legal|lawfirm|accounting|services|salon|spa|repair|cleaning|fitness|gym/.test(type)) {
      return [t('placeholder.services_0', locale), t('placeholder.services_1', locale), t('placeholder.services_2', locale), t('placeholder.services_3', locale)];
    }
    if (/ecommerce|retail|store|shop|medical|pharma|petsupplies|^pet$|^beauty$|^home$/.test(type) || looksLikeStore) {
      return [t('placeholder.ecommerce_0', locale), t('placeholder.ecommerce_1', locale), t('placeholder.ecommerce_2', locale), t('placeholder.ecommerce_3', locale)];
    }
    return [t('placeholder.default_0', locale), t('placeholder.default_1', locale), t('placeholder.default_2', locale), t('placeholder.default_3', locale)];
  }
  private boundDismissPreOpen = (e: Event) => {
    // fe1553: an outside click can only dismiss a panel that is
    // actually showing. Dismissing the still-hidden panel (any page
    // click in the first 2s, before the show timer) wrote
    // display/visibility/pointer-events suppression !important that
    // the show timer's plain display:flex could not undo, while the
    // timer still consumed the once-per-session shown cap — the
    // teaser never appeared for that visitor.
    if (this.preOpenPanelEl
      && this.preOpenPanelEl.style.getPropertyValue('display') === 'flex'
      && !this.preOpenPanelEl.contains(e.target as Node)) {
      this.dismissPreOpenPanel();
    }
  };

  constructor(config: WidgetConfig) {
    // Singleton guard: if another widget instance already exists on this page,
    // tear it down before mounting a fresh one.
    if (typeof window !== 'undefined') {
      const prev = (window as any).__BurFlowWidgetInstance as ChatWidget | undefined;
      if (prev && prev !== this) {
        prev.destroy();
      }
    }
    this.config = { ...DEFAULT_CONFIG, ...this.normalizeAliases(config) };
    // Resolve effective locale: data-lang > document.lang > browser > 'en'.
    // fe0153: decide from the RAW config, not the merged one —
    // DEFAULT_CONFIG fills locale:'en', so testing the merged value
    // treated an explicit data-lang="en" override as unset and
    // auto-detected Arabic/Urdu from the host page instead.
    if (!config.locale) {
      const docLang = typeof document !== 'undefined' ? document.documentElement?.lang?.toLowerCase().slice(0, 2) : undefined;
      if (docLang && (LOCALES as readonly string[]).includes(docLang)) {
        this.config.locale = docLang;
      } else if (typeof navigator !== 'undefined') {
        const navLang = navigator.language?.toLowerCase().slice(0, 2);
        if (navLang && (LOCALES as readonly string[]).includes(navLang)) {
          this.config.locale = navLang;
        }
      }
    }
    // A returning visitor's explicit language pick outranks the
    // tenant locale from the first paint (no English flash, then a
    // flip when remote config lands). Validated against the known
    // catalogs — stored values are visitor-controlled.
    try {
      const storedLocale = window.localStorage.getItem(this.localeOverrideKey());
      if (storedLocale && (storedLocale === 'ur-latn'
        || (LOCALES as readonly string[]).includes(storedLocale))) {
        this.localeOverride = storedLocale;
        this.config.locale = storedLocale;
      }
    } catch { /* localStorage unavailable */ }
    this.config.primaryColor = ensureWhiteTextContrast(this.config.primaryColor);
    this.config.accentColor = ensureWhiteTextContrast(this.config.accentColor);
    this.embedPrimaryColor = config.primaryColor ? this.config.primaryColor : null;
    this.hostProvidedSessionId = Boolean(this.config.sessionId);
    this.restoreSessionId();
    this.businessProfile = this.deriveBusinessProfileFromConfig();
  }

  private normalizeAliases(remote: Partial<WidgetConfig>): Partial<WidgetConfig> {
    const merged: Partial<WidgetConfig> = { ...remote };
    if (merged.themeMode !== undefined && merged.theme === undefined) merged.theme = merged.themeMode;
    if (merged.widgetPosition !== undefined && merged.position === undefined) {
      merged.position =
        merged.widgetPosition === 'right' ? 'bottom-right'
        : merged.widgetPosition === 'left' ? 'bottom-left'
        : merged.widgetPosition;
    }
    if (merged.greetingText !== undefined && merged.greeting === undefined) merged.greeting = merged.greetingText;
    // Embed snippets historically used data-position="right"|"left".
    if ((merged.position as string) === 'right') merged.position = 'bottom-right';
    if ((merged.position as string) === 'left') merged.position = 'bottom-left';
    return merged;
  }

  private injectStyles(): void {
    if (document.getElementById('cw-widget-styles')) return;
    const style = document.createElement('style');
    style.id = 'cw-widget-styles';
    style.textContent = `
      /* Embed widget must not depend on host-page CSS resets: without
         border-box, width:100% + padding rows (teaser options, escape
         link, welcome cards) overflow their panel and overflow:hidden
         clips the last flex item — the teaser chevron on both live
         sites (VM visual 2026-12-25 05:53, Team4 0632). */
      .cw-bubble, .cw-bubble *, .cw-container, .cw-container *, .cw-preopen-panel, .cw-preopen-panel *, .cw-consent-card, .cw-consent-card * { box-sizing:border-box !important; }
      /* Card row fits inside the panel: cards share the row width
         equally, never clip at the right edge, no scrollbar. */
      @keyframes cw-blink { 0%,100%{opacity:1} 50%{opacity:0} }
      @keyframes cw-pulse { 0%,100%{opacity:0.4} 50%{opacity:1} }
      @keyframes cw-slide-up { from{opacity:0;transform:translateY(20px)} to{opacity:1;transform:translateY(0)} }
      @keyframes cw-slide-in { from{opacity:0;transform:translateX(20px) scale(0.95)} to{opacity:1;transform:translateX(0) scale(1)} }
      @keyframes cw-bubble-pulse { 0%,100%{box-shadow:0 8px 32px rgba(0,98,72,0.45),0 2px 8px rgba(0,0,0,0.1)} 50%{box-shadow:0 8px 40px rgba(0,98,72,0.6),0 2px 12px rgba(0,0,0,0.15)} }
      .cw-bubble { max-width:min(248px,calc(100vw - 32px)) !important; box-sizing:border-box !important; } .cw-bubble-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; } .cw-bubble-icon { flex-shrink:0; display:flex; } .cw-bubble { background:linear-gradient(135deg,var(--cw-primary-color,#006248) 0%,var(--cw-primary-color,#004d38) 100%); }
      .cw-send { background:linear-gradient(135deg,var(--cw-primary-color,#006248) 0%,var(--cw-primary-color,#004d38) 100%); }
      .cw-header { background: var(--burflow-header-bg, var(--cw-primary-color, #006248)) !important; }
      .cw-bubble:hover { transform:scale(1.05) !important; box-shadow:0 12px 40px color-mix(in srgb, var(--cw-primary-color,#006248) 55%, transparent) !important; }
      .cw-send:hover { transform:scale(1.05) !important; box-shadow:0 6px 24px color-mix(in srgb, var(--cw-primary-color,#006248) 40%, transparent) !important; }
      .cw-action-button:active { transform:scale(0.96) !important; box-shadow:none !important; }
      html.cw-widget-open .cw-bubble { display:none !important; visibility:hidden !important; opacity:0 !important; pointer-events:none !important; }
      html.cw-widget-open .cw-preopen-panel { display:none !important; visibility:hidden !important; opacity:0 !important; pointer-events:none !important; }
      /* Consent card yields to the open chat (never blocks it) and
         returns on close while still undecided. */
      html.cw-widget-open .cw-consent-card { display:none !important; visibility:hidden !important; opacity:0 !important; pointer-events:none !important; }
      .cw-bubble-hidden { display:none !important; visibility:hidden !important; opacity:0 !important; pointer-events:none !important; }
      .cw-container { display:none !important; flex-direction:column !important; overflow:hidden !important; width:min(380px,calc(100vw - 24px)) !important; max-width:min(380px,calc(100vw - 24px)) !important; }
      .cw-messages { flex:1 1 0 !important; min-height:0 !important; overflow-y:auto !important; }
      .cw-input-area { flex-shrink:0 !important; }
      .cw-action-panel { flex-shrink:0 !important; }
      .cw-takeover { flex-shrink:0 !important; }
      .cw-handoff { flex-shrink:1 !important; min-height:0 !important; max-height:min(38%,300px) !important; overflow-y:auto !important; overscroll-behavior:contain !important; }
      .cw-header { flex-shrink:0 !important; }
      .cw-handoff-close { flex-shrink:0 !important; width:44px !important; height:44px !important; min-width:44px !important; display:grid !important; place-items:center !important; border:1px solid #E5E7EB !important; border-radius:999px !important; background:#fff !important; color:#374151 !important; font-size:18px !important; line-height:1 !important; cursor:pointer !important; font-family:inherit !important; }
      .cw-handoff-dismiss { display:block !important; width:100% !important; margin-top:10px !important; padding:9px 12px !important; min-height:44px !important; border:1px solid #E5E7EB !important; border-radius:10px !important; background:#fff !important; color:#374151 !important; font-size:13px !important; font-weight:500 !important; cursor:pointer !important; font-family:inherit !important; }
      .cw-input:focus { border-color:var(--cw-primary-color,#006248) !important; box-shadow:0 0 0 3px color-mix(in srgb, var(--cw-primary-color,#006248) 12%, transparent) !important; background:#fff !important; }
      .cw-preopen-panel { border:1.5px solid #E8F5E9 !important; box-shadow:0 20px 60px rgba(0,98,72,0.12),0 4px 20px rgba(0,0,0,0.06) !important; }
      .cw-preopen-pill { background:color-mix(in srgb, var(--cw-primary-color,#006248) 10%, white) !important; color:var(--cw-primary-color,#006248) !important; border:1px solid color-mix(in srgb, var(--cw-primary-color,#006248) 20%, white) !important; }
      .cw-preopen-pill:hover { background:var(--cw-primary-color,#006248) !important; color:#fff !important; }
      /* Assistant message row — stacked column so chips render below the bubble */
      .cw-message-assistant { display:flex !important; flex-direction:column !important; align-items:flex-start !important; width:100% !important; margin-bottom:12px; }
      .cw-message-user { display:flex !important; flex-direction:column !important; align-items:flex-end !important; width:100% !important; margin-bottom:12px; }
      .cw-message-user .cw-message-bubble { align-self:flex-end !important; margin-inline-start:auto !important; }
      .cw-message-assistant .cw-message-bubble { max-width:85%; align-self:flex-start; background-color:#f3f4f6; border-radius:12px; padding:10px 14px; }
      /* Quick Reply Container attached UNDER the message */
      .cw-message-chips { display:flex !important; flex-wrap:wrap !important; gap:6px !important; margin-top:8px !important; width:100% !important; justify-content:flex-start !important; }
      /* Individual Chip Styling */
      .cw-chip { display:inline-flex; align-items:center; padding:5px 10px; border-radius:14px; font-size:11px; font-weight:500; cursor:pointer; white-space:nowrap; border:1px solid #d1d5db; background-color:#ffffff; transition:all 0.2s ease; }
      .cw-chip-demo, .cw-chip-sales { background-color:var(--cw-primary-color,#006248); color:#fff; border-color:var(--cw-primary-color,#006248); }
      .cw-chip-pricing { background-color:#ecfdf5; border-color:#a7f3d0; color:#065f46; }
      .cw-chip-features, .cw-chip-support { background-color:#eff6ff; border-color:#bfdbfe; color:#1e40af; }
      .cw-chip-qualification { background-color:#fffbeb; border-color:#fde68a; color:#92400e; }
      .cw-chip-competitor { background-color:#faf5ff; border-color:#e9d5ff; color:#6b21a8; }
      .cw-chip-security { background-color:#ecfdf5; border-color:#a7f3d0; color:#065f46; }
      .cw-chip-followup { background-color:#f9fafb; border-color:#e5e7eb; color:#6b7280; }
      /* Welcome action cards */
      .cw-welcome-cards { display:flex; flex-direction:column; gap:6px; padding:2px 0 6px; }
      .cw-welcome-card { display:flex; align-items:center; gap:10px; padding:10px 12px; border:1.5px solid #E8ECF1; border-radius:12px; background:#fff; cursor:pointer; transition:all 0.2s cubic-bezier(0.16,1,0.3,1); text-align:start; font-family:inherit; width:100%; }
      .cw-welcome-card:hover { border-color:#A5D6A7; background:#F0FAF4; transform:translateY(-1px); box-shadow:0 4px 16px rgba(0,98,72,0.08); }
      .cw-welcome-card:active { transform:translateY(0); box-shadow:none; }
      .cw-welcome-card-icon { width:32px; height:32px; display:grid; place-items:center; border-radius:10px; background:color-mix(in srgb, var(--cw-primary-color,#006248) 10%, white); color:var(--cw-primary-color,#006248); flex-shrink:0; }
      .cw-welcome-card-icon svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
      .cw-welcome-card-body { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
      .cw-welcome-card-body b { font-size:13px; font-weight:600; color:#1F2937; letter-spacing:-0.01em; line-height:1.35; }
      .cw-welcome-card-body small { font-size:11px; color:#6B7280; line-height:1.35; white-space:normal; overflow:visible; }
      .cw-welcome-card-badge { display:inline-block; padding:2px 6px; border-radius:999px; background:color-mix(in srgb, var(--cw-primary-color,#006248) 10%, white); color:var(--cw-primary-color,#006248); font-size:9px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; margin-bottom:2px; width:fit-content; }
      .cw-welcome-card-arrow { width:16px; height:16px; flex-shrink:0; color:#6B7280; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; transition:transform 0.15s ease, color 0.15s ease; }
      .cw-welcome-card:hover .cw-welcome-card-arrow { transform:translateX(2px); color:#006248; }
      /* Directional chrome mirrors in RTL: dir=rtl flips flex alignment but
         not glyphs — send plane, preopen chevron and welcome arrow point
         toward inline-end, which is left under dir=rtl (Team4 2026-12-25). */
      .cw-container[dir=rtl] .cw-send svg, .cw-preopen-panel[dir=rtl] .cw-preopen-chevron, .cw-container[dir=rtl] .cw-welcome-card-arrow { transform:scaleX(-1); }
      .cw-container[dir=rtl] .cw-welcome-card:hover .cw-welcome-card-arrow { transform:scaleX(-1) translateX(2px); }
      .cw-welcome-section { margin-top:12px; }
      .cw-welcome-section-header { display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; }
      .cw-welcome-section-title { font-size:10px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#374151; }
      .cw-welcome-section-meta { font-size:11px; color:#6B7280; }
      .cw-welcome-escape { display:block; width:100%; padding:6px 0; margin-top:4px; border:0; background:transparent; color:var(--cw-primary-color,#006248); font-size:12px; font-weight:600; font-family:inherit; cursor:pointer; text-align:center; border-radius:8px; transition:background 0.15s ease; }
      .cw-welcome-escape:hover { background:#F0FAF4; }
      .cw-welcome-icon { width:30px; height:30px; display:grid; place-items:center; border-radius:10px; background:color-mix(in srgb, var(--cw-primary-color,#006248) 10%, white); color:var(--cw-primary-color,#006248); margin-bottom:8px; }
      .cw-welcome-icon svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
      html[data-cw-theme='dark'] .cw-container { background:#111827 !important; }
      html[data-cw-theme='dark'] .cw-messages { background:#0F172A !important; }
      html[data-cw-theme='dark'] .cw-input-area { background:#111827 !important; border-top-color:#1F2937 !important; }
      html[data-cw-theme='dark'] .cw-action-panel { background:#0F172A !important; border-top-color:#1F2937 !important; }
      html[data-cw-theme='dark'] .cw-input { background:#1F2937 !important; border-color:#374151 !important; color:#F3F4F6 !important; }
      html[data-cw-theme='dark'] .cw-card { background:#1F2937 !important; border-color:#374151 !important; color:#E5E7EB !important; }
      html[data-cw-theme='dark'] .cw-msg-user { background:var(--cw-primary-color,#006248) !important; color:#fff !important; }
      html[data-cw-theme='dark'] .cw-bubble-label { color:#E5E7EB !important; }
      html[data-cw-theme='dark'] .cw-preopen-panel { background:#1F2937 !important; border-color:#374151 !important; }
      html[data-cw-theme='dark'] .cw-preopen-panel div { color:#E5E7EB !important; }
      html[data-cw-theme='dark'] .cw-highlight { background: rgba(255,255,255,0.1) !important; }
      html[data-cw-theme='dark'] .cw-welcome-card:hover { background: #2a2a2a; }
      html[data-cw-theme='dark'] .cw-welcome-card:focus { outline-color: #60a5fa; }
      html[data-cw-theme='dark'] .cw-msg-chip:hover { background: #3b3b3b; }
      html[data-cw-theme='dark'] .cw-msg-chip:focus { outline-color: #60a5fa; }
      html[data-cw-theme='dark'] .cw-typing { background: #2a2a2a; color: #d1d5db; }
      html[data-cw-theme='dark'] .cw-msg-agent { background: #1a3a2a; }
      html[data-cw-theme='dark'] .cw-takeover-banner { background: #1a3a2a; color: #d1d5db; }
      html[data-cw-theme='dark'] .cw-handoff-form input { background: #2a2a2a; color: #d1d5db; border-color: #4b5563; }
      html[data-cw-theme='dark'] .cw-chip { background: #2a2a2a; color: #d1d5db; border-color: #4b5563; }
      html[data-cw-theme='dark'] .cw-chip:hover { background: #3b3b3b; }
      html[data-cw-theme='dark'] .cw-message-bubble { color: #e5e7eb; }
      html[data-cw-theme='dark'] .cw-message-content a { color: #93c5fd !important; }
      /* fe0753: dark backgrounds flip via !important above, but the
         small muted/brand text on them kept inline light-theme colours
         (pre-open brand #111827 on #1F2937 = 1.21:1, escape primary
         1.99:1, muted #6B7280 3.0–3.7:1, citation links 3.26:1 — all
         under AA 4.5:1). Overrides need !important: inline styles win
         over plain stylesheet rules, which is why the old .cw-msg-time
         dark rule never applied. #9CA3AF is ≥5.78:1 on every dark
         surface here; links reuse the dark message-link blue. */
      html[data-cw-theme='dark'] .cw-preopen-brand { color:#E5E7EB !important; }
      html[data-cw-theme='dark'] .cw-preopen-status, html[data-cw-theme='dark'] .cw-preopen-close,
      html[data-cw-theme='dark'] .cw-preopen-chevron, html[data-cw-theme='dark'] .cw-footer span,
      html[data-cw-theme='dark'] .cw-char-counter, html[data-cw-theme='dark'] .cw-citations,
      html[data-cw-theme='dark'] .cw-msg-time { color:#9CA3AF !important; }
      html[data-cw-theme='dark'] .cw-preopen-escape, html[data-cw-theme='dark'] .cw-citations a { color:#93C5FD !important; }
      html[data-cw-theme='dark'] .cw-consent-card, html[data-cw-theme='dark'] .cw-consent-panel { background:#1F2937 !important; border-color:#374151 !important; }
      html[data-cw-theme='dark'] .cw-consent-title { color:#E5E7EB !important; }
      html[data-cw-theme='dark'] .cw-consent-body { color:#D1D5DB !important; }
      html[data-cw-theme='dark'] .cw-consent-state, html[data-cw-theme='dark'] .cw-consent-link { color:#9CA3AF !important; }
      html[data-cw-theme='dark'] .cw-consent-decline { background:#111827 !important; color:#E5E7EB !important; border-color:#4B5563 !important; }
      /* fe0953: ::placeholder was never styled, so the rotating
         example questions and the handoff field hints rendered in
         the UA default grey (Chrome #757575, Firefox opacity 0.54
         on top): 4.37:1 on the light input bg #F8F9FB and 3.19:1
         on the dark composer bg #1F2937, under AA 4.5:1 for this
         small text. Explicit colours + opacity:1; the handoff
         panel stays light in dark theme (inline #fff/#F8F9FB, no
         dark override), so only the composer placeholder flips. */
      .cw-input::placeholder, .cw-handoff-input::placeholder { color:#4B5563 !important; opacity:1 !important; }
      html[data-cw-theme='dark'] .cw-input::placeholder { color:#9CA3AF !important; opacity:1 !important; }
      @media (max-width:640px) {
        .cw-container { left:10px !important; right:10px !important; bottom:10px !important; width:auto !important; height:min(70dvh, 600px) !important; max-height:calc(100dvh - 20px) !important; border-radius:20px !important; }
        .cw-container .cw-header { border-radius:20px 20px 0 0 !important; }
        .cw-bubble { bottom:calc(16px + env(safe-area-inset-bottom,0px)) !important; max-width:min(200px,calc(100vw - 32px)) !important; padding:0 14px !important; height:46px !important; }
        .cw-preopen-panel { bottom:72px !important; left:auto !important; right:16px !important; max-width:264px !important; border-radius:14px !important; }
        .cw-preopen-pill { padding:8px 12px !important; font-size:12.5px !important; }
        .cw-header { padding:10px 12px !important; }
        .cw-header .cw-logo { width:28px !important; height:28px !important; }
        .cw-messages { padding:12px 12px !important; gap:10px !important; }
        .cw-input-area { padding:0 12px !important; }
        .cw-input { padding:8px 10px !important; font-size:16px !important; min-height:44px !important; border-radius:12px !important; }
        .cw-send { width:44px !important; height:44px !important; border-radius:12px !important; }
        .cw-action-panel { padding:8px 12px 6px !important; gap:8px !important; }
        .cw-welcome-card { padding:8px 10px !important; gap:8px !important; }
        .cw-welcome-card-icon { width:28px !important; height:28px !important; border-radius:9px !important; }
        .cw-welcome-card-body b { font-size:12.5px !important; }
        .cw-welcome-card-body small { font-size:11px !important; }
      }
      @media (hover: none) { .cw-msg-time { opacity: 0.9 !important; } }
      /* Keyboard focus must be visible on every widget control — inline
         styles set outline:none / border:none on several of them. */
      .cw-bubble:focus-visible, .cw-container button:focus-visible, .cw-container a:focus-visible,
      .cw-container input:focus-visible, .cw-container textarea:focus-visible,
      .cw-preopen-panel button:focus-visible, .cw-consent-card button:focus-visible,
      .cw-product-cards:focus-visible,
      .cw-messages:focus-visible, .cw-active-card:focus-visible {
        outline:3px solid var(--cw-primary-color,#006248) !important; outline-offset:2px !important; }
      /* fe0853: a primary ring is invisible where the surface behind
         it is primary or dark — header buttons sat on the primary
         header (1:1), and dark-theme surfaces (#111827/#0F172A/
         #1F2937) left #006248 at 1.99–2.41:1, under the WCAG
         1.4.11 3:1 focus-indicator floor. Dark ring reuses the dark
         link blue #93C5FD (>=8.1:1 on every dark surface); header
         ring is white (primary/header-bg are held >=4.5:1 vs white)
         and its equal-specificity rule comes last so dark keeps it. */
      html[data-cw-theme='dark'] .cw-container button:focus-visible,
      html[data-cw-theme='dark'] .cw-container a:focus-visible,
      html[data-cw-theme='dark'] .cw-container input:focus-visible,
      html[data-cw-theme='dark'] .cw-container textarea:focus-visible,
      html[data-cw-theme='dark'] .cw-preopen-panel button:focus-visible,
      html[data-cw-theme='dark'] .cw-consent-card button:focus-visible,
      html[data-cw-theme='dark'] .cw-product-cards:focus-visible,
      html[data-cw-theme='dark'] .cw-messages:focus-visible,
      html[data-cw-theme='dark'] .cw-active-card:focus-visible {
        outline-color:#93C5FD !important; }
      html .cw-container .cw-header button:focus-visible {
        outline-color:#fff !important; }
      /* dash0632: language select + three 44px icon buttons in one
         row left the title/subtitle ~63px in the 380px panel (less
         on a 320px phone), squeezing the AI-disclosure subtitle
         into a narrow column and making the selector read as
         clipped. Wrap instead: identity keeps a readable basis,
         actions drop to their own end-aligned row when they cannot
         share the row. The select also gets the header's white
         keyboard-focus ring — it was the one header control with
         no :focus-visible rule. */
      .cw-header { flex-wrap:wrap !important; row-gap:2px; }
      .cw-header-info { flex:1 1 170px; }
      .cw-header-actions { margin-inline-start:auto; }
      html .cw-container .cw-header select:focus-visible {
        outline:3px solid #fff !important; outline-offset:2px !important; }
      .cw-handoff-input:focus { border-color:var(--cw-primary-color,#006248) !important; box-shadow:0 0 0 3px color-mix(in srgb, var(--cw-primary-color,#006248) 12%, transparent) !important; background:#fff !important; }
      /* Every widget control meets the same 44px target pattern the
         pre-open rows/escape, card ask and CTA already used (Team4
         2026-12-25 22:32): header icons, send, composer, chips,
         handoff and action buttons were 36-40px. */
      .cw-chip { min-height:44px; }
      html[data-cw-theme='dark'] .cw-message-content a { color:#93c5fd !important; }
      @media (max-width:640px) {
        .cw-send { width:44px !important; height:44px !important; }
        /* <16px inputs make iOS Safari zoom the host page on focus. */
        .cw-handoff-input { font-size:16px !important; min-height:44px !important; }
        .cw-preopen-panel { max-width:calc(100vw - 32px) !important; }
        .cw-consent-card { bottom:72px !important; }
        .cw-preopen-panel.cw-preopen-left { left:16px !important; right:auto !important; }
        .cw-preopen-panel.cw-preopen-right { right:16px !important; left:auto !important; }
      }
      @media (prefers-reduced-motion: reduce) {
        .cw-bubble, .cw-container, .cw-container *, .cw-preopen-panel, .cw-preopen-panel *, .cw-consent-card, .cw-consent-card * {
          animation:none !important; transition:none !important; }
        .cw-bubble:hover, .cw-send:hover, .cw-welcome-card:hover, .cw-action-button:active { transform:none !important; }
      }
    `;
    document.head.appendChild(style);
  }

  /** True while this instance owns the mounted DOM (container is
   *  created on mount and nulled on unmount; the closed state only
   *  detaches it). initChatWidget uses this to tell the live
   *  singleton from a stale/destroyed global (fe1853). */
  isMounted(): boolean {
    return Boolean(this.container);
  }

  /** Returns false when the mount was blocked by another widget
   *  already in the DOM, so callers never register/return this
   *  never-mounted instance as the live singleton (fe1853). */
  mount(): boolean {
    if (this.container) return true;
    // Defense-in-depth: if another widget instance already appended a bubble or
    // chat window to the DOM, abort to prevent duplicate launchers/windows on
    // the same page.
    if (document.querySelector('.cw-bubble') || document.querySelector('.cw-container')) return false;
    // Stored consent choice applies before the tracker reads the
    // flag, so a returning visitor's grant/decline is honoured from
    // the first event decision of this page load.
    this.applyStoredConsentChoice();
    this.injectStyles();
    this.applyBrandingVars();
    this.createBubble();
    this.createChatWindow();
    this.setupSrAnnouncer();
    this.setupVisualViewport();
    try { window.addEventListener('resize', this.boundViewportResize); } catch { /* ignore */ }
    this.loadMessages();
    // Cross-tab sync (P1-5): another tab on the same session writes the
    // shared transcript — merge its turns instead of letting the next
    // local save overwrite (wipe) them.
    try { window.addEventListener('storage', this.boundStorageSync); } catch { /* ignore */ }
    if (this.config.widgetToken) {
      this.configLoadPromise = this.fetchRemoteConfig();
      this.startConfigPolling();
    }
    // History polling / takeover events require a credential the API
    // accepts (widget token or API key — a bare tenantId is not auth).
    // In tokenless (data-tenant-id) embeds the token arrives later via
    // fetchTokenInBackground, which starts these then; firing them now
    // would only earn 401s before the exchange completes.
    if (this.hasChatAuth()) {
      this.startAgentPolling();
      this.subscribeTakeoverEvents();
    }
    this.startBehaviorTracking();
    this.maybeShowConsentPrompt();
    return true;
  }

  /**
   * Visitor behavior signals + once-per-session proactive help. The tracker
   * itself enforces consent/opt-out, event caps and privacy rules; events
   * queue until the widget token lands, then flush in one batch.
   */
  private startBehaviorTracking(): void {
    if (this.behaviorTracker) return;
    this.behaviorTracker = new BehaviorTracker({
      apiUrl: this.config.apiUrl,
      tenantId: this.config.tenantId,
      getToken: () => this.config.widgetToken,
      consent: this.config.behaviorConsent,
      behaviorEnabled: this.config.behaviorEnabled,
      proactiveEnabled: this.config.proactiveEnabled,
      isEngaged: () =>
        this.isOpen || this.widgetOpenedOnce || this.messages.some((m) => m.role === 'user'),
      onProactive: (prompt) => this.showProactivePrompt(prompt),
    });
    this.behaviorTracker.start();
  }

  private showProactivePrompt(prompt: ProactivePrompt): void {
    if (this.isOpen || !this.preOpenPanelEl || this.preOpenCapped()) return;
    // A proactive prompt only fires after a grant, so a still-visible
    // consent card is obsolete (site banner granted first): never
    // stack the two cards in the same corner.
    this.hideConsentCard();
    this.markPreOpenShown();
    this.proactivePrompt = prompt;
    if (this.preOpenQuestionEl) this.preOpenQuestionEl.textContent = prompt.message;
    this.renderPreOpenOptions(prompt.options);
    this.revealPreOpenPanel();
    // fe1953: replace the mount teaser timer — left running, it cut
    // this prompt's 20s window short at 12s from mount.
    this.armPreOpenAutoDismiss(20000, () => {
      if (this.proactivePrompt === prompt) {
        this.proactivePrompt = null;
        this.dismissPreOpenPanel();
      }
    });
  }

  /**
   * Consent banner (2026-12-31): the gate collects only after an
   * explicit grant, so the widget itself must offer the grant path —
   * a site without its own consent wiring otherwise gets zero visitor
   * signals forever. One honest prompt per visitor: plain wording of
   * what is counted, Accept/Decline at equal size, no close button
   * with an ambiguous meaning, decline stored and never re-asked,
   * DNT/GPC never prompted, and the choice stays changeable from the
   * footer privacy link. The chat works regardless; the card is
   * non-modal, never steals focus, and hides while the chat is open
   * (html.cw-widget-open rule) instead of blocking it.
   */
  private consentInputs(): ConsentPromptInputs {
    return {
      behaviorEnabled: this.config.behaviorEnabled,
      consentPromptEnabled: this.config.consentPromptEnabled,
      configConsent: this.config.behaviorConsent,
      siteFlag: typeof window !== 'undefined' ? (window as any).BurFlowConsent : undefined,
      storedChoice: this.consentChoice,
      browserOptedOut: browserOptedOut(),
    };
  }

  /** A returning visitor's stored choice wins over a site flag: they
   *  decided explicitly, and a site default must not resurrect
   *  tracking after a decline (or silence a grant). Skipped when the
   *  owner runs their own banner — their flag is then authoritative. */
  private applyStoredConsentChoice(): void {
    this.consentTenantId = this.config.tenantId;
    this.consentChoice = readStoredConsentChoice(this.consentTenantId);
    if (this.consentChoice && this.config.consentPromptEnabled !== false
      && typeof window !== 'undefined') {
      (window as any).BurFlowConsent = this.consentChoice;
    }
  }

  private maybeShowConsentPrompt(): void {
    if (typeof document === 'undefined' || !document.body) return;
    if (!shouldShowConsentPrompt(this.consentInputs())) return;
    if (!this.consentCardEl) {
      this.consentCardEl = this.buildConsentSurface('cw-consent-card');
      const side = this.config.position === 'bottom-left' ? 'left:20px;' : 'right:20px;';
      this.consentCardEl.style.cssText =
        `position:fixed;bottom:76px;${side}z-index:999991;width:calc(100vw - 32px);max-width:320px;box-sizing:border-box;background:#fff;border:1px solid #E5E7EB;border-radius:14px;box-shadow:0 20px 60px rgba(15,23,42,0.12),0 8px 32px rgba(0,0,0,0.06);padding:14px;animation:cw-slide-in 0.3s cubic-bezier(0.16,1,0.3,1);font-family:${WIDGET_FONT_STACK};text-align:start;`;
      document.body.appendChild(this.consentCardEl);
    }
    this.renderConsentSurface(this.consentCardEl);
    this.consentCardEl.style.display = 'block';
    // The site's own banner may decide after we mount (it loads
    // slower, or the visitor answers it first): hide our card the
    // moment an external decision lands instead of double-prompting.
    // Bounded to the card's visible life, like the tracker poll.
    if (!this.consentWatchTimer) {
      this.consentWatchTimer = setInterval(() => {
        const flag = (window as any).BurFlowConsent;
        if (flag === 'granted' || flag === 'denied') this.hideConsentCard();
      }, 1000);
    }
  }

  private hideConsentCard(): void {
    if (this.consentWatchTimer) clearInterval(this.consentWatchTimer);
    this.consentWatchTimer = null;
    if (this.consentCardEl) this.consentCardEl.style.display = 'none';
  }

  /** True while the undecided prompt owns the launcher corner: the
   *  marketing teaser must not stack over a consent decision. */
  private consentPromptVisible(): boolean {
    return Boolean(this.consentCardEl && this.consentCardEl.style.display !== 'none');
  }

  /**
   * One consent surface builder for both homes: the fixed prompt card
   * (chat closed) and the in-chat panel reopened from the footer
   * privacy link (chat open — the fixed card is CSS-hidden then, so
   * the withdraw/grant path needs an inside surface). Same wording,
   * same equal-size buttons either way.
   */
  private buildConsentSurface(className: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', t('consent.title', this.config.locale));
    el.setAttribute('lang', detectLocale(this.config.locale));
    el.setAttribute('dir', dirForLocale(this.config.locale));

    const title = document.createElement('div');
    title.className = 'cw-consent-title';
    title.style.cssText = 'font-size:13.5px;font-weight:700;color:#111827;line-height:1.4;';
    el.appendChild(title);

    const body = document.createElement('p');
    body.className = 'cw-consent-body';
    body.style.cssText = 'margin:6px 0 0;font-size:12.5px;color:#374151;line-height:1.55;';
    el.appendChild(body);

    const state = document.createElement('p');
    state.className = 'cw-consent-state';
    state.style.cssText = 'margin:8px 0 0;font-size:11.5px;color:#6B7280;line-height:1.45;display:none;';
    el.appendChild(state);

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:12px;';
    // Equal prominence: identical size, weight and placement; only
    // the fill differs. No dismiss/close affordance — declining is
    // a first-class answer, not a hunt for a small x.
    const buttonCss = 'flex:1;min-height:44px;padding:10px 12px;border-radius:10px;font-size:13px;font-weight:600;font-family:inherit;cursor:pointer;line-height:1.3;';
    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'cw-consent-decline';
    declineBtn.style.cssText = `${buttonCss}background:#fff;color:#111827;border:1px solid #D1D5DB;`;
    declineBtn.addEventListener('click', () => this.decideConsent('denied'));
    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'cw-consent-accept';
    acceptBtn.style.cssText = `${buttonCss}background:var(--cw-primary-color,#006248);color:#fff;border:1px solid var(--cw-primary-color,#006248);`;
    acceptBtn.addEventListener('click', () => this.decideConsent('granted'));
    row.appendChild(declineBtn);
    row.appendChild(acceptBtn);
    el.appendChild(row);
    return el;
  }

  /** Localized copy + current-state line for one consent surface. */
  private renderConsentSurface(el: HTMLDivElement | null): void {
    if (!el) return;
    const locale = this.config.locale;
    el.setAttribute('aria-label', t('consent.title', locale));
    el.setAttribute('lang', detectLocale(locale));
    el.setAttribute('dir', dirForLocale(locale));
    const title = el.querySelector('.cw-consent-title');
    if (title) title.textContent = t('consent.title', locale);
    const body = el.querySelector('.cw-consent-body');
    if (body) body.textContent = t('consent.body', locale);
    const accept = el.querySelector('.cw-consent-accept');
    if (accept) accept.textContent = t('consent.accept', locale);
    const decline = el.querySelector('.cw-consent-decline');
    if (decline) decline.textContent = t('consent.decline', locale);
    const state = el.querySelector('.cw-consent-state') as HTMLElement | null;
    if (state) {
      // State line only once a choice exists (footer reopen); the
      // first prompt has no state to report.
      state.style.display = this.consentChoice ? 'block' : 'none';
      if (this.consentChoice) {
        state.textContent = t(
          this.consentChoice === 'granted' ? 'consent.state_on' : 'consent.state_off',
          locale,
        );
      }
    }
  }

  /**
   * Record the visitor's decision. Accept flips the grant flag the
   * tracker already polls (collection starts from that moment,
   * nothing before it was measured); decline/withdraw flips it to
   * denied — emit/flush gates stop sends immediately and queued
   * unsent events are dropped so a later re-grant cannot flush
   * revoked signals. Either way the choice persists per tenant and
   * the prompt never auto-shows again.
   */
  private decideConsent(choice: ConsentChoice): void {
    this.consentChoice = choice;
    storeConsentChoice(this.consentTenantId ?? this.config.tenantId, choice);
    if (typeof window !== 'undefined') {
      (window as any).BurFlowConsent = choice;
    }
    if (choice === 'denied') this.behaviorTracker?.dropQueuedEvents();
    const focusWasInCard = Boolean(
      this.consentCardEl && this.consentCardEl.contains(document.activeElement),
    );
    this.hideConsentCard();
    if (this.consentPanelEl) this.consentPanelEl.style.display = 'none';
    this.renderConsentLink();
    this.announceStatus(t(
      choice === 'granted' ? 'consent.state_on' : 'consent.state_off',
      this.config.locale,
    ));
    // Never strand keyboard focus on a hidden button.
    if (focusWasInCard) this.bubbleEl?.focus();
  }

  /** Footer privacy link: the always-available path to change the
   *  choice later. Its own row under the attribution footer, so
   *  white-label hideBranding can never hide the withdraw path. */
  private renderConsentLink(): void {
    if (!this.consentRowEl) return;
    const active = consentFeatureActive(this.consentInputs());
    this.consentRowEl.style.display = active ? 'block' : 'none';
    const link = this.consentRowEl.querySelector('.cw-consent-link');
    if (link) link.textContent = t('consent.link', this.config.locale);
    if (!active && this.consentPanelEl) this.consentPanelEl.style.display = 'none';
  }

  private toggleConsentPanel(): void {
    if (!this.consentPanelEl) return;
    const open = this.consentPanelEl.style.display !== 'none';
    if (open) {
      this.consentPanelEl.style.display = 'none';
      return;
    }
    this.renderConsentSurface(this.consentPanelEl);
    this.consentPanelEl.style.display = 'block';
  }

  private hasChatAuth(): boolean {
    return Boolean(this.config.widgetToken || this.config.apiKey);
  }

  /**
   * True for tenant embeds whose token exchange is still in flight: the
   * launcher mounts immediately, but the sales agent cannot answer until
   * the token lands, so sends queue instead of failing unauthenticated.
   * Embeds with no tenant at all keep the legacy direct-send behaviour.
   */
  private isAwaitingToken(): boolean {
    return Boolean(this.config.tenantId) && !this.hasChatAuth();
  }

  /** Header shows the business name; an explicit title is only a fallback. */
  private headerTitleText(): string {
    return this.config.companyName?.trim() || this.config.title?.trim() || 'AI Sales Agent';
  }

  /** AI disclosure (EU AI Act Art.50, from 2 Aug 2026): the header
   *  subtitle must always say this is AI, even when a tenant sets a
   *  custom subtitle that omits it. Detection and the appended suffix
   *  are localized (UI/UX Team B 2026-12-30): the old /\bAI\b/ check
   *  appended English "· AI assistant" to ar/es/fr/de/it/pt subtitles
   *  that already disclosed AI in their own language. */
  private headerSubtitleText(): string {
    const raw = this.config.subtitle?.trim() || t('header.subtitle', this.config.locale);
    const disclosesAi =
      /\bAI\b|\bIA\b|\bKI\b|artificial intelligence|الذكاء الاصطناعي|مصنوعی ذہانت/i.test(raw);
    if (disclosesAi) return raw;
    const suffix = t('header.ai_disclosure', this.config.locale) || 'AI assistant';
    return `${raw} · ${suffix}`;
  }

  /** Visible launcher label: configured text wins over the generic label. */
  private launcherLabelText(): string {
    const raw = (this.config.launcherText?.trim() || t('bubble.label', this.config.locale)).replace(/\.+$/, '').trim();
    if (raw.length <= 28) return raw;
    // A welcome sentence configured as launcher text must not become a
    // screen-wide pill: keep the first clause, else a short cut.
    const clause = raw.split(/[,;]|\s+(?:or|and)\s+/i)[0].trim();
    if (clause.length >= 8 && clause.length <= 28) return clause;
    return `${raw.slice(0, 25).trimEnd()}\u2026`;
  }

  private applyLauncherLabel(): void {
    if (this.bubbleLabelEl) this.bubbleLabelEl.textContent = this.launcherLabelText();
    if (this.bubbleEl) {
      this.bubbleEl.setAttribute('aria-label', this.launcherLabelText());
      this.updateBadge(); // re-apply unread suffix if any
      this.bubbleEl.title = this.launcherLabelText();
    }
  }

  private applyPreOpenBranding(): void {
    const name = this.config.companyName?.trim();
    if (this.preOpenBrandTextEl) this.preOpenBrandTextEl.textContent = name || 'AI Sales Agent';
    if (this.preOpenBrandMarkEl) {
      this.preOpenBrandMarkEl.textContent = (name || 'A')[0].toUpperCase();
      this.preOpenBrandMarkEl.style.background = this.config.primaryColor || '#006248';
    }
  }

  /** Queue a visitor message until the token resolves, then send in
   *  order. The wait is visible (assistant placeholder + typing
   *  indicator) and bounded by a watchdog: a chip is the fastest
   *  possible first action, so it is the send most likely to land
   *  pre-token — previously it queued with no placeholder and no
   *  watchdog, and a failed token exchange (30s bound, retry in 60s)
   *  left it silent for up to ~2min while a later typed send worked
   *  (live 2026-12-26). */
  private queueSend(text: string, opts?: { skipUserBubble?: boolean }): void {
    if (!opts?.skipUserBubble) this.addMessage({ role: 'user', content: text });
    const assistantMsg = this.addMessage({ role: 'assistant', content: '', streaming: true });
    this.scrollToBottom(true);
    this.renderTypingIndicator();
    const entry: (typeof this.pendingSends)[number] = {
      text, assistantMsg, queuedAt: Date.now(), timer: null,
    };
    this.pendingSends.push(entry);
    this.armQueueWatchdog(entry);
  }

  private armQueueWatchdog(entry: (typeof this.pendingSends)[number]): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (!this.pendingSends.includes(entry)) return;
      // Token still missing after the bound: the exchange failed or
      // is wedged and its retry is up to 60s away. Settle honestly
      // with Try again (which re-queues or sends once the token
      // lands) and drop the entry so a late token cannot auto-send
      // behind the unavailable bubble.
      // Absolute cap also covers a flush wedged behind a perpetually
      // renewed other-tab lock.
      if (this.isAwaitingToken() || Date.now() - entry.queuedAt > 120_000) {
        this.pendingSends = this.pendingSends.filter((e) => e !== entry);
        this.showUnavailable(entry.assistantMsg, entry.text);
        return;
      }
      // Token landed but this entry is still queued (flush missed, or
      // waiting behind an earlier turn / other-tab lock): nudge the
      // flush and keep waiting with the typing indicator visible.
      if (!this.flushingPendingSends) void this.flushPendingSends();
      this.armQueueWatchdog(entry);
    }, 25_000);
  }

  private clearPendingSends(): void {
    for (const entry of this.pendingSends) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.pendingSends = [];
  }

  private async flushPendingSends(): Promise<void> {
    if (this.flushingPendingSends || this.isAwaitingToken()) return;
    this.flushingPendingSends = true;
    try {
      while (this.pendingSends.length > 0 && !this.isAwaitingToken()) {
        const entry = this.pendingSends[0];
        const key = this.claimSendLock(entry.text);
        if (key === null) {
          // Another tab is mid-turn; retry the flush shortly instead
          // of double-sending or dropping the queued message. The
          // placeholder + typing indicator stay visible meanwhile.
          setTimeout(() => { this.flushPendingSends(); }, 3000);
          return;
        }
        this.pendingSends.shift();
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
        await this.streamResponse(entry.text, key || undefined, entry.assistantMsg);
      }
    } finally {
      this.flushingPendingSends = false;
    }
  }

  /**
   * Safely tear down this widget instance: remove all DOM nodes, cancel timers,
   * and clear the global singleton reference so a new instance can mount.
   */
  destroy(): void {
    this.unmount();
    if (typeof window !== 'undefined') {
      if ((window as any).__BurFlowWidgetInstance === this) {
        (window as any).__BurFlowWidgetInstance = null;
      }
      if ((window as any).__CURRENT_WIDGET === this) {
        (window as any).__CURRENT_WIDGET = null;
      }
    }
  }

  unmount(): void {
    // fe1453: release the open state this instance owns. Opening put
    // `cw-widget-open` on <html> and the stylesheet hides the bubble
    // + pre-open panel !important under it; teardown removed the DOM
    // but left the class (and isOpen) behind, so a host that destroys
    // an open widget and remounts on the same page (homepage
    // WidgetLauncher SPA unmount, onboarding Step6Embed stale-widget
    // destroy) got a new launcher that rendered invisible and
    // unclickable. Only an open instance owns the class — a closed
    // stale instance must not strip it from a live open widget.
    if (this.isOpen && typeof document !== 'undefined') {
      document.documentElement.classList.remove('cw-widget-open');
    }
    this.isOpen = false;
    this.widgetState = 'closed';
    try { window.removeEventListener('storage', this.boundStorageSync); } catch { /* ignore */ }
    // fe1753: in-flight human/handoff requests settle after teardown;
    // invalidate their conversation so they cannot render into a
    // detached (or remounted) widget or clear a newer latch.
    this.conversationGeneration++;
    this.humanRequestInFlight = false;
    this.humanRequestGeneration = null;
    this.handoffSubmitting = false;
    this.handoffSubmittingGeneration = null;
    this.releaseSendLock();
    this.behaviorTracker?.stop();
    this.behaviorTracker = null;
    this.clearPendingSends();
    this.abort();
    this.takeoverEventsController?.abort();
    this.takeoverEventsController = null;
    this.takeoverEventsSubscribed = false;
    if (this.takeoverReconnectTimer) { clearTimeout(this.takeoverReconnectTimer); this.takeoverReconnectTimer = null; }
    this.sseReconnectFailures = 0;
    this.agentPollController?.abort();
    this.agentPollController = null;
    // lat0053: the abort above propagates to the in-flight
    // attempt through its linked controller; drop the join
    // handle so a remount starts a fresh poll instead of
    // joining the dying one.
    this.agentPollInFlight = null;
    this.agentPollAttemptController = null;
    this.sseConnected = false;
    if (this.placeholderInterval) { clearInterval(this.placeholderInterval); this.placeholderInterval = null; }
    if (this.autoOpenTimer) { clearTimeout(this.autoOpenTimer); this.autoOpenTimer = null; }
    if (this.preOpenAutoDismissTimer) { clearTimeout(this.preOpenAutoDismissTimer); this.preOpenAutoDismissTimer = null; }
    this.preOpenAutoDismissAction = null;
    if (this.agentPollTimer) { clearTimeout(this.agentPollTimer); this.agentPollTimer = null; }
    if (this.configPollTimer) { clearTimeout(this.configPollTimer); this.configPollTimer = null; }
    // lat0032: abort (don't abandon) an in-flight config fetch —
    // a hung socket otherwise outlives the widget and can apply
    // stale branding to the page after teardown.
    this.configFetchController?.abort();
    this.configFetchController = null;
    this.configFetchInFlight = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.boundVisibilityPoll);
    try { window.removeEventListener('resize', this.boundViewportResize); } catch { /* ignore */ }
    this.teardownVisualViewport();
    this.restoreKeyboardBox();
    if (this.srAnnounceTimer) { clearTimeout(this.srAnnounceTimer); this.srAnnounceTimer = null; }
    if (this.srAnnounceClearTimer) { clearTimeout(this.srAnnounceClearTimer); this.srAnnounceClearTimer = null; }
    this.srAnnouncerEl?.remove();
    this.srAnnouncerEl = null;
    this.container?.remove();
    this.bubbleEl?.remove();
    this.preOpenPanelEl?.remove();
    this.hideConsentCard();
    this.consentCardEl?.remove();
    this.consentCardEl = null;
    this.consentPanelEl = null;
    this.consentRowEl = null;
    this.connectionErrorEl?.remove();
    this.connectionErrorEl = null;
    if (this.busyNoticeTimer) { clearTimeout(this.busyNoticeTimer); this.busyNoticeTimer = null; }
    this.busyNoticeEl?.remove();
    this.busyNoticeEl = null;
    this.container = null;
    this.bubbleEl = null;
    this.preOpenPanelEl = null;
    this.preOpenPointerInside = false;
    this.preOpenPointerDown = false;
    this.preOpenStatusEl = null;
    this.preOpenEscapeEl = null;
    this.preOpenQuestionEl = null;
    this.messagesEl = null;
    this.inputEl = null;
    this.inputAreaEl = null;
    // Clear the global widget reference so a new instance can mount.
    if (typeof window !== 'undefined' && (window as any).__CURRENT_WIDGET === this) {
      (window as any).__CURRENT_WIDGET = null;
    }
    // Remove document-level click listener added by createPreOpenPanel
    document.removeEventListener('click', this.boundDismissPreOpen);
  }

  /** A4: create the body-level announcer (see srAnnouncerEl). It lives
   *  outside the container so a reply finishing — or an operator message
   *  arriving — while the widget is closed is still announced; the
   *  container and its log are detached in the closed state. */
  private setupSrAnnouncer(): void {
    if (this.srAnnouncerEl || typeof document === 'undefined' || !document.body) return;
    const el = document.createElement('div');
    el.className = 'cw-sr-announcer';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    el.setAttribute('dir', 'auto');
    el.setAttribute('lang', detectLocale(this.config.locale));
    // Visually hidden, NOT display:none — display:none removes the node
    // from the accessibility tree and the live region never fires.
    el.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;';
    document.body.appendChild(el);
    this.srAnnouncerEl = el;
  }

  /** Plain-text form of a reply for announcement: markdown markers and
   *  link URLs stripped, link labels kept, whitespace collapsed. Reuses
   *  renderMarkdown's escaping so message text can never inject markup
   *  into the announcer. */
  private announcementText(content: string): string {
    const tmp = document.createElement('div');
    // fe0353: <br> line breaks carry no text node, so without this
    // the spoken reply merges line-final and line-initial words
    // ("9am-5pmSat") once renderMarkdown emits real breaks.
    tmp.innerHTML = this.renderMarkdown(content)
      .replace(/<br\s*\/?>/g, ' ')
      // fe0553: table cells/rows carry no separator text either, so
      // "Plan Price" would merge into "PlanPrice" without this.
      // fe0653: same for a fenced code block's <pre> boundaries.
      // fe0753: and a nested list's opening tag, or the parent
      // item merges with its first sub-item ("Starter$29/month").
      .replace(/<\/(li|ul|ol|p|div|td|th|tr|table|pre|blockquote)>/g, ' </$1>')
      // fe1153: an <hr> carries no text either — without this the
      // sections it separates merge in the spoken reply.
      .replace(/<(div|table|pre|ul|ol|blockquote|hr)(?=[\s>])/g, ' <$1');
    // The sr-only "(opens in a new tab)" suffix belongs to link
    // activation, not to the spoken reply text.
    tmp.querySelectorAll('.cw-sr-only').forEach((el) => el.remove());
    return (tmp.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** A4: announce a finished assistant/operator reply exactly once.
   *  Streaming tokens, the visitor's own messages and the welcome
   *  bubble never announce; repeat updates of the same finished
   *  message are deduped by id. Clear-then-set (on a short timer) so
   *  an identical consecutive reply is still a real text change the
   *  screen reader picks up. */
  private announceCompletedMessage(msg: ChatMessage): void {
    if (msg.role !== 'assistant' || msg.streaming) return;
    if (msg.id === this.welcomeMessageId) return;
    if (this.announcedMessageIds.has(msg.id)) return;
    const text = this.announcementText(msg.content || '');
    if (!text) return;
    this.announcedMessageIds.add(msg.id);
    this.announceStatus(text);
  }

  /** Speak a status change (e.g. human takeover) through the same
   *  body-level announcer. Clear-then-set so a repeat of the same text
   *  is still a real change the screen reader picks up. The text is
   *  cleared again after a length-scaled delay: left in place it
   *  persisted indefinitely as a second, stale copy of the reply in
   *  the DOM/accessibility tree next to the real bubble (duplicate
   *  Notifications-region text, visual-0953). The delay gives speech
   *  and braille pickup time; removing live-region text afterwards
   *  does not cancel an already-queued announcement. A newer
   *  announcement cancels the pending clear, and the clear only
   *  removes the exact text it was scheduled for. */
  private announceStatus(text: string): void {
    if (!text) return;
    this.setupSrAnnouncer();
    const el = this.srAnnouncerEl;
    if (!el) return;
    if (this.srAnnounceTimer) clearTimeout(this.srAnnounceTimer);
    if (this.srAnnounceClearTimer) { clearTimeout(this.srAnnounceClearTimer); this.srAnnounceClearTimer = null; }
    el.textContent = '';
    // Announcer lang follows the announced text (Urdu reply read as
    // Urdu), resetting to the widget locale for chrome announcements.
    el.setAttribute('lang', langForText(text) ?? detectLocale(this.config.locale));
    this.srAnnounceTimer = setTimeout(() => {
      this.srAnnounceTimer = null;
      if (this.srAnnouncerEl !== el) return;
      el.textContent = text;
      const clearAfterMs = Math.min(20_000, Math.max(5_000, text.length * 40));
      this.srAnnounceClearTimer = setTimeout(() => {
        this.srAnnounceClearTimer = null;
        if (this.srAnnouncerEl === el && el.textContent === text) el.textContent = '';
      }, clearAfterMs);
    }, 50);
  }

  /** design-defects-0232: place a non-interactive notice so it can
   *  never cover the composer. Open chat: in-flow directly above
   *  the input area (messages shrink, input/send stay reachable on
   *  desktop and mobile). Closed chat: fixed above the bubble, as
   *  before. pointer-events:none either way — these banners carry
   *  no controls, so they must never swallow a tap/click meant for
   *  the input or the host page. */
  private placeNotice(el: HTMLDivElement, background: string): void {
    const base = `padding:10px 14px;border-radius:12px;background:${background};color:#fff;font-family:${WIDGET_FONT_STACK};font-size:13px;line-height:1.4;pointer-events:none;`;
    if (this.isOpen && this.container && this.inputAreaEl && this.inputAreaEl.parentNode === this.container) {
      el.style.cssText = `${base}margin:8px 16px 0;flex-shrink:0;box-shadow:0 4px 16px rgba(0,0,0,0.18);`;
      // Connection error above busy notice when both are up.
      const before = el === this.connectionErrorEl && this.busyNoticeEl?.parentNode === this.container
        ? this.busyNoticeEl
        : this.inputAreaEl;
      if (el.parentNode !== this.container || el.nextSibling !== before) {
        this.container.insertBefore(el, before);
      }
      return;
    }
    const side = this.config.position === 'bottom-left' ? 'left:20px;' : 'right:20px;';
    // Stack the busy notice above the connection-error banner when
    // both are up in the closed state.
    const bottom = el === this.busyNoticeEl && this.connectionErrorEl ? 'bottom:150px;' : 'bottom:80px;';
    el.style.cssText = `position:fixed;${bottom}${side}max-width:min(280px,calc(100vw - 40px));${base}box-shadow:0 8px 32px rgba(0,0,0,0.25);z-index:999999;`;
    if (document.body && el.parentNode !== document.body) document.body.appendChild(el);
  }

  /** Re-dock any live notices after an open/close transition: a
   *  notice left inside the detached container would vanish on
   *  close, and a fixed one would cover the composer on open. */
  private repositionNotices(): void {
    if (this.connectionErrorEl) this.placeNotice(this.connectionErrorEl, '#7f1d1d');
    if (this.busyNoticeEl) this.placeNotice(this.busyNoticeEl, '#111827');
  }

  /** fe1553: a blocked send must be visible, not only announced.
   *  Transient neutral banner (role=status) beside the launcher/chat,
   *  auto-removed so it never becomes stale chrome; a repeat blocked
   *  click re-shows it and resets the timer. */
  private showBusyNotice(text: string = t('error.busy', this.config.locale), key = 'error.busy'): void {
    this.busyNoticeKey = key;
    this.announceStatus(text);
    if (typeof document === 'undefined') return;
    if (!this.busyNoticeEl) {
      const el = document.createElement('div');
      el.className = 'cw-busy-notice';
      el.setAttribute('role', 'status');
      this.busyNoticeEl = el;
    }
    // design-defects-0232: dock above the composer in-flow while
    // open (was fixed bottom:80/150px over the input); re-place on
    // every show so a repeat notice after open/close lands right.
    this.placeNotice(this.busyNoticeEl, '#111827');
    this.busyNoticeEl.setAttribute('lang', detectLocale(this.config.locale));
    this.busyNoticeEl.setAttribute('dir', dirForLocale(this.config.locale));
    this.busyNoticeEl.textContent = text;
    if (this.busyNoticeTimer) clearTimeout(this.busyNoticeTimer);
    this.busyNoticeTimer = setTimeout(() => {
      this.busyNoticeTimer = null;
      this.busyNoticeEl?.remove();
      this.busyNoticeEl = null;
    }, 6000);
  }

  /** True when keyboard/SR focus sits inside `el`. Background
   *  re-renders (config poll, takeover, stream completion) rebuild or
   *  remove widget chrome the visitor may be tabbing through; removing
   *  the focused node drops focus to <body> and the visitor loses
   *  their place. Every such path captures this first and restores
   *  focus afterwards — and only then, so focus outside the widget
   *  (host page checkout etc.) is never stolen. */
  private focusInside(el: Element | null | undefined): boolean {
    return Boolean(el && typeof document !== 'undefined'
      && document.activeElement && el.contains(document.activeElement));
  }

  /** After a removal that held focus, land on the composer instead of
   *  <body>. No-op when the widget is closed (composer is detached). */
  private refocusComposerIfLost(wasInside: boolean): void {
    if (wasInside && this.isOpen) this.inputEl?.focus();
  }

  /** A2: 70dvh/100dvh does not shrink on iOS Safari when the on-screen
   *  keyboard overlays the layout viewport, so the input can sit hidden
   *  behind the keyboard. visualViewport is the only signal that the
   *  visible area actually shrank. */
  private setupVisualViewport(): void {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    vv.addEventListener('resize', this.boundVisualViewport);
    vv.addEventListener('scroll', this.boundVisualViewport);
  }

  private teardownVisualViewport(): void {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    vv.removeEventListener('resize', this.boundVisualViewport);
    vv.removeEventListener('scroll', this.boundVisualViewport);
  }

  private handleVisualViewport(): void {
    const container = this.container;
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!container || !vv || !this.isOpen) return;
    // Height of layout viewport hidden below the visible area
    // (keyboard + any offset). Small values are browser-chrome
    // show/hide, not a keyboard — leave layout untouched.
    const obscured = window.innerHeight - (vv.height + (vv.offsetTop || 0));
    if (obscured <= 120) {
      this.restoreKeyboardBox();
      return;
    }
    if (!this.keyboardSavedBox) {
      this.keyboardSavedBox = ['height', 'bottom', 'max-height'].map((prop) => ({
        prop,
        value: container.style.getPropertyValue(prop),
        priority: container.style.getPropertyPriority(prop),
      }));
    }
    // !important so the mobile media query (height/bottom !important)
    // cannot override the keyboard fit.
    container.style.setProperty('height', `${Math.max(160, Math.round(vv.height - 20))}px`, 'important');
    container.style.setProperty('bottom', `${Math.round(obscured + 10)}px`, 'important');
  }

  /** Restore the exact inline box saved before keyboard adjustment. */
  private restoreKeyboardBox(): void {
    if (!this.keyboardSavedBox || !this.container) {
      this.keyboardSavedBox = null;
      return;
    }
    for (const { prop, value, priority } of this.keyboardSavedBox) {
      if (value) this.container.style.setProperty(prop, value, priority);
      else this.container.style.removeProperty(prop);
    }
    this.keyboardSavedBox = null;
  }

  /**
   * Poll the chat history every 4s while the widget is alive. Only agent-sent
   * messages (sender='agent', sequence > lastAgentSeq) are appended, so AI
   * responses — which arrive synchronously over SSE — are never duplicated and
   * operator replies reach the visitor without them sending a new message.
   */
  private startAgentPolling(): void {
    if (this.agentPollTimer) return;
    this.agentPollController = new AbortController();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundVisibilityPoll);
    }
    // Self-rescheduling timeout (not a fixed interval): cadence follows
    // visibility / SSE health / takeover state with jitter + failure
    // backoff — see poll-schedule.ts (load P1-2).
    const tick = async (): Promise<void> => {
      const ok = await this.pollForAgentMessages();
      this.agentPollFailures = ok ? 0 : this.agentPollFailures + 1;
      if (!this.agentPollController) return; // unmounted mid-poll
      this.agentPollTimer = setTimeout(tick, nextHistoryPollDelayMs({
        hidden: typeof document !== 'undefined' && document.hidden,
        sseConnected: this.sseConnected,
        panelOpen: this.isOpen,
        hasConversation: this.messages.some((m) => m.role === 'user'),
        humanTakeover: this.humanTakeoverRequested,
        consecutiveFailures: this.agentPollFailures,
      }));
    };
    // Placeholder so re-entry/unmount checks see polling as started
    // before the first await resolves.
    this.agentPollTimer = setTimeout(tick, 0);
  }

  private startConfigPolling(): void {
    if (this.configPollTimer) return;
    const tick = (): void => {
      if (typeof document === 'undefined' || !document.hidden) {
        this.fetchRemoteConfig();
      }
      this.configPollTimer = setTimeout(tick, nextConfigPollDelayMs({
        hidden: typeof document !== 'undefined' && document.hidden,
      }));
    };
    this.configPollTimer = setTimeout(tick, nextConfigPollDelayMs({
      hidden: typeof document !== 'undefined' && document.hidden,
    }));
  }

  /**
   * Subscribes to the session takeover event stream (SSE). This is the
   * real-time channel for TAKEOVER_STARTED / OPERATOR_MESSAGE / TAKEOVER_ENDED
   * — the 4s history poll remains as a fallback for browsers/connections that
   * cannot hold an SSE stream open.
   */
  private subscribeTakeoverEvents(): void {
    const sessionId = this.config.sessionId;
    const apiUrl = this.config.apiUrl;
    if (!sessionId || this.takeoverEventsSubscribed) return;
    this.takeoverEventsSubscribed = true;

    // Defensive: if fetch is unavailable or fails to return a promise, never
    // let subscription break widget mounting (a synchronous throw here would
    // propagate through mount() and could trigger the autoInit fallback path).
    try {
      this.takeoverEventsController?.abort();
    } catch {
      /* ignore */
    }
    this.takeoverEventsController = new AbortController();
    const controller = this.takeoverEventsController;

    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    // Bearer session id as a header, never in the URL: URLs land in
    // infrastructure access logs/aggregators (security32).
    headers['x-session-id'] = sessionId;
    if (this.config.tenantId) headers['x-tenant-id'] = this.config.tenantId;
    if (this.config.apiKey) headers['x-api-key'] = this.config.apiKey;
    if (this.config.widgetToken) headers['x-widget-token'] = this.config.widgetToken;

    const url = `${apiUrl}/api/chat/events`;
    // lat1053 idle watchdog: armed at subscribe (headers phase
    // included), re-armed on every chunk below. Expiry aborts this
    // attempt and cancels its reader — abort alone rejects a real
    // fetch read, cancel settles a body the abort cannot reach —
    // so the attempt settles and the ops2353 ladder resubscribes
    // instead of sseConnected latching on a half-open socket.
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        try { controller.abort(); } catch { /* ignore */ }
        try { void streamReader?.cancel().catch(() => {}); } catch { /* ignore */ }
      }, TAKEOVER_SSE_IDLE_TIMEOUT_MS);
    };
    armIdleTimer();
    let pending: Promise<Response>;
    try {
      pending = Promise.resolve(fetch(url, { headers, signal: controller.signal }));
    } catch (err) {
      pending = Promise.reject(err);
    }
    // ops2353: how this attempt ended decides the resubscribe —
    // terminal auth/gate refusals never retry, a cap 429 waits the
    // server's Retry-After, everything else backs off.
    let terminalRefusal = false;
    let retryAfterSeconds: number | undefined;
    let connectedAt = 0;
    pending
      .then(async (res) => {
        if (!res?.ok || !res.body) {
          if (res?.status === 401 || res?.status === 403) terminalRefusal = true;
          const headerWait = Number(res?.headers?.get?.('retry-after'));
          if (Number.isFinite(headerWait) && headerWait > 0) retryAfterSeconds = headerWait;
          if (res?.status === 429 && retryAfterSeconds === undefined) {
            try {
              const body = await res.json();
              if (typeof body?.retryAfterSeconds === 'number') {
                retryAfterSeconds = body.retryAfterSeconds;
              }
            } catch { /* header/body both unreadable — plain backoff */ }
          }
          return;
        }
        // fe1853: a stream bound to a superseded session (Restart /
        // token upgrade rebound the channel while this fetch was in
        // flight) must not mark SSE healthy or deliver its frames —
        // its operator messages belong to the abandoned conversation.
        const isCurrent = () =>
          this.takeoverEventsController === controller
          && this.config.sessionId === sessionId;
        if (!isCurrent()) return;
        this.sseConnected = true;
        connectedAt = Date.now();
        const reader = res.body.getReader();
        streamReader = reader;
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // Any chunk (15s heartbeat ping or frame) proves the path
          // alive and re-arms the idle bound (lat1053).
          armIdleTimer();
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
            if (!dataLine) continue;
            const raw = dataLine.slice(5).trim();
            if (!raw) continue;
            // Buffered frames can still be delivered after the abort
            // that rebound the channel — drop them by identity.
            if (!isCurrent()) return;
            try {
              this.handleTakeoverEvent(JSON.parse(raw));
            } catch {
              /* malformed frame — ignore */
            }
          }
        }
      })
      .catch(() => {
        // SSE is best-effort; the history poll covers the gap until
        // the ops2353 resubscribe below lands.
      })
      .finally(() => {
        if (idleTimer) clearTimeout(idleTimer);
        // fe1853: only the current subscription owns the health flag —
        // a superseded stream settling late must not mark the new
        // session's healthy SSE down (poll would drop to fast cadence
        // for no reason) or clear its subscribed latch.
        if (this.takeoverEventsController !== controller) return;
        this.sseConnected = false;
        this.takeoverEventsSubscribed = false;
        // ops2353: resubscribe after a drop (deploy restart, proxy
        // timeout, cap 429) instead of staying poll-only for the
        // rest of the page session. A stream that lived >=30s was
        // healthy, so its drop restarts the backoff; instant-close
        // loops keep backing off. Terminal refusals and a torn-down
        // widget/session never reconnect.
        if (terminalRefusal || !this.container || this.config.sessionId !== sessionId) return;
        if (connectedAt && Date.now() - connectedAt >= 30_000) this.sseReconnectFailures = 0;
        this.sseReconnectFailures++;
        if (this.takeoverReconnectTimer) clearTimeout(this.takeoverReconnectTimer);
        this.takeoverReconnectTimer = setTimeout(() => {
          this.takeoverReconnectTimer = null;
          if (!this.container || this.config.sessionId !== sessionId) return;
          this.subscribeTakeoverEvents();
        }, nextSseReconnectDelayMs({
          consecutiveFailures: this.sseReconnectFailures,
          retryAfterSeconds,
        }));
      });
  }

  /**
   * fe1853: the operator channel (SSE + history poll) is bound to a
   * sessionId at subscribe/poll time. When the session identity
   * changes under a live widget — Restart mints a fresh session,
   * fetchTokenInBackground upgrades an ephemeral session to the
   * persisted tenant session — the old binding must be torn down and
   * rebuilt under the new id. Without this the SSE stream kept
   * delivering the abandoned conversation's operator messages into
   * the new one (and the new session's never arrived), sseConnected
   * stayed true off the wrong stream so polling idled at the SSE
   * fallback cadence, and an in-flight old-session poll could settle
   * into the fresh conversation and push lastAgentSeq past the new
   * session's sequence space. Call AFTER config.sessionId changes.
   */
  private rebindTakeoverChannel(): void {
    try { this.takeoverEventsController?.abort(); } catch { /* ignore */ }
    this.takeoverEventsController = null;
    this.takeoverEventsSubscribed = false;
    this.sseConnected = false;
    // ops2353: a pending reconnect belongs to the old session.
    if (this.takeoverReconnectTimer) { clearTimeout(this.takeoverReconnectTimer); this.takeoverReconnectTimer = null; }
    this.sseReconnectFailures = 0;
    try { this.agentPollAttemptController?.abort(); } catch { /* ignore */ }
    this.agentPollAttemptController = null;
    // Drop the join handle (as unmount does) so the next poll starts
    // fresh under the new session instead of joining the dying
    // old-session attempt; its late settle is dropped by the
    // session check in pollForAgentMessagesOnce.
    this.agentPollInFlight = null;
    if (!this.container || !this.hasChatAuth()) return;
    this.subscribeTakeoverEvents();
    // Catch up on operator messages for the new session now instead
    // of waiting out a poll delay scheduled for the old one — only
    // when polling is already running; startAgentPolling's first
    // tick covers the not-yet-started case.
    if (this.agentPollTimer) void this.pollForAgentMessages();
  }

  private handleTakeoverEvent(event: { type?: string; payload?: Record<string, unknown> }): void {
    switch (event.type) {
      case 'TAKEOVER_STARTED':
        if (this.humanTakeoverRequested) {
          this.showTakeoverBanner();
          this.hideStarterChips();
        }
        break;
      case 'OPERATOR_MESSAGE': {
        const payload = event.payload || {};
        const content = typeof payload.content === 'string' ? payload.content : '';
        const seq = typeof payload.sequenceNumber === 'number' ? payload.sequenceNumber : 0;
        const serverId = typeof payload.id === 'string' ? payload.id : undefined;
        if (!content) break;
        if (this.addOperatorMessage(content, seq, serverId)) {
          this.scrollToBottom();
          this.hideTypingIndicator();
        }
        break;
      }
      case 'TAKEOVER_ENDED':
        this.hideTakeoverBanner();
        break;
    }
  }

  /**
   * Append an operator (takeover) message exactly once (P1-4). Dedupe by
   * stable server id and by sequence number against everything already
   * rendered — including messages restored from storage after a reload,
   * whose seq/serverId are now persisted — so SSE+poll races and
   * reload re-polls never duplicate or accumulate operator turns.
   * Returns true when a new bubble was added.
   */
  private addOperatorMessage(content: string, seq: number, serverId?: string): boolean {
    if (serverId && this.messages.some((m) => m.serverId === serverId)) {
      if (seq > this.lastAgentSeq) this.lastAgentSeq = seq;
      return false;
    }
    if (seq > 0 && seq <= this.lastAgentSeq) return false;
    if (seq > 0 && this.messages.some((m) => m.sender === 'agent' && m.sequenceNumber === seq)) {
      this.lastAgentSeq = Math.max(this.lastAgentSeq, seq);
      return false;
    }
    if (seq > this.lastAgentSeq) this.lastAgentSeq = seq;
    const msg = this.addMessage({
      role: 'assistant', content, sender: 'agent',
      sequenceNumber: seq > 0 ? seq : undefined, serverId,
    });
    // A4: while open the log addition already announces this bubble —
    // announcing again would double-speak it. While closed the log is
    // detached, so the body-level announcer is the only channel.
    if (!this.isOpen) this.announceCompletedMessage(msg);
    return true;
  }

  private pollForAgentMessages(): Promise<boolean> {
    // lat0053: join the in-flight attempt instead of starting a
    // concurrent one — visibilitychange returns used to stack a
    // fresh history fetch on top of a hung one every tab flip.
    if (this.agentPollInFlight) return this.agentPollInFlight;
    const run = this.pollForAgentMessagesOnce();
    this.agentPollInFlight = run;
    const clear = () => {
      if (this.agentPollInFlight === run) this.agentPollInFlight = null;
    };
    void run.then(clear, clear);
    return run;
  }

  private async pollForAgentMessagesOnce(): Promise<boolean> {
    const sessionId = this.config.sessionId;
    // Empty apiUrl means same-origin — relative /api/... URLs resolve against
    // the page origin (Vite proxy in dev, nginx in prod).
    const apiUrl = this.config.apiUrl;
    if (!sessionId) return true;

    // lat0053: per-attempt controller, bounded by
    // HISTORY_POLL_TIMEOUT_MS and linked to the long-lived
    // agentPollController so unmount still aborts the attempt.
    // Without the bound, one hung socket froze the tick's await
    // and operator-message polling died for the session.
    const parent = this.agentPollController;
    const controller = typeof AbortController !== 'undefined'
      ? new AbortController()
      : undefined;
    let onParentAbort: (() => void) | undefined;
    if (controller && parent) {
      if (parent.signal.aborted) controller.abort();
      else {
        onParentAbort = () => controller.abort();
        parent.signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }
    const timer = controller
      ? setTimeout(() => controller.abort(), HISTORY_POLL_TIMEOUT_MS)
      : undefined;
    // fe1853: expose the attempt so a session change can abort it.
    if (controller) this.agentPollAttemptController = controller;

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      // Bearer session id as a header, never in the URL (security32):
      // this poll repeats every ~4s, so a query-string id would pile
      // up in infrastructure access logs.
      headers['x-session-id'] = sessionId;
      if (this.config.tenantId) headers['x-tenant-id'] = this.config.tenantId;
      if (this.config.apiKey) headers['x-api-key'] = this.config.apiKey;
      if (this.config.widgetToken) headers['x-widget-token'] = this.config.widgetToken;

      const url = `${apiUrl}/api/chat/history?after=${this.lastAgentSeq}`;
      const res = await fetch(url, { headers, signal: controller?.signal ?? parent?.signal });
      if (!res?.ok || typeof res.json !== 'function') return false;
      const data = await res.json();
      // fe1853: the session changed while this poll was in flight
      // (Restart / token upgrade). These operator messages belong to
      // the abandoned conversation — adding them would leak them
      // into the fresh one and bump lastAgentSeq past the new
      // session's sequence space, skipping its early operator
      // messages. Not a failure: no backoff penalty.
      if (this.config.sessionId !== sessionId) return true;
      const incoming: Array<{ id: string; content: string; sequenceNumber: number; createdAt: string }> = data?.messages || [];
      let added = 0;
      for (const m of incoming) {
        if (!m || typeof m.content !== 'string') continue;
        if (this.addOperatorMessage(m.content, m.sequenceNumber || 0, m.id)) added += 1;
      }
      if (added > 0) {
        this.scrollToBottom();
        this.hideTypingIndicator();
      }
      return true;
    } catch {
      // Silent — polling must never throw on the page. A timeout
      // abort lands here too and counts as a failure, so the
      // tick's backoff engages instead of polling dying.
      return false;
    } finally {
      // Cleared only once the attempt settles, so a fast answer
      // is never aborted afterwards; unlink from the parent so
      // settled attempts do not accumulate abort listeners on
      // the long-lived controller.
      if (timer) clearTimeout(timer);
      if (onParentAbort && parent) {
        parent.signal.removeEventListener('abort', onParentAbort);
      }
      // fe1853: identity-checked — a newer session's attempt may
      // already own the field.
      if (controller && this.agentPollAttemptController === controller) {
        this.agentPollAttemptController = null;
      }
    }
  }

  private applyBrandingVars(): void {
    if (typeof document === 'undefined') return;
    const primary = this.config.primaryColor || '#006248';
    const accent = (this.config as any).accentColor || primary;
    const headerBg = (this.config as any).effectiveHeaderBg || primary;
    document.documentElement.style.setProperty('--cw-primary-color', primary);
    document.documentElement.style.setProperty('--cw-accent-color', accent);
    document.documentElement.style.setProperty('--burflow-primary', primary);
    document.documentElement.style.setProperty('--burflow-header-bg', headerBg);

    let theme = this.config.theme || 'light';
    if (theme === 'auto') {
      try {
        theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
      } catch { theme = 'light'; }
    }
    document.documentElement.setAttribute('data-cw-theme', theme);

    let style = document.getElementById('cw-widget-custom') as HTMLStyleElement | null;
    const rawCss = this.config.customCss || '';
    // Custom CSS lands in the host page <head>: only widget-scoped CSS
    // without external-resource vectors is applied, dropped whole
    // otherwise (regex-stripping was bypassable via CSS escapes such as
    // `\75 rl(...)`, and unscoped selectors redress the host page).
    const css = isSafeCustomCss(rawCss) ? rawCss : '';
    if (css.trim()) {
      if (!style) {
        style = document.createElement('style');
        style.id = 'cw-widget-custom';
        document.head.appendChild(style);
      }
      style.textContent = css;
    } else if (style) {
      style.remove();
    }
  }

  private createBubble(): void {
    const bubble = document.createElement('div');
    bubble.className = 'cw-bubble';
    bubble.setAttribute('role', 'button');
    bubble.setAttribute('aria-label', this.launcherLabelText());
    bubble.setAttribute('aria-haspopup', 'dialog');
    bubble.setAttribute('aria-expanded', 'false');
    bubble.setAttribute('lang', detectLocale(this.config.locale));
    bubble.setAttribute('dir', dirForLocale(this.config.locale));
    bubble.setAttribute('tabindex', '0');
    bubble.style.cssText = this.getBubbleStyles();

    const icon = document.createElement('div');
    icon.className = 'cw-bubble-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = this.getChatIconSvg();
    bubble.appendChild(icon);

    const label = document.createElement('span');
    label.className = 'cw-bubble-label';
    label.textContent = this.launcherLabelText();
    bubble.appendChild(label);
    this.bubbleLabelEl = label;

    const badge = document.createElement('span');
    badge.className = 'cw-bubble-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.style.cssText = 'display:none;position:absolute;top:-4px;inset-inline-end:-4px;background:#DC2626;color:#fff;border-radius:50%;min-width:20px;height:20px;padding:0 4px;font-size:11px;align-items:center;justify-content:center;font-weight:600;';
    bubble.appendChild(badge);
    this.unreadBadge = badge;

    bubble.addEventListener('click', () => this.toggle());
    bubble.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.toggle(); }
    });

    document.body.appendChild(bubble);
    this.bubbleEl = bubble;
    this.createPreOpenPanel();
  }

  private createPreOpenPanel(): void {
    const panel = document.createElement('div');
    panel.className = `cw-preopen-panel ${this.config.position === 'bottom-left' ? 'cw-preopen-left' : 'cw-preopen-right'}`;
    panel.setAttribute('lang', detectLocale(this.config.locale));
    panel.setAttribute('dir', dirForLocale(this.config.locale));
    panel.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); this.dismissPreOpenPanel(true); this.bubbleEl?.focus(); } });
    const pos = this.config.position === 'bottom-left' ? 'left:80px;' : 'right:80px;';
    // fe0353: cap the panel to the viewport (bottom offset + top
    // margin) as a flex column whose options list scrolls — up to
    // 10 owner starter options (200 chars each) otherwise grew the
    // bottom-anchored, overflow:hidden panel past the top of a
    // short viewport, taking the close button and first options
    // off-screen with no way to reach them.
    panel.style.cssText = `position:fixed;bottom:76px;${pos}z-index:999990;display:none;flex-direction:column;max-width:264px;max-height:calc(100dvh - 92px);animation:cw-slide-in 0.3s cubic-bezier(0.16,1,0.3,1);background:#fff;border:1px solid #E5E7EB;border-radius:14px;overflow:hidden;box-shadow:0 20px 60px rgba(15,23,42,0.12),0 8px 32px rgba(0,0,0,0.06);`;

    const header = document.createElement('div');
    header.style.cssText = 'padding:12px 14px 8px;display:flex;align-items:center;gap:8px;flex-shrink:0;';
    const brandMark = document.createElement('span');
    const bc = this.config.primaryColor || '#006248';
    brandMark.style.cssText = `width:22px;height:22px;display:grid;place-items:center;border-radius:7px;background:${bc};color:#fff;font-size:13px;font-weight:800;flex-shrink:0;`;
    brandMark.textContent = (this.config.companyName?.trim() || 'A')[0].toUpperCase();
    header.appendChild(brandMark);
    this.preOpenBrandMarkEl = brandMark;
    const brandText = document.createElement('span');
    brandText.className = 'cw-preopen-brand';
    brandText.style.cssText = 'font-size:11.5px;font-weight:600;color:#111827;';
    brandText.textContent = this.config.companyName?.trim() || 'AI Sales Agent';
    header.appendChild(brandText);
    this.preOpenBrandTextEl = brandText;
    const statusDot = document.createElement('span');
    statusDot.className = 'cw-preopen-status';
    statusDot.style.cssText = 'font-size:10px;color:#6B7280;margin-inline-start:auto;';
    statusDot.textContent = t('preopen.status', this.config.locale);
    header.appendChild(statusDot);
    this.preOpenStatusEl = statusDot;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cw-preopen-close';
    closeBtn.setAttribute('aria-label', t('preopen.dismiss', this.config.locale));
    closeBtn.textContent = '\u00d7';
    closeBtn.style.cssText = 'border:none;background:transparent;color:#6B7280;font-size:16px;line-height:1;cursor:pointer;padding:0;width:44px;height:44px;display:grid;place-items:center;border-radius:8px;flex-shrink:0;';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.proactivePrompt) {
        this.behaviorTracker?.recordProactiveOutcome('dismissed', this.proactivePrompt.trigger);
        this.proactivePrompt = null;
      }
      this.markPreOpenDismissed();
      this.dismissPreOpenPanel(true);
      this.bubbleEl?.focus();
    });
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const questionEl = document.createElement('div');
    questionEl.style.cssText = 'padding:0 14px 8px;font-size:12.5px;color:#374151;line-height:1.5;flex-shrink:0;';
    questionEl.textContent = t('preopen.prompt', this.config.locale);
    panel.appendChild(questionEl);
    this.preOpenQuestionEl = questionEl;

    const optionsWrap = document.createElement('div');
    optionsWrap.className = 'cw-preopen-options';
    optionsWrap.style.cssText = 'flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;';
    panel.appendChild(optionsWrap);

    const escapeLink = document.createElement('button');
    escapeLink.type = 'button';
    escapeLink.className = 'cw-preopen-escape';
    const ec = this.config.primaryColor || '#006248';
    escapeLink.style.cssText = `display:block;flex-shrink:0;width:100%;min-height:44px;padding:10px 14px;text-align:center;font-size:11.5px;color:${ec};font-weight:600;cursor:pointer;transition:background 0.15s ease;border-radius:0 0 14px 14px;border:0;background:transparent;font-family:inherit;`;
    chromeLabelWithIcon(escapeLink, t('preopen.escape', this.config.locale), 'arrow', this.config.locale);
    this.preOpenEscapeEl = escapeLink;
    escapeLink.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dismissPreOpenPanel(true);
      if (!this.isOpen) this.toggle();
    });
    panel.appendChild(escapeLink);

    // Pointer interaction defers auto-dismiss (see armPreOpenAutoDismiss):
    // a visitor reading the options with cursor over the panel, or
    // mid-press on the first chip, must not have it collapse under
    // them and eat the click (VM visual 2026-12-31).
    panel.addEventListener('pointerenter', () => { this.preOpenPointerInside = true; });
    panel.addEventListener('pointerleave', () => {
      this.preOpenPointerInside = false;
      this.preOpenPointerDown = false;
    });
    panel.addEventListener('pointerdown', () => { this.preOpenPointerDown = true; });
    panel.addEventListener('pointerup', () => { this.preOpenPointerDown = false; });
    panel.addEventListener('pointercancel', () => { this.preOpenPointerDown = false; });

    document.body.appendChild(panel);
    this.preOpenPanelEl = panel;
    this.renderPreOpenOptions();

    setTimeout(() => {
      // fe1553: opening consumes the teaser (fe0153) even when the
      // visitor opened AND closed inside this 2s window — relying on
      // the force-dismiss !important to outrank this plain assignment
      // left the outcome to CSSOM priority handling.
      if (!this.preOpenCapped() && !this.isOpen && !this.widgetOpenedOnce && panel.parentNode
        && !this.consentPromptVisible()) {
        this.markPreOpenShown();
        panel.style.display = 'flex';
        // Arm the auto-dismiss window when the panel actually shows
        // (10s visible, same total lifetime as the old mount-armed
        // 12s) — a timer armed at mount also fired while hidden and
        // had to be fenced off from poisoning later shows (fe1953).
        this.armPreOpenAutoDismiss(10000);
      }
    }, 2000);
    document.addEventListener('click', this.boundDismissPreOpen);
  }

  private renderPreOpenOptions(overrideOptions?: string[]): void {
    if (!this.preOpenPanelEl) return;
    const wrap = this.preOpenPanelEl.querySelector('.cw-preopen-options');
    if (!wrap) return;
    // Config polling rebuilds these buttons; keep a keyboard visitor
    // on the same option instead of dropping them to <body>.
    const focusedIdx = [...wrap.querySelectorAll('.cw-preopen-option')]
      .indexOf(document.activeElement as Element);
    wrap.innerHTML = '';

    const rawOptions = overrideOptions?.length
      ? overrideOptions
      : this.config.starterOptions?.length
        ? this.config.starterOptions
        : this.defaultStarterOptions();
    // fe0353: same normalization as the in-chat chips — empty/
    // whitespace entries rendered dead rows that opened the chat
    // and sent nothing, and case-variant duplicates showed twice.
    const seenOptions = new Set<string>();
    const options = rawOptions
      .map((text) => String(text ?? '').trim())
      .filter((text) => {
        if (!text || seenOptions.has(text.toLowerCase())) return false;
        seenOptions.add(text.toLowerCase());
        return true;
      });

    options.forEach((text, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cw-preopen-option';
      row.style.cssText = `width:100%;min-height:44px;padding:8px 14px;display:flex;align-items:center;gap:8px;text-align:start;font-family:inherit;background:transparent;border:0;${i < options.length - 1 ? 'border-bottom:1px solid #F3F4F6;' : ''}transition:all 0.18s ease;cursor:pointer;`;

      const pill = document.createElement('span');
      pill.className = 'cw-preopen-pill';
      const pc = this.config.primaryColor || '#006248';
      pill.style.cssText = `display:inline-flex;align-items:center;padding:6px 12px;border-radius:9px;background:${this.hexToRgba(pc, 0.1)};color:${pc};font-size:12.5px;font-weight:500;white-space:normal;overflow-wrap:anywhere;min-width:0;border:1px solid ${this.hexToRgba(pc, 0.2)};transition:all 0.18s ease;line-height:1.3;flex:1;`;
      pill.textContent = localizeStarterLabel(text, this.config.locale);
      row.appendChild(pill);

      const chevron = document.createElement('span');
      chevron.className = 'cw-preopen-chevron';
      // Inline SVG, not the '›' font glyph: same font-environment
      // fragmentation class as the Restart U+21BB box (VM visual
      // 2026-12-25 05:53 clipped/fragmented on both sites).
      chevron.style.cssText = 'color:#6B7280;flex-shrink:0;transition:transform 0.15s ease;display:inline-flex;align-items:center;';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m9 6 6 6-6 6"/></svg>';
      row.appendChild(chevron);

      row.addEventListener('mouseenter', () => { row.style.background = '#F0FAF4'; pill.style.transform = dirForLocale(this.config.locale) === 'rtl' ? 'translateX(-3px)' : 'translateX(3px)'; });
      row.addEventListener('mouseleave', () => { row.style.background = 'transparent'; pill.style.transform = 'translateX(0)'; });
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.proactivePrompt) {
          this.behaviorTracker?.recordProactiveOutcome('clicked', this.proactivePrompt.trigger);
          this.proactivePrompt = null;
        }
        this.dismissPreOpenPanel(true);
        if (!this.isOpen) this.toggle();
        // fe1553: send the prompt directly — staging it through the
        // composer after a 150ms timer destroyed an unsent draft and
        // hit send()'s silent blocked branches (teaser closed, no
        // reply, no explanation: VM visual 2026-12-28 WagBreeze).
        this.sendPromptText(text);
      });
      wrap.appendChild(row);
    });
    if (focusedIdx >= 0) {
      const rows = wrap.querySelectorAll('.cw-preopen-option');
      (rows[Math.min(focusedIdx, rows.length - 1)] as HTMLElement | undefined)?.focus();
    }
  }

  private showPreOpenPanel(): void {
    if (this.preOpenCapped() || this.isOpen || !this.preOpenPanelEl) return;
    if (this.consentPromptVisible()) return;
    this.markPreOpenShown();
    this.revealPreOpenPanel();
    this.armPreOpenAutoDismiss(12000);
  }

  /** fe1953: show the panel, first clearing any !important
   *  suppression a prior dismiss wrote — a plain display:flex cannot
   *  override !important in a real browser (fe1553), so a re-shown
   *  panel (proactive prompt after the teaser window) stayed
   *  invisible and unclickable. */
  private revealPreOpenPanel(): void {
    if (!this.preOpenPanelEl) return;
    const style = this.preOpenPanelEl.style;
    style.removeProperty('display');
    style.removeProperty('visibility');
    style.removeProperty('pointer-events');
    style.setProperty('display', 'flex');
    style.setProperty('visibility', 'visible');
    style.setProperty('pointer-events', 'auto');
  }

  /** fe1953: arm the panel's single auto-dismiss window, replacing
   *  any pending one (mount teaser vs proactive prompt). */
  private armPreOpenAutoDismiss(ms: number, onFire?: () => void): void {
    if (this.preOpenAutoDismissTimer) clearTimeout(this.preOpenAutoDismissTimer);
    this.preOpenAutoDismissAction = onFire ?? (() => this.dismissPreOpenPanel());
    const action = this.preOpenAutoDismissAction;
    this.preOpenAutoDismissTimer = setTimeout(() => {
      this.preOpenAutoDismissTimer = null;
      // fe2053: expiry while a keyboard/SR visitor is tabbing
      // through the panel defers instead of cancelling — re-check
      // shortly, so the panel dismisses once focus leaves rather
      // than staying pinned over the host page for the session.
      // Same deferral for a pointer visitor hovering/pressing the
      // panel: collapsing under the cursor ate the first chip
      // click (VM visual 2026-12-31).
      if (this.preOpenPanelEl?.style.getPropertyValue('display') === 'flex'
        && (this.preOpenPanelEl.contains(document.activeElement)
          || this.preOpenPointerInside || this.preOpenPointerDown)) {
        this.armPreOpenAutoDismiss(1000, action);
        return;
      }
      this.preOpenAutoDismissAction = null;
      action();
    }, ms);
  }

  private dismissPreOpenPanel(force = false): void {
    const showing = this.preOpenPanelEl?.style.getPropertyValue('display') === 'flex';
    // Auto-dismiss must not remove the panel while a keyboard/SR
    // user is tabbing through it — that drops focus to <body>.
    // fe2053: defer, never cancel. This path previously cleared
    // the timer first and then returned on the focus guard, so a
    // panel focused at expiry stayed up forever after blur. Keep
    // any pending timer; if none is armed (outside click while
    // focused), arm the deferred check with the pending action.
    if (!force && showing && (this.preOpenPanelEl?.contains(document.activeElement)
      || this.preOpenPointerDown)) {
      if (!this.preOpenAutoDismissTimer) {
        this.armPreOpenAutoDismiss(1000, this.preOpenAutoDismissAction ?? undefined);
      }
      return;
    }
    if (this.preOpenAutoDismissTimer) {
      clearTimeout(this.preOpenAutoDismissTimer);
      this.preOpenAutoDismissTimer = null;
    }
    this.preOpenAutoDismissAction = null;
    // fe1953: a non-force dismiss can only dismiss a panel that is
    // actually showing. The mount timer firing while the panel was
    // hidden (visitor opened the chat first) wrote !important
    // suppression that poisoned a later proactive show — the timer
    // twin of the outside-click poisoning fe1553 fixed.
    if (!force && !showing) return;
    if (this.preOpenPanelEl) {
      this.preOpenPanelEl.style.setProperty('display', 'none', 'important');
      this.preOpenPanelEl.style.setProperty('visibility', 'hidden', 'important');
      this.preOpenPanelEl.style.setProperty('pointer-events', 'none', 'important');
    }
  }

  private defaultStarterOptions(): string[] {
    const type = canonicalWidgetTypeText(this.businessProfile);
    const locale = this.config.locale;
    if (/ecommerce|retail|store|shop|petsupplies|^pet$|^beauty$|^home$/.test(type)) {
      return [t('starter.ecommerce_0', locale), t('starter.ecommerce_1', locale), t('starter.ecommerce_2', locale)];
    }
    if (/clinic|dental|healthcare|hospital|medical|pharma/.test(type)) {
      return [t('starter.clinic_0', locale), t('starter.clinic_1', locale), t('starter.clinic_2', locale)];
    }
    if (/agency|consulting|services/.test(type)) {
      return [t('starter.default_0', locale), t('starter.default_1', locale), t('starter.default_2', locale)];
    }
    return [t('starter.default_0', locale), t('starter.default_1', locale), t('starter.default_2', locale)];
  }

  private createChatWindow(): void {
    const container = document.createElement('div');
    container.className = 'cw-container';
    container.setAttribute('role', 'dialog');
    // Non-modal by design: no backdrop, host page (e.g. checkout) stays
    // usable. Claiming aria-modal without a focus trap lied to AT and
    // stranded keyboard users tabbing into the page behind a "modal".
    container.setAttribute('aria-modal', 'false');
    container.setAttribute('aria-label', this.headerTitleText());
    container.setAttribute('lang', detectLocale(this.config.locale));
    container.setAttribute('dir', dirForLocale(this.config.locale));
    container.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen) { e.stopPropagation(); this.toggle(); }
    });
    container.style.cssText = this.getContainerStyles();
    container.style.setProperty('display', 'none', 'important');

    container.appendChild(this.createHeader());
    this.messagesEl = this.createMessagesArea();
    container.appendChild(this.messagesEl);
    this.actionPanel = this.createActionPanel();
    container.appendChild(this.actionPanel);
    this.takeoverEl = this.createTakeoverArea();
    container.appendChild(this.takeoverEl);
    // Handoff form sits ABOVE the input area: the input (and header
    // close X) stay reachable however tall the form gets — live
    // 2026-12-18 the form below the input covered the widget with
    // no way to dismiss it.
    this.handoffEl = this.createHandoffArea();
    container.appendChild(this.handoffEl);
    container.appendChild(this.createInputArea());

    // Do NOT append to DOM yet — only attach when the widget opens.
    this.container = container;

    if (this.config.autoOpen && !this.autoOpenFired) {
      // fe1653: mark fired at arm time, like the remote-config path.
      // Without it, a config poll after the visitor closed the
      // auto-opened chat re-armed auto-open and reopened it; and the
      // callback must not reopen a chat the visitor already opened
      // and closed themselves inside the delay.
      this.autoOpenFired = true;
      const delayMs = Math.max(0, Math.min((this.config.autoOpenDelay ?? 3), 60)) * 1000;
      this.autoOpenTimer = setTimeout(() => {
        this.autoOpenTimer = null;
        if (!this.isOpen && !this.widgetOpenedOnce) this.toggle({ focusInput: false });
      }, delayMs);
    }
  }

  private headerMonogram(): HTMLDivElement {
    const mono = document.createElement('div');
    mono.className = 'cw-logo cw-logo-monogram';
    mono.setAttribute('aria-hidden', 'true');
    mono.textContent = (String(this.headerTitleText() || '').trim()[0] || 'B').toUpperCase();
    mono.style.cssText = 'width:30px;height:30px;border-radius:8px;flex-shrink:0;display:grid;place-items:center;background:#fff;color:var(--cw-primary-color,#006248);font-size:14px;font-weight:800;border:1px solid rgba(255,255,255,0.25);box-sizing:border-box;';
    return mono;
  }

  private createHeader(): HTMLDivElement {
    const header = document.createElement('div');
    header.className = 'cw-header';
    this.headerEl = header;
    const c = this.config.primaryColor || '#006248';
    const cDark = this.darkenHex(c, 0.3);
    header.style.cssText = `background:linear-gradient(135deg,${cDark} 0%,${c} 100%);color:#fff;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;border-radius:18px 18px 0 0;`;

    const info = document.createElement('div');
    info.className = 'cw-header-info';
    info.style.cssText = 'display:flex;align-items:center;gap:9px;min-width:0;';
    // Avatar slot always present, same 30px rounded-square every tenant
    // (matches homepage Logo rx=32/160; circle crop distorted it — Burhan 2026-12-30):
    // tenant logo when configured/scanned, else a monogram initial
    // (BurFlow homepage tenant had no logoUrl, so its header sat
    // bare beside WagBreeze's logo — Burhan 2026-12-30).
    const logoUrl = sanitizeWidgetImageUrl(this.config.logoUrl || this.config.avatarUrl);
    if (logoUrl) {
      const logo = document.createElement('img');
      logo.className = 'cw-logo';
      logo.alt = '';
      capImageReferrer(logo);
      logo.style.cssText = 'width:30px;height:30px;border-radius:8px;object-fit:contain;flex-shrink:0;background:#fff;border:1px solid rgba(255,255,255,0.25);';
      logo.addEventListener('error', () => logo.replaceWith(this.headerMonogram()));
      logo.src = logoUrl;
      info.appendChild(logo);
      this.headerLogoEl = logo;
    } else {
      info.appendChild(this.headerMonogram());
    }
    const dot = document.createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:#34D399;flex-shrink:0;box-shadow:0 0 8px rgba(52,211,153,0.5);';
    info.appendChild(dot);
    const textWrap = document.createElement('div');
    // Long localized/company strings must shrink+wrap: without
    // min-width:0 the flex chain's min-width:auto pushes the
    // shrink-0 header buttons past the panel edge (Team4 02:32).
    textWrap.style.cssText = 'min-width:0;';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:600;font-size:14px;overflow-wrap:anywhere;';
    title.textContent = this.headerTitleText();
    this.headerTitleEl = title;
    textWrap.appendChild(title);
    const subtitle = document.createElement('div');
    // 11.5px (was 10.5px): the subtitle carries the AI disclosure —
    // keep it legible, especially dense Arabic glyphs (Team B).
    subtitle.style.cssText = 'font-size:11.5px;line-height:1.35;opacity:0.95;margin-top:1px;overflow-wrap:anywhere;';
    subtitle.textContent = this.headerSubtitleText();
    this.headerSubtitleEl = subtitle;
    textWrap.appendChild(subtitle);
    info.appendChild(textWrap);
    header.appendChild(info);

    const btnGroup = document.createElement('div');
    btnGroup.className = 'cw-header-actions';
    btnGroup.style.cssText = 'display:flex;align-items:center;gap:2px;flex-shrink:0;';

    // Visible language selector (VM visual 2026-12-31: no RTL/
    // language selector anywhere in the widget, so an Arabic/Urdu
    // visitor on an English tenant had no way to flip the chrome).
    // Native names, every shipped catalog + Roman Urdu; picking one
    // re-localizes the whole chrome incl. dir=rtl for ar/ur.
    const languageSelect = document.createElement('select');
    languageSelect.className = 'cw-language';
    languageSelect.setAttribute('aria-label', t('header.language', this.config.locale));
    languageSelect.title = t('header.language', this.config.locale);
    languageSelect.style.cssText = 'max-width:92px;height:44px;border:1px solid rgba(255,255,255,0.35);border-radius:8px;background:transparent;color:#fff;font-size:11.5px;font-family:inherit;padding:0 4px;cursor:pointer;';
    const LANGUAGE_NAMES: Record<string, string> = {
      en: 'English', ar: 'العربية', ur: 'اردو', 'ur-latn': 'Roman Urdu',
      es: 'Español', fr: 'Français', de: 'Deutsch', it: 'Italiano',
      pt: 'Português', nl: 'Nederlands', pl: 'Polski', cs: 'Čeština',
      sk: 'Slovenčina', sl: 'Slovenščina', hr: 'Hrvatski', bg: 'Български',
      el: 'Ελληνικά', hu: 'Magyar', ro: 'Română', sv: 'Svenska',
      da: 'Dansk', fi: 'Suomi', et: 'Eesti', lv: 'Latviešu',
      lt: 'Lietuvių', ga: 'Gaeilge', mt: 'Malti',
    };
    for (const code of ['en', 'ar', 'ur', 'ur-latn',
      ...LOCALES.filter((l) => !['en', 'ar', 'ur'].includes(l))]) {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = LANGUAGE_NAMES[code] || code;
      option.lang = code;
      // Dropdown list itself is OS-rendered on white; keep option
      // text dark or it inherits the header's white-on-white.
      option.style.color = '#111827';
      languageSelect.appendChild(option);
    }
    languageSelect.value = detectLocale(this.composerLocale());
    languageSelect.addEventListener('change', () => {
      this.setLocaleOverride(languageSelect.value);
    });
    this.languageSelectEl = languageSelect;
    btnGroup.appendChild(languageSelect);

    const humanBtn = document.createElement('button');
    humanBtn.type = 'button';
    humanBtn.className = 'cw-human';
    humanBtn.setAttribute('aria-label', t('human.button', this.config.locale));
    humanBtn.title = t('human.button', this.config.locale);
    humanBtn.style.cssText = 'background:none;border:none;color:#fff;cursor:pointer;padding:0;width:44px;height:44px;display:grid;place-items:center;border-radius:8px;font-size:16px;line-height:1;';
    // Inline SVG, never a font/emoji glyph: U+1F464 (and the restart
    // U+21BB below) render as box-glyph tofu on systems without an
    // emoji/symbol font (VM visual 2026-12-25, both widgets). The
    // localized aria-label carries the name; the icon is decorative.
    humanBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
    humanBtn.addEventListener('click', () => { void this.requestHumanAgent(); });
    btnGroup.appendChild(humanBtn);

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'cw-restart';
    restartBtn.setAttribute('aria-label', t('header.restart', this.config.locale));
    restartBtn.style.cssText = 'background:none;border:none;color:#fff;cursor:pointer;padding:0;width:44px;height:44px;display:grid;place-items:center;border-radius:8px;font-size:16px;line-height:1;';
    restartBtn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
    restartBtn.addEventListener('click', () => this.resetConversation());
    btnGroup.appendChild(restartBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cw-close';
    closeBtn.setAttribute('aria-label', t('header.close', this.config.locale));
    closeBtn.style.cssText = 'background:none;border:none;color:#fff;cursor:pointer;padding:0;width:44px;height:44px;display:grid;place-items:center;border-radius:8px;font-size:18px;line-height:1;';
    closeBtn.innerHTML = '&times;';
    closeBtn.addEventListener('click', () => this.toggle());
    btnGroup.appendChild(closeBtn);

    header.appendChild(btnGroup);

    return header;
  }

  private createMessagesArea(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'cw-messages';
    el.setAttribute('role', 'log');
    // Scrollable region must be keyboard-focusable: in a plain-text
    // conversation there may be no link/chip inside to tab to, leaving
    // keyboard-only visitors unable to scroll history (WCAG 2.1.1).
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', t('chat.messages', this.config.locale));
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-relevant', 'additions');
    el.style.cssText = 'flex:1 1 0;min-height:0;overflow-y:auto;padding:18px 16px;display:flex;flex-direction:column;gap:12px;background:#F8F9FB;overscroll-behavior:contain;';
    el.addEventListener('scroll', () => {
      this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
    }, { passive: true });
    return el;
  }

  private createActionPanel(): HTMLDivElement {
    const panel = document.createElement('div');
    panel.className = 'cw-action-panel';
    panel.style.cssText = 'padding:10px 16px 6px;display:none;flex-direction:column;gap:8px;border-top:1px solid #E5E7EB;background:#F3F4F6;flex-shrink:0;';
    return panel;
  }

  private createInputArea(): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cw-input-area';
    this.inputAreaEl = wrapper;
    wrapper.style.cssText = 'padding:0 16px 0;border-top:1px solid #E8ECF1;background:#fff;border-radius:0 0 18px 18px;flex-shrink:0;';

    const inputRow = document.createElement('div');
    inputRow.style.cssText = 'display:flex;gap:10px;align-items:flex-end;padding:12px 0 0;';

    const textarea = document.createElement('textarea');
    textarea.className = 'cw-input';
    textarea.setAttribute('aria-label', t('input.label', this.config.locale));
    textarea.setAttribute('dir', 'auto');
    textarea.setAttribute('enterkeyhint', 'send');
    textarea.placeholder = this.placeholders[0];
    textarea.rows = 1;
    textarea.style.cssText = 'flex:1;resize:none;border:1.5px solid #E0E4EB;border-radius:12px;padding:10px 12px;font-size:13.5px;font-family:inherit;outline:none;max-height:120px;min-height:44px;line-height:1.4;transition:border-color 0.15s ease,box-shadow 0.15s ease;background:#F8F9FB;';

    let phIdx = 0;
    this.placeholderInterval = setInterval(() => {
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      if (document.activeElement !== textarea && !textarea.value) {
        phIdx = (phIdx + 1) % this.placeholders.length;
        textarea.placeholder = this.placeholders[phIdx];
      }
    }, 3000);
    textarea.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && !isCompositionEnter(e)) {
        e.preventDefault();
        this.send();
      }
    });
    textarea.addEventListener('input', () => {
      textarea.style.height = 'auto';
      textarea.style.height = Math.min(textarea.scrollHeight, 120) + 'px';
      this.saveComposerDraft();
      this.updateCharCounter();
    });
    this.inputEl = textarea;

    const charCounter = document.createElement('div');
    charCounter.className = 'cw-char-counter';
    charCounter.id = 'cw-char-counter';
    // Visual only. As an aria-live region it spoke "1501/2000,
    // 1502/2000, ..." on every keystroke; threshold crossings are
    // announced once via the body-level announcer instead
    // (updateCharCounter), including why send disables past 2000.
    charCounter.setAttribute('aria-hidden', 'true');
    charCounter.style.cssText = 'font-size:11px;color:#6B7280;text-align:end;padding:2px 0 0;display:none;line-height:1.3;';
    this.charCounterEl = charCounter;

    const limitError = document.createElement('div');
    limitError.className = 'cw-input-limit-error';
    limitError.id = `cw-input-limit-error-${++messageIdCounter}`;
    limitError.setAttribute('dir', 'auto');
    // Visually hidden, NOT display:none — display:none would drop it
    // from the accessibility tree and aria-describedby would read empty.
    limitError.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;';
    this.inputLimitErrorEl = limitError;

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'cw-send';
    sendBtn.setAttribute('aria-label', t('input.send', this.config.locale));
    const sc = this.config.primaryColor || '#006248';
    sendBtn.style.cssText = `background:linear-gradient(135deg,${sc} 0%,${this.darkenHex(sc, 0.2)} 100%);color:#fff;border:none;border-radius:12px;width:44px;height:44px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;box-shadow:0 4px 16px ${this.hexToRgba(sc, 0.3)};transition:transform 0.15s ease,box-shadow 0.15s ease;`;
    sendBtn.innerHTML = this.getSendIconSvg();
    // ONE click handler for the button's whole life. Brain158
    // (visual 2026-12-24 20:07 PKT): updateSendButton() also
    // assigned onclick, so after any completed turn the button
    // carried two handlers. A typed click ran this listener's
    // send() first, which flipped isStreaming and replaced
    // onclick with abort() during the same click dispatch — and
    // the replaced handler then fired for that same click,
    // aborting the turn it had just started. Every typed
    // question after a chip failed instantly; chips and Try
    // again (which call send() directly) worked. The handler
    // decides send-vs-stop from state at click time instead.
    sendBtn.addEventListener('click', () => {
      if (this.isStreaming) this.abort();
      else this.send();
    });
    this.sendBtnEl = sendBtn;

    inputRow.appendChild(textarea);
    inputRow.appendChild(sendBtn);
    wrapper.appendChild(inputRow);
    wrapper.appendChild(charCounter);
    wrapper.appendChild(limitError);

    const footer = document.createElement('div');
    footer.className = 'cw-footer';
    footer.style.cssText = 'padding:5px 0 8px;text-align:center;';
    this.footerEl = footer;
    this.renderFooterText();
    this.applyBrandingFooter();
    wrapper.appendChild(footer);

    // Consent panel + privacy link (2026-12-31): the link row sits
    // outside .cw-footer so white-label hideBranding never hides the
    // withdraw/grant path; the panel it toggles lives inside the chat
    // because the fixed prompt card is hidden while the chat is open.
    const consentPanel = this.buildConsentSurface('cw-consent-panel');
    consentPanel.style.cssText = 'display:none;margin:10px 0 4px;padding:12px;border:1px solid #E5E7EB;border-radius:12px;background:#F8F9FB;text-align:start;';
    this.consentPanelEl = consentPanel;
    this.renderConsentSurface(consentPanel);
    wrapper.insertBefore(consentPanel, footer);

    const consentRow = document.createElement('div');
    consentRow.className = 'cw-consent-row';
    consentRow.style.cssText = 'padding:0 0 8px;text-align:center;display:none;';
    const consentLink = document.createElement('button');
    consentLink.type = 'button';
    consentLink.className = 'cw-consent-link';
    consentLink.style.cssText = 'background:none;border:none;padding:4px 8px;min-height:44px;font-size:10.5px;color:#6B7280;text-decoration:underline;text-underline-offset:2px;cursor:pointer;font-family:inherit;border-radius:6px;';
    consentLink.addEventListener('click', () => this.toggleConsentPanel());
    consentRow.appendChild(consentLink);
    this.consentRowEl = consentRow;
    wrapper.appendChild(consentRow);
    this.renderConsentLink();

    // fe1053: a reload / accidental navigation / mobile tab discard
    // must not eat a half-written question — restore the draft saved
    // for this tenant + session (see saveComposerDraft).
    this.restoreComposerDraft();
    return wrapper;
  }

  /** fe1053: the composer draft persists like the handoff draft
   *  (P1-6) — sessionStorage, scoped to tenant + session, so it
   *  survives a reload in this tab but never leaks into another
   *  tenant, another session, or a later visit. */
  private composerDraftKey(): string {
    return `cw-composer-draft:${this.config.tenantId || 'default'}:${this.config.sessionId || 'session'}`;
  }
  private saveComposerDraft(): void {
    try {
      const value = this.inputEl?.value || '';
      if (value) window.sessionStorage.setItem(this.composerDraftKey(), value);
      else window.sessionStorage.removeItem(this.composerDraftKey());
    } catch { /* private mode */ }
  }
  private clearComposerDraft(): void {
    try { window.sessionStorage.removeItem(this.composerDraftKey()); } catch { /* private mode */ }
  }
  private restoreComposerDraft(): void {
    if (!this.inputEl || this.inputEl.value) return;
    try {
      const draft = window.sessionStorage.getItem(this.composerDraftKey());
      if (!draft) return;
      this.inputEl.value = draft;
      this.inputEl.style.height = 'auto';
      this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 120) + 'px';
      this.updateCharCounter();
    } catch { /* private mode / corrupt draft */ }
  }

  private createTakeoverArea(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'cw-takeover';
    el.style.cssText = 'display:none;padding:0 16px 12px;background:#E8F5E9;border-top:1px solid #C8E6C9;flex-shrink:0;';
    return el;
  }

  private showTakeoverBanner(): void {
    if (!this.takeoverEl || this.takeoverShown) return;
    this.takeoverShown = true;
    this.takeoverEl.style.display = 'block';
    this.takeoverEl.innerHTML = `
      <div role="status" style="display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:12px;background:#fff;border:1px solid #E0E7FF;">
        <span aria-hidden="true" style="flex-shrink:0;display:inline-flex;margin-top:1px;">${chromeIconSvg('user', 16)}</span>
        <div>
          <p style="margin:0;font-size:12px;font-weight:600;color:${this.sanitizeColor(this.config.primaryColor)};">${t('takeover.banner_title', this.config.locale)}</p>
          <p style="margin:2px 0 0;font-size:12px;color:#6B7280;line-height:1.5;">${t('takeover.banner_desc', this.config.locale)}</p>
        </div>
      </div>`;
    // The banner container starts display:none (and the whole window
    // may be detached while closed), so a status region alone may
    // never fire — speak it through the body-level announcer too.
    this.announceStatus(`${t('takeover.banner_title', this.config.locale)}. ${t('takeover.banner_desc', this.config.locale)}`);
  }

  /** Hides the takeover banner when the agent releases control or disconnects. */
  private hideTakeoverBanner(): void {
    this.takeoverShown = false;
    if (this.takeoverEl) this.takeoverEl.style.display = 'none';
  }

  /** Removes the starter chips while a human agent is driving the session. */
  private hideStarterChips(): void {
    if (!this.messagesEl) return;
    // Chips render as .cw-message-chips now; the legacy selectors alone
    // matched nothing, so AI starter chips stayed tabbable/clickable
    // while a human was driving the session.
    const targets = this.messagesEl.querySelectorAll('.cw-message-chips,.cw-starter-chips,.cw-welcome-cards,.cw-welcome-section,.cw-welcome-escape,.cw-welcome-icon');
    const wasInside = [...targets].some((el) => this.focusInside(el));
    targets.forEach((el) => el.remove());
    this.refocusComposerIfLost(wasInside);
  }

  private createHandoffArea(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'cw-handoff';
    el.style.cssText = 'padding:0 16px 12px;display:none;background:#fff;border-top:1px solid #EEF2F7;flex-shrink:1;min-height:0;overflow-y:auto;';
    return el;
  }

  private updateHandoffVisibility(): void {
    // The form is intent-driven (see maybeShowHandoffForm), never ambient:
    // it appears on talk-to-sales / demo / callback signals, not by default.
  }

  private handoffDismissKey(): string {
    return `cw-handoff-dismissed:${this.config.tenantId || 'default'}:${this.config.sessionId || 'session'}`;
  }
  private isHandoffDismissed(): boolean {
    if (this.handoffDismissed) return true;
    try {
      if (window.sessionStorage.getItem(this.handoffDismissKey()) === '1') {
        this.handoffDismissed = true;
        return true;
      }
    } catch { /* private mode */ }
    return false;
  }
  private handoffDraftKey(sessionId?: string): string {
    return `cw-handoff-draft:${this.config.tenantId || 'default'}:${sessionId || this.config.sessionId || 'session'}`;
  }
  private handoffSubmittedKey(sessionId?: string): string {
    return `cw-handoff-submitted:${this.config.tenantId || 'default'}:${sessionId || this.config.sessionId || 'session'}`;
  }
  private isHandoffSubmitted(): boolean {
    try { return window.sessionStorage.getItem(this.handoffSubmittedKey()) === '1'; } catch { return false; }
  }
  /** Keep whatever the visitor typed so closing / a failed submit /
   *  reopening never loses the lead details (P1-6). */
  /** Form labels follow the visitor's chat language (Roman Urdu
   *  included) when their last message carries a clear signal;
   *  otherwise the site-configured locale. */
  private handoffLocale(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].role !== 'user') continue;
      const loc = formLocaleForVisitorMessage(this.messages[i].content);
      if (loc) return loc;
      break;
    }
    return this.config.locale || 'en';
  }

  private saveHandoffDraft(): void {
    if (!this.handoffEl) return;
    const val = (sel: string) =>
      (this.handoffEl!.querySelector(sel) as HTMLInputElement | null)?.value || '';
    const email = val('.cw-handoff-email');
    const phone = val('.cw-handoff-phone');
    const message = val('.cw-handoff-message');
    const name = val('.cw-handoff-name');
    const date = val('.cw-handoff-date');
    const time = val('.cw-handoff-time');
    try {
      if (email || phone || message || name || date || time) {
        window.sessionStorage.setItem(this.handoffDraftKey(),
          JSON.stringify({ email, phone, message, name, date, time }));
      } else {
        // fe1153: clearing every field must delete the stored draft —
        // otherwise the cleared personal details resurrect on the
        // next open (same rule as the composer draft, fe1053).
        window.sessionStorage.removeItem(this.handoffDraftKey());
      }
    } catch { /* private mode */ }
  }
  private restoreHandoffDraft(): void {
    if (!this.handoffEl) return;
    try {
      const raw = window.sessionStorage.getItem(this.handoffDraftKey());
      if (!raw) return;
      const draft = JSON.parse(raw);
      const set = (sel: string, v: unknown) => {
        const el = this.handoffEl!.querySelector(sel) as HTMLInputElement | null;
        if (el && typeof v === 'string') el.value = v;
      };
      set('.cw-handoff-email', draft.email);
      set('.cw-handoff-phone', draft.phone);
      set('.cw-handoff-message', draft.message);
      set('.cw-handoff-name', draft.name);
      set('.cw-handoff-date', draft.date);
      set('.cw-handoff-time', draft.time);
    } catch { /* private mode / corrupt draft */ }
  }
  /** Dismiss the follow-up form and return to chat. Auto triggers stay
   *  suppressed for the session, but closing is NOT forever (P1-6): if
   *  the visitor explicitly asks again ("book a demo"), the form
   *  reopens with their draft restored. */
  private dismissHandoffForm(): void {
    this.saveHandoffDraft();
    this.handoffDismissed = true;
    this.handoffShown = false;
    try { window.sessionStorage.setItem(this.handoffDismissKey(), '1'); } catch { /* private mode */ }
    if (this.handoffEl) {
      this.handoffEl.style.display = 'none';
      this.handoffEl.innerHTML = '';
    }
    this.inputEl?.focus();
  }
  /** Surface the lead-capture handoff form. `explicit` = the visitor
   *  themselves just asked (typed high-intent / talk-to-human): that
   *  overrides an earlier dismissal. A submitted lead is never
   *  re-asked in the session. */
  private maybeShowHandoffForm(opts?: { explicit?: boolean }): void {
    if (this.isHandoffSubmitted()) return;
    if (this.handoffShown && this.handoffEl?.style.display !== 'none'
      && this.handoffEl?.querySelector('.cw-handoff-email')) return;
    if (this.isHandoffDismissed() && !opts?.explicit) return;
    if (opts?.explicit) {
      this.handoffDismissed = false;
      try { window.sessionStorage.removeItem(this.handoffDismissKey()); } catch { /* private mode */ }
    }
    this.showHandoffForm();
  }

  private showHandoffForm(): void {
    if (!this.handoffEl) return;
    this.handoffShown = true;
    this.handoffEl.style.display = 'block';
    const inputStyle = 'border:1.5px solid #E0E4EB;border-radius:10px;padding:8px 12px;font-size:13px;font-family:inherit;background:#F8F9FB;width:100%;box-sizing:border-box;min-height:44px;';
    const labelStyle = 'display:block;font-size:11px;color:#4B5563;margin:0 0 4px;font-weight:500;';
    const uid = `cw-handoff-${++messageIdCounter}`;
    const loc = this.handoffLocale();
    const today = new Date().toISOString().slice(0, 10);
    this.handoffEl.innerHTML = `
      <div style="padding:8px 0;">
        <div style="display:flex;align-items:flex-start;gap:8px;margin:0 0 8px;">
          <p style="flex:1;min-width:0;font-size:12px;color:#4B5563;margin:4px 0 0;">${t('handoff.instruction', loc)}</p>
          <button type="button" class="cw-handoff-close" aria-label="${t('handoff.close', loc)}" title="${t('handoff.close', loc)}">&times;</button>
        </div>
        <div style="margin-bottom:8px;">
          <label for="${uid}-name" style="${labelStyle}">${t('handoff.name_label', loc)}</label>
          <input type="text" id="${uid}-name" name="name" autocomplete="name" class="cw-handoff-name cw-handoff-input" placeholder="${t('handoff.name_placeholder', loc)}" style="${inputStyle}" />
        </div>
        <label for="${uid}-email" style="${labelStyle}">${t('handoff.email_label', loc)}</label>
        <div style="margin-bottom:8px;">
          <input type="email" id="${uid}-email" name="email" autocomplete="email" inputmode="email" class="cw-handoff-email cw-handoff-input" placeholder="${t('handoff.email_placeholder', loc)}" aria-describedby="${uid}-error" style="${inputStyle}" />
        </div>
        <p id="${uid}-error" class="cw-handoff-error" role="alert" style="display:none;font-size:12px;color:#B91C1C;margin:0 0 8px;"></p>
        <div style="margin-bottom:8px;">
          <label for="${uid}-phone" style="${labelStyle}">${t('handoff.phone_label', loc)}</label>
          <input type="tel" id="${uid}-phone" name="phone" autocomplete="tel" inputmode="tel" class="cw-handoff-phone cw-handoff-input" placeholder="${t('handoff.phone_placeholder', loc) || 'Phone number'}" aria-describedby="${uid}-error" style="${inputStyle}" />
        </div>
        <div style="display:flex;gap:8px;margin-bottom:8px;">
          <div style="flex:1;min-width:0;">
            <label for="${uid}-date" style="${labelStyle}">${t('handoff.date_label', loc)}</label>
            <input type="date" id="${uid}-date" name="preferredDate" min="${today}" class="cw-handoff-date cw-handoff-input" style="${inputStyle}" />
          </div>
          <div style="flex:1;min-width:0;">
            <label for="${uid}-time" style="${labelStyle}">${t('handoff.time_label', loc)}</label>
            <input type="time" id="${uid}-time" name="preferredTime" class="cw-handoff-time cw-handoff-input" style="${inputStyle}" />
          </div>
        </div>
        <div style="margin-bottom:8px;">
          <label for="${uid}-message" style="${labelStyle}">${t('handoff.message_label', loc)}</label>
          <textarea id="${uid}-message" name="message" class="cw-handoff-message cw-handoff-input" placeholder="${t('handoff.message_placeholder', loc) || 'Additional notes'}" rows="2" style="${inputStyle}resize:vertical;min-height:48px;"></textarea>
        </div>
        <button type="button" class="cw-handoff-submit" style="background:linear-gradient(135deg,${this.sanitizeColor(this.config.primaryColor)} 0%,${this.darkenHex(this.sanitizeColor(this.config.primaryColor), 0.2)} 100%);color:#fff;border:none;border-radius:10px;padding:8px 16px;min-height:44px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;">${t('handoff.submit', loc)}</button>
        <button type="button" class="cw-handoff-dismiss">${t('handoff.dismiss', loc)}</button>
      </div>`;
    // fe1153: persist on every keystroke, like the composer draft
    // (fe1053) — saving only on dismiss/submit meant a reload or
    // mobile tab discard with the form open ate the typed lead
    // details P1-6 promised to keep.
    this.handoffEl.querySelectorAll('.cw-handoff-name,.cw-handoff-email,.cw-handoff-phone,.cw-handoff-date,.cw-handoff-time,.cw-handoff-message')
      .forEach((el) => el.addEventListener('input', () => this.saveHandoffDraft()));
    this.handoffEl.querySelector('.cw-handoff-submit')?.addEventListener('click', () => this.submitHandoff());
    this.handoffEl.querySelector('.cw-handoff-close')?.addEventListener('click', () => this.dismissHandoffForm());
    this.handoffEl.querySelector('.cw-handoff-dismiss')?.addEventListener('click', () => this.dismissHandoffForm());
    for (const sel of ['.cw-handoff-name', '.cw-handoff-email', '.cw-handoff-phone']) {
      this.handoffEl.querySelector(sel)?.addEventListener('keydown', (e) => {
        const ke = e as KeyboardEvent;
        if (ke.key === 'Enter' && !isCompositionEnter(ke)) this.submitHandoff();
      });
    }
    this.handoffEl.querySelector('.cw-handoff-message')?.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' && !ke.shiftKey && !isCompositionEnter(ke)) { e.preventDefault(); this.submitHandoff(); }
    });
    this.restoreHandoffDraft();
  }

  private async submitHandoff(): Promise<void> {
    if (!this.handoffEl || this.handoffSubmitting) return;
    const emailInput = this.handoffEl.querySelector('.cw-handoff-email') as HTMLInputElement | null;
    const phoneInput = this.handoffEl.querySelector('.cw-handoff-phone') as HTMLInputElement | null;
    const messageInput = this.handoffEl.querySelector('.cw-handoff-message') as HTMLTextAreaElement | null;
    const nameInput = this.handoffEl.querySelector('.cw-handoff-name') as HTMLInputElement | null;
    const dateInput = this.handoffEl.querySelector('.cw-handoff-date') as HTMLInputElement | null;
    const timeInput = this.handoffEl.querySelector('.cw-handoff-time') as HTMLInputElement | null;
    const submitBtn = this.handoffEl.querySelector('.cw-handoff-submit') as HTMLButtonElement | null;
    const loc = this.handoffLocale();
    const email = emailInput?.value.trim() || '';
    const phoneRaw = phoneInput?.value.trim() || '';
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
    const phoneOk = (phoneRaw.match(/\d/g) || []).length >= 7;
    // Email OR phone: a phone-only visitor (common on WhatsApp-first
    // markets) previously could not submit the form at all, though
    // the server lead path always accepted phone-only.
    if (!emailOk && !phoneOk) {
      const bad = email && !emailOk ? emailInput : (phoneRaw && !phoneOk ? phoneInput : emailInput);
      if (bad) {
        bad.style.borderColor = '#EF4444';
        bad.setAttribute('aria-invalid', 'true');
        bad.focus();
      }
      const errEl = this.handoffEl.querySelector('.cw-handoff-error') as HTMLElement | null;
      if (errEl) {
        errEl.textContent = t(email && !emailOk ? 'handoff.email_error' : 'handoff.contact_error', loc);
        errEl.style.display = 'block';
      }
      return;
    }
    emailInput?.removeAttribute('aria-invalid');
    phoneInput?.removeAttribute('aria-invalid');
    const phone = phoneOk ? phoneRaw : undefined;
    const message = messageInput?.value.trim() || undefined;
    const name = nameInput?.value.trim() || undefined;
    const preferredDate = dateInput?.value || undefined;
    const preferredTime = timeInput?.value || undefined;
    // Persist the draft before the request: even a tab close mid-submit
    // keeps the typed details for the next explicit reopen.
    this.saveHandoffDraft();
    // fe1753: capture the owning conversation + session + form. A
    // Restart (new session, maybe a new form already open) or a
    // dismiss/reopen while this submit is in flight must not let its
    // late settle wipe the new form, fake an error into it, steal
    // focus, or mark the new session submitted.
    const generation = this.conversationGeneration;
    const sessionId = this.config.sessionId;
    const formStillCurrent = () => generation === this.conversationGeneration
      && this.handoffShown
      && !!submitBtn && !!this.handoffEl?.contains(submitBtn);
    this.handoffSubmitting = true;
    this.handoffSubmittingGeneration = generation;
    // aria-disabled, not disabled: disabling the button while it holds
    // keyboard focus drops focus to <body>, and the failure path never
    // restored it. Double-send is already blocked by handoffSubmitting.
    if (submitBtn) {
      submitBtn.setAttribute('aria-disabled', 'true');
      submitBtn.style.opacity = '0.6';
      submitBtn.style.cursor = 'wait';
    }
    // Failure keeps the form and every typed value, with the error shown
    // inline and submit re-enabled for retry (P1-6) — previously the form
    // was replaced by error text and the lead was silently lost.
    const showInlineError = (key: string) => {
      if (!formStillCurrent()) return;
      const errEl = this.handoffEl?.querySelector('.cw-handoff-error') as HTMLElement | null;
      if (errEl) { errEl.textContent = t(key, loc); errEl.style.display = 'block'; }
    };
    const controller = typeof AbortController !== 'undefined'
      ? new AbortController()
      : undefined;
    const timer = controller
      ? setTimeout(() => controller.abort(), HANDOFF_SUBMIT_TIMEOUT_MS)
      : undefined;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.tenantId) headers['x-tenant-id'] = this.config.tenantId;
      if (this.config.apiKey) headers['x-api-key'] = this.config.apiKey;
      if (this.config.widgetToken) headers['x-widget-token'] = this.config.widgetToken;
      const res = await fetch(`${this.config.apiUrl}/api/widget/handoff`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, visitorEmail: emailOk ? email : undefined, phone, name, message, preferredDate, preferredTime }),
        signal: controller?.signal,
      });
      // fe1832: success only on the endpoint's JSON answer — a 200
      // proxy HTML/empty body never recorded the lead, so it takes
      // the inline-error path with form + typed values kept.
      if ((await readOkJson(res)).kind === 'json') {
        // fe1753: record the truth for the session that submitted,
        // even if the visitor has since restarted/dismissed — but
        // never mark the new session, and only render success into
        // the very form that submitted (still open).
        try {
          window.sessionStorage.setItem(this.handoffSubmittedKey(sessionId), '1');
          window.sessionStorage.removeItem(this.handoffDraftKey(sessionId));
        } catch { /* private mode */ }
        if (formStillCurrent() && this.handoffEl) {
          this.handoffEl.innerHTML = `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;"><p role="status" tabindex="-1" style="flex:1;font-size:12px;color:#047857;margin:0;"><span aria-hidden="true" style="display:inline-flex;vertical-align:-2px;margin-inline-end:5px;">${chromeIconSvg('check', 13)}</span>${t('handoff.success', loc)}</p><button type="button" class="cw-handoff-close" aria-label="${t('handoff.close', loc)}">&times;</button></div>`;
          this.handoffEl.querySelector('.cw-handoff-close')?.addEventListener('click', () => this.dismissHandoffForm());
          // Replacing the form would otherwise drop focus to <body>.
          (this.handoffEl.querySelector('p[tabindex]') as HTMLElement | null)?.focus();
        }
      } else {
        showInlineError('handoff.error');
      }
    } catch {
      showInlineError('handoff.network_error');
    } finally {
      // lat2353: cleared only once the request settles, so a fast
      // answer is never aborted afterwards. Latch always released
      // here — success, HTTP failure, network throw, or timeout
      // abort — so an explicit retry is never blocked.
      if (timer) clearTimeout(timer);
      // fe1753: only the owning conversation's settle clears the
      // latch, and only its own button is re-enabled — a stale
      // settle must not unlock a new session's in-flight submit.
      if (this.handoffSubmittingGeneration === generation) {
        this.handoffSubmitting = false;
        this.handoffSubmittingGeneration = null;
      }
      if (submitBtn) {
        submitBtn.removeAttribute('aria-disabled');
        submitBtn.style.opacity = '';
        submitBtn.style.cursor = '';
      }
    }
  }

  /**
   * Hard-DOM removal: physically remove every `.cw-bubble` and the
   * pre-open panel from the document so they cannot overlap the chat window.
   */
  private removeBubbleAndPanel(): void {
    document.querySelectorAll('.cw-bubble').forEach((el) => el.remove());
    if (this.bubbleEl?.parentNode) {
      this.bubbleEl.parentNode.removeChild(this.bubbleEl);
    }
  }

  /**
   * Re-create the bubble DOM node from scratch and append it to
   * document.body so it appears exactly as it did on first mount.
   */
  private reattachBubble(): void {
    if (!this.bubbleEl) return;
    if (this.bubbleEl.parentNode) return;
    this.bubbleEl.style.cssText = this.getBubbleStyles();
    document.body.appendChild(this.bubbleEl);
  }

  /** Enforce strict mutual exclusion between CLOSED / OPEN states. */
  private applyWidgetState(state: 'closed' | 'open'): void {
    this.widgetState = state;
    this.isOpen = state === 'open';
    this.bubbleEl?.setAttribute('aria-expanded', String(this.isOpen));
    document.documentElement.classList.toggle('cw-widget-open', this.isOpen);

    // Opening consumes the pre-open teaser on EVERY path (fe0153).
    // Only a mouse click dismissed it before (via the document
    // listener); keyboard Enter/Space, programmatic toggle() and
    // auto-open left it merely CSS-hidden under html.cw-widget-open,
    // so closing inside its lifetime brought the stale panel —
    // proactive question/options included — straight back.
    if (state === 'open') this.dismissPreOpenPanel(true);

    // --- bubble ---
    if (state === 'closed') {
      if (this.bubbleEl && !this.bubbleEl.parentNode) {
        this.bubbleEl.style.cssText = this.getBubbleStyles();
        document.body.appendChild(this.bubbleEl);
      } else if (this.bubbleEl) {
        this.bubbleEl.style.display = 'flex';
      }
    } else {
      if (this.bubbleEl?.parentNode) this.bubbleEl.parentNode.removeChild(this.bubbleEl);
    }

    // --- container ---
    if (this.container) {
      if (state === 'open') {
        if (!this.container.parentNode) document.body.appendChild(this.container);
        this.container.style.setProperty('display', 'flex', 'important');
        const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        this.container.style.animation = reduced ? 'none' : 'cw-slide-up 0.35s cubic-bezier(0.16,1,0.3,1)';
        // A2: keyboard may already be up when the widget opens.
        this.handleVisualViewport();
      } else {
        const focusInside = this.container.contains(document.activeElement);
        // A2: drop any keyboard adjustment so the next open starts
        // from the original box (handleVisualViewport re-applies).
        this.restoreKeyboardBox();
        this.container.style.setProperty('display', 'none', 'important');
        if (this.container.parentNode) this.container.parentNode.removeChild(this.container);
        // Closing removes the focused control from the DOM; return focus
        // to the launcher instead of dumping keyboard users at <body>.
        if (focusInside) this.bubbleEl?.focus();
      }
    }

    // design-defects-0232: notices follow the state — in-flow
    // above the composer when open, fixed above the bubble when
    // closed (a notice stranded in the detached container would
    // disappear; a fixed one would cover the input).
    // Integration 0253: freeze slice's positionConnectionError()
    // fixed-anchor superseded by this in-flow docking (same banner);
    // freeze token-retry ladder kept in index.ts.
    this.repositionNotices();
  }

  close(): void {
    if (!this.isOpen) return;
    this.applyWidgetState('closed');
  }

  toggle(opts?: { focusInput?: boolean }): void {
    if (this.isOpen) {
      this.applyWidgetState('closed');
      return;
    }
    this.applyWidgetState('open');
    this.widgetOpenedOnce = true;
    this.behaviorTracker?.recordWidgetOpen();
    if (!this.container) return;
    this.unreadCount = 0;
    this.updateBadge();
    // Auto-open must not steal focus from whatever the visitor is doing.
    if (opts?.focusInput !== false) this.inputEl?.focus();
    const isFirstOpen = this.messages.length === 0;
    if (isFirstOpen) {
      this.welcomeMessageId = this.addMessage({ role: 'assistant', content: this.getWelcomeMessage() }, { countUnread: false }).id;
      this.renderInitialActions();
    } else if (!this.messages.some((m) => m.role === 'user')) {
      // Returning visitor with only the restored welcome bubble:
      // starter chips were never re-rendered, so the widget opened
      // with no suggested questions at all.
      this.renderInitialActions();
    } else if (!this.messagesEl?.querySelector('.cw-message-chips')) {
      // Brain164: reopening a restored conversation (reload /
      // close+open) showed no chips at all — quick replies are
      // not persisted with messages. Re-offer starter chips
      // under the latest assistant message instead of a dead end.
      this.renderInitialActions(true);
    }
    this.renderUiState();
    this.scrollToBottom(true);
  }

  send(): void {
    const text = this.inputEl?.value.trim();
    if (text && text.length > 2000) {
      // Attempted send past the limit (Enter, or a programmatic fill):
      // never swallow it silently. The threshold announcement is
      // one-shot, so a screen-reader user who missed it pressed Enter
      // and heard nothing happen. Re-announce the localized reason on
      // every attempt (user-initiated, not keystroke spam) and refresh
      // invalid/describedby in case the value was set without an input
      // event. Typed text stays for shortening; nothing is sent.
      this.updateCharCounter();
      this.announceStatus(t('input.too_long', this.config.locale));
      return;
    }
    if (!text) return;
    // Composer copy follows the visitor's language from this message
    // on (placeholder refresh lands once the composer clears below;
    // noteVisitorMessageLanguage also repaints immediately when the
    // composer is already empty on a blocked send).
    this.noteVisitorMessageLanguage(text);
    if (this.isStreaming) {
      // Enter during a streaming turn: text stays, visitor is told
      // visibly (fe1553) instead of a silent no-op.
      this.showBusyNotice();
      return;
    }
    // Cross-tab double-send guard (P1-5): another tab is mid-turn on
    // this session — keep the typed text instead of sending a duplicate.
    // Never swallow silently (chip-no-reply 2026-12-26): a chip click
    // dropped here showed no bubble and no reply, while typed after
    // the lock expired worked. Tell the visitor; text stays put.
    // fe1553: visible notice too — the SR announce alone was silent
    // for sighted visitors.
    const idempotencyKey = this.isAwaitingToken() ? '' : this.claimSendLock(text);
    if (idempotencyKey === null) {
      this.showBusyNotice();
      return;
    }

    this.inputEl!.value = '';
    this.refreshComposerPlaceholder();
    this.inputEl!.style.height = 'auto';
    this.clearComposerDraft();
    this.updateCharCounter();
    if (this.isOpen && !this.container?.contains(document.activeElement)) this.inputEl?.focus();
    else if (this.isOpen && document.activeElement !== this.inputEl && (document.activeElement as HTMLElement)?.closest?.('.cw-message-chips,.cw-action-panel')) this.inputEl?.focus();
    this.clearUiState();
    this.fadeOutStarterChips();
    this.behaviorTracker?.recordMessageSent();
    if (this.isAwaitingToken()) {
      this.queueSend(text);
      return;
    }
    this.addMessage({ role: 'user', content: text });
    if (isHighIntentLeadMessage(text)) this.maybeShowHandoffForm({ explicit: true });
    this.streamResponse(text, idempotencyKey || undefined);
  }

  private fadeOutStarterChips(): void {
    if (!this.messagesEl) return;
    const targets = this.messagesEl.querySelectorAll('.cw-starter-chips,.cw-welcome-cards,.cw-welcome-section,.cw-welcome-escape,.cw-welcome-icon');
    if (!targets.length) return;
    targets.forEach((el) => {
      (el as HTMLElement).style.opacity = '0';
      (el as HTMLElement).style.transition = 'opacity 0.25s ease';
    });
    setTimeout(() => targets.forEach((el) => el.remove()), 250);
  }

  /** fe1553: every programmatic prompt (teaser option, in-chat chip,
   *  product-card ask, action button) sends through here, directly —
   *  never by overwriting the composer, which destroyed an unsent
   *  draft and funnelled chips into send()'s silent blocked
   *  branches. A blocked prompt (turn streaming, other tab holds the
   *  send lock) shows the visible busy notice and stages its text in
   *  the composer only when empty, so retry is one tap and a draft
   *  is never destroyed. */
  private sendPromptText(text: string): void {
    const prompt = text?.trim();
    if (!prompt) return;
    // fe0453: same 2000-char cap typed send() enforces. Server
    // ui_state payloads/options are unbounded widget-side (fe1953
    // sends the full untruncated option), so an over-limit chip was
    // sent as-is, rejected server-side, and its Try again replayed
    // the doomed turn. Refuse locally with the localized too_long
    // notice; stage in an empty composer for shortening (counter
    // shows the overage), never overwrite a draft — the chip stays
    // clickable once the draft is cleared.
    if (prompt.length > 2000) {
      if (this.inputEl && !this.inputEl.value.trim()) {
        this.inputEl.value = prompt;
        this.saveComposerDraft();
        this.updateCharCounter();
        this.updateSendButton();
      }
      this.showBusyNotice(t('input.too_long', this.config.locale), 'input.too_long');
      return;
    }
    const blocked = () => {
      if (this.inputEl && !this.inputEl.value.trim()) {
        this.inputEl.value = prompt;
        this.saveComposerDraft();
        this.updateCharCounter();
        this.updateSendButton();
      }
      this.showBusyNotice();
    };
    if (this.isStreaming) { blocked(); return; }
    const idempotencyKey = this.isAwaitingToken() ? '' : this.claimSendLock(prompt);
    if (idempotencyKey === null) { blocked(); return; }
    this.fadeOutStarterChips();
    this.clearUiState();
    this.behaviorTracker?.recordMessageSent();
    if (this.isAwaitingToken()) {
      this.queueSend(prompt);
      return;
    }
    this.addMessage({ role: 'user', content: prompt });
    if (isHighIntentLeadMessage(prompt)) this.maybeShowHandoffForm({ explicit: true });
    this.streamResponse(prompt, idempotencyKey || undefined);
  }

  private async requestHumanAgent(): Promise<void> {
    if (this.isStreaming || this.humanRequestInFlight) { this.showBusyNotice(); return; }
    const lockKey = this.claimSendLock('__human_request__');
    if (lockKey === null) { this.showBusyNotice(); return; }
    // fe1753: capture the owning conversation. Restart mints a new
    // session (and a new session-scoped send lock) while this fetch
    // is in flight; its late settle must not release the new turn's
    // lock, clear a new request's latch, or pop the lead form into
    // the fresh conversation.
    const generation = this.conversationGeneration;
    const sessionId = this.config.sessionId;
    const isCurrentConversation = () => generation === this.conversationGeneration;
    this.humanRequestInFlight = true;
    this.humanRequestGeneration = generation;
    this.humanTakeoverRequested = true;
    const msg = t('human.request', this.config.locale);
    // Conversation summary for the owner alert / handoff row: last turns,
    // not just the canned request line.
    const summary = [...this.messages.slice(-6).map((m) => `${m.role}: ${m.content}`), `user: ${msg}`]
      .join('\n').slice(0, 1900);
    this.addMessage({ role: 'user', content: msg });
    const assistantMsg = this.addMessage({ role: 'assistant', content: '', streaming: true });
    this.scrollToBottom(true);
    const controller = typeof AbortController !== 'undefined'
      ? new AbortController()
      : undefined;
    const timer = controller
      ? setTimeout(() => controller.abort(), HUMAN_REQUEST_TIMEOUT_MS)
      : undefined;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.tenantId) headers['x-tenant-id'] = this.config.tenantId;
      if (this.config.apiKey) headers['x-api-key'] = this.config.apiKey;
      if (this.config.widgetToken) headers['x-widget-token'] = this.config.widgetToken;
      const res = await fetch(`${this.config.apiUrl}/api/support/request-human`, {
        method: 'POST', headers,
        body: JSON.stringify({ sessionId, tenantId: this.config.tenantId, message: summary }),
        signal: controller?.signal,
      });
      // Honest confirmation: the request is recorded and the team is
      // notified via the existing alert path; nobody has "joined" yet.
      // Also surface the contact form so the visitor can leave an email
      // for the reply (creates/updates the lead on the same handoff).
      // fe1832: "sent" only on the endpoint's JSON answer — a 200
      // proxy HTML/empty body created no handoff and notified
      // nobody, so it shows the honest failure copy instead.
      const sent = (await readOkJson(res)).kind === 'json';
      if (isCurrentConversation()) {
        assistantMsg.content = sent ? t('human.sent', this.config.locale) : t('human.failure', this.config.locale);
        if (sent) this.maybeShowHandoffForm({ explicit: true });
      }
      if (!sent) console.warn(`[BurFlow Widget] Talk to Human failed: HTTP ${res.status}`);
    } catch (err: any) {
      // fe1632: generic frame only — err.message must not print
      // on the tenant page (raw error material / snippet risk).
      console.warn('[BurFlow Widget] Talk to Human error: request failed.');
      if (isCurrentConversation()) {
        assistantMsg.content = t('human.network_error', this.config.locale);
      }
    } finally {
      // lat2232: cleared only once the request settles, so a fast
      // answer is never aborted afterwards.
      if (timer) clearTimeout(timer);
      // Previously isStreaming was set here and never cleared, so one
      // click permanently blocked send()/chips for the session.
      assistantMsg.streaming = false;
      // fe1753: only the owning conversation's settle clears the
      // latch; the lock release is key-guarded (an unguarded release
      // after Restart deleted the NEW session's turn lock, since
      // the lock key follows the current sessionId). lockKey ''
      // means no storage lock was claimed — nothing to release.
      if (this.humanRequestGeneration === generation) {
        this.humanRequestInFlight = false;
        this.humanRequestGeneration = null;
      }
      if (lockKey) this.releaseSendLock(lockKey);
      if (isCurrentConversation()) {
        this.updateMessageContent(assistantMsg);
        this.scrollToBottom();
      }
    }
  }

  /**
   * Brain155 visual (2026-12-24 18:14 PKT): the unavailable
   * bubble said "tap Try again" but no button was visible —
   * only onError appended one (without scrolling it into
   * view); watchdog / empty-complete / catch / safety-net set
   * the same copy with no button at all. One helper owns the
   * unavailable bubble so every path carries the button.
   */
  private showUnavailable(
    assistantMsg: ChatMessage,
    userMessage: string,
    copy?: string,
    idempotencyKey?: string,
  ): void {
    assistantMsg.streaming = false;
    let usedLocalFallback = false;
    // Wiring dec30: the SSE fallback streams the generic server
    // text as a token before its complete event. That exact text
    // is not a partial answer — clear it so reason-aware/local
    // copy replaces it instead of reading as the reply.
    if (assistantMsg.content.trim() === CHAT_FALLBACK_RESPONSE) {
      assistantMsg.content = '';
    }
    if (!assistantMsg.content.replace(/[\u2728\s]/g, '')) {
      // Decline-last: a deterministic local answer (greeting,
      // thanks, arithmetic) beats any failure copy. Terminal
      // quota/gate copy still wins — retry/local cannot fix it
      // and the visitor must hear the real limit.
      const terminalCopy = copy === t('error.quota', this.config.locale)
        || copy === t('error.chat_unavailable', this.config.locale);
      const fallback = terminalCopy ? null : localFallbackAnswer(userMessage);
      usedLocalFallback = !!fallback;
      assistantMsg.content = fallback
        || copy
        || t('error.unavailable', this.config.locale);
    }
    // fe1653: only the turn that owns the live stream may clear the
    // shared streaming state — a stale/queued bubble settling late
    // must not un-stream a newer turn.
    if (!this.activeStreamMsg || this.activeStreamMsg === assistantMsg) {
      this.hideTypingIndicator();
      this.isStreaming = false;
      this.updateSendButton();
    }
    // A local fallback answer is a real answer, not a failure, and
    // terminal copy (month quota, ops2053 widget gate) must not
    // offer a retry that cannot succeed. Everything else reaching
    // here is a failed turn — including fe2053's partial streamed
    // text after a truncated stream / exhausted ladder, which
    // previously finalized with no Try again and read as the
    // complete answer.
    const isFailureCopy = !usedLocalFallback
      && copy !== t('error.quota', this.config.locale)
      && assistantMsg.content !== t('error.quota', this.config.locale)
      && copy !== t('error.chat_unavailable', this.config.locale)
      && assistantMsg.content !== t('error.chat_unavailable', this.config.locale);
    // fe0053: stamp the retry context BEFORE updateMessageContent
    // persists the bubble, so a reload / second tab restores the
    // Try again instead of a partial reading as complete or an
    // unavailable copy pointing at a button that is not there.
    assistantMsg.retry = isFailureCopy
      ? { userMessage, idempotencyKey }
      : undefined;
    this.updateMessageContent(assistantMsg);
    if (!isFailureCopy) { this.scrollToBottom(); return; }
    const msgEl = this.messagesEl?.querySelector(
      `[data-message-id="${assistantMsg.id}"]`) as HTMLDivElement | null;
    if (msgEl) this.appendTryAgain(msgEl, assistantMsg);
    this.scrollToBottom();
  }

  /** fe0053: one Try again renderer for the live failure path and
   *  for restored failure bubbles (renderMessage), so both carry
   *  the same replay semantics. */
  private appendTryAgain(msgEl: HTMLElement, assistantMsg: ChatMessage): void {
    const retry = assistantMsg.retry;
    if (!retry || msgEl.querySelector('.cw-try-again')) return;
    const { userMessage, idempotencyKey } = retry;
    const tryAgainBtn = document.createElement('button');
    tryAgainBtn.type = 'button';
    tryAgainBtn.className = 'cw-try-again';
    tryAgainBtn.textContent = t('chat.try_again', this.config.locale);
    tryAgainBtn.style.cssText = 'margin-top:8px;padding:8px 12px;min-height:44px;border:1px solid #D1D5DB;border-radius:8px;background:#fff;color:#374151;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit;transition:all 0.15s ease;align-self:flex-start;';
    tryAgainBtn.addEventListener('mouseenter', () => { tryAgainBtn.style.background = '#F3F4F6'; });
    tryAgainBtn.addEventListener('mouseleave', () => { tryAgainBtn.style.background = '#fff'; });
    tryAgainBtn.addEventListener('click', () => {
      if (this.isStreaming) { this.showBusyNotice(); return; }
      // Retry the SAME turn: keep the original user bubble (the
      // old input+send() path duplicated it) and reuse the
      // original idempotency key so a turn the server already
      // persisted replays instead of double-persisting.
      const key = this.isAwaitingToken()
        ? ''
        : this.claimSendLock(userMessage, idempotencyKey);
      if (key === null) { this.showBusyNotice(); return; }
      this.removedMessageIds.add(assistantMsg.id);
      // fe0153: persist the removal as a tombstone so other tabs drop
      // this bubble too — storage sync only added messages, so a
      // second tab kept the stale partial + Try again next to the
      // completed answer and its next save resurrected the bubble.
      this.persistRemovedMessageIds();
      this.messages = this.messages.filter((m) => m.id !== assistantMsg.id);
      const el = this.messagesEl?.querySelector(`[data-message-id="${assistantMsg.id}"]`);
      // fe2253: this bubble holds the focused Try again button;
      // removing it dropped keyboard/SR focus to <body> on the host
      // page, so the next Tab restarted from the tenant page top.
      // Same capture-then-refocus every sibling removal uses (stale
      // chips, action-panel clear, cross-tab tombstone); focus on
      // the host page is never stolen.
      const focusLost = this.focusInside(el);
      el?.remove();
      this.refocusComposerIfLost(focusLost);
      if (this.isAwaitingToken()) {
        this.queueSend(userMessage, { skipUserBubble: true });
        return;
      }
      void this.streamResponse(userMessage, key || idempotencyKey || undefined);
    });
    msgEl.appendChild(tryAgainBtn);
  }

  private async streamResponse(
    userMessage: string,
    idempotencyKey?: string,
    existingMsg?: ChatMessage,
  ): Promise<void> {
    const turnKey = idempotencyKey || this.activeIdempotencyKey || undefined;
    const generation = ++this.streamGeneration;
    const isCurrentTurn = () => generation === this.streamGeneration;
    this.isStreaming = true;
    this.updateSendButton();
    // Stale-clear: last turn's product cards/citations must never render
    // under this turn's answer if the stream sends none (or fails).
    // The active card and button groups are turn-scoped too: a
    // pricing/lead card from the previous turn re-rendered under a
    // later answer that sent no ui_state at all.
    if (this.uiState) {
      this.uiState = {
        ...this.uiState,
        productCards: [],
        citations: [],
        activeCard: undefined,
        buttons: [],
        suggestedActions: [],
      } as any;
    }
    this.quickReplies = [];
    this.suggestedOptions = [];
    this.cta = null;
    // Chips are turn-scoped in the DOM too, not only in state: the
    // previous answer's chips were removed only on a successful
    // onComplete, so a follow-up turn that failed (error / empty /
    // watchdog) left them rendered and clickable under the old
    // bubble next to the unavailable bubble + Try again (fe1753).
    // Clear them as the new turn starts; this turn's chips render
    // on its own completion. Starter chips share the class and are
    // likewise consumed by the first send.
    const staleChipEls = [...(this.messagesEl?.querySelectorAll('.cw-message-chips') || [])];
    const staleChipFocusLost = staleChipEls.some((el) => this.focusInside(el));
    staleChipEls.forEach((el) => el.remove());
    this.refocusComposerIfLost(staleChipFocusLost);

    // A queued pre-token send already rendered its placeholder while
    // waiting for the token; reuse it instead of stacking a second
    // empty bubble next to the streamed reply.
    const assistantMsg = existingMsg
      ?? this.addMessage({ role: 'assistant', content: '', streaming: true });
    assistantMsg.streaming = true;
    this.activeStreamMsg = assistantMsg;
    this.scrollToBottom(true);
    this.renderTypingIndicator();

    this.abortController = new AbortController();

    // Independent UI watchdog: even if the fetch/stream layer hangs
    // without settling (proxy buffering, throttled timers), the visitor
    // must never stare at an empty bubble forever. It must outlast the
    // stream attempt (25s) plus the non-stream fallback retry (25s) in
    // stream-client, or it would abort a slow-but-valid free-text answer
    // and show 'temporarily unavailable' while chips (fast deterministic
    // answers) kept working — the exact failure seen live 2026-12-18.
    // Ladder worst case is ~71s (25 stream + 1.5 + 20 + 4 + 20 JSON
    // retries); 90s outlasts it even when mobile timers throttle.
    // It must ALSO fire on a partial reply (chip-no-reply 2026-12-26):
    // heartbeat pings re-arm the stream idle timer to the 75s hard cap,
    // then hanging JSON retries stretch the ladder past 120s; with
    // content present the old watchdog no-opped, leaving
    // isStreaming stuck and chips silently dead. At 90s, finalize
    // whatever real text streamed (never replace it with unavailable)
    // and abort the ladder. fe2153: the partial branch used to
    // finalize silently, so the cut-off text read as the complete
    // answer with no retry — inconsistent with fe2053's truncated
    // stream, which keeps the partial AND offers Try again.
    // showUnavailable owns both shapes (empty -> unavailable copy,
    // partial -> kept text), adds exactly one Try again, and the
    // aborted ladder settling later through onError cannot
    // duplicate the button or the bubble. Try again replays the
    // same idempotency key and collects the stored answer if it
    // lands.
    const watchdog = setTimeout(() => {
      if (!isCurrentTurn() || !assistantMsg.streaming) return;
      this.showUnavailable(assistantMsg, userMessage, undefined, turnKey);
      this.abortController?.abort();
    }, 90_000);

    try {
      await streamChat({
      apiUrl: this.config.apiUrl,
      tenantId: this.config.tenantId,
      apiKey: this.config.apiKey,
      widgetToken: this.config.widgetToken,
      onTokenRefreshed: (token: string) => { if (isCurrentTurn()) this.config.widgetToken = token; },
      sessionId: this.config.sessionId,
      message: userMessage,
      idempotencyKey: turnKey,
      signal: this.abortController.signal,
      onToken: (delta) => {
        if (!isCurrentTurn()) return;
        assistantMsg.content += delta;
        this.updateMessageContent(assistantMsg);
        this.scrollToBottom();
      },
      onDone: () => {},
      onUiState: (uiState, cta, suggestedOptions, quickReplies, productCards, citations) => {
        if (!isCurrentTurn()) return;
        this.uiState = uiState || this.uiState || null;
        // Cards may arrive top-level (not nested in uiState) — merge so
        // renderProductCards always sees this turn's cards.
        if (Array.isArray(productCards) || Array.isArray(citations)) {
          this.uiState = {
            ...(this.uiState || { buttons: [], suggestedActions: [] }),
            productCards: Array.isArray(productCards) ? productCards : (this.uiState as any)?.productCards,
            citations: Array.isArray(citations) ? citations : (this.uiState as any)?.citations,
          } as any;
        }
        this.cta = cta || this.cta || null;
        if (Array.isArray(suggestedOptions)) {
          this.suggestedOptions = suggestedOptions;
        }
        if (Array.isArray(quickReplies)) {
          this.quickReplies = quickReplies;
        }
        if (shouldShowHandoffForUiState(this.uiState, this.cta)) this.maybeShowHandoffForm();
        this.renderUiState();
      },
      onHumanTakeover: () => {
        if (!isCurrentTurn()) return;
        if (this.humanTakeoverRequested) {
          this.showTakeoverBanner();
          this.hideStarterChips();
        }
      },
      onComplete: (fullContent) => {
        if (!isCurrentTurn()) return;
        if (fullContent) assistantMsg.content = fullContent;
        if (!assistantMsg.content.replace(/[\u2728\s]/g, '')) {
          this.showUnavailable(assistantMsg, userMessage, undefined, turnKey);
          return;
        }
        assistantMsg.streaming = false;
        this.updateMessageContent(assistantMsg);
        this.hideTypingIndicator();
        this.isStreaming = false;
        this.updateSendButton();

        // Render chips directly on the assistant message
        const msgEl = this.messagesEl?.querySelector(`[data-message-id="${assistantMsg.id}"]`) as HTMLDivElement;
        if (msgEl) {
          // Only the latest turn's chips stay visible — starter/static
          // chips lingering under the welcome bubble read as a loop.
          const staleChips = [...(this.messagesEl?.querySelectorAll('.cw-message-chips') || [])]
            .filter((el) => !msgEl.contains(el));
          const chipFocusLost = staleChips.some((el) => this.focusInside(el));
          staleChips.forEach((el) => el.remove());
          this.renderProductCards(msgEl);
          this.renderMessageChips(msgEl, this.quickReplies, this.suggestedOptions);
          this.refocusComposerIfLost(chipFocusLost);
        }

        if (this.suggestedOptions.length > 0 || this.quickReplies.length > 0 || this.uiState || this.cta) {
          this.renderUiState();
        } else {
          this.clearUiState();
        }
        // fe2153-dec29: scroll LAST, after cards/chips append and
        // the action panel settles. Scrolling before those appends
        // stranded a pinned visitor at the pre-card bottom with
        // this turn's product cards + suggested replies below the
        // fold and no scroll hint. Passive (fe0653): a visitor who
        // scrolled up mid-stream is still never yanked.
        this.scrollToBottom();
      },
      onError: (error) => {
        if (!isCurrentTurn()) return;
        // Over-cap busy (503 CHAT_BUSY after the retry ladder) gets
        // honest busy copy, not the generic unavailable bubble.
        // Monthly quota / spend cap exhausted gets honest limit
        // copy (quota1153 / ops1953); no Try-again button — it
        // cannot succeed until reset. Widget gate (paused /
        // domain not allowed, ops2053) likewise: honest terminal
        // copy, no Try again, no owner-setting leak. Generic rate
        // limit (ops2253) is temporary: honest copy, Try again.
        this.showUnavailable(
          assistantMsg,
          userMessage,
          error === CHAT_BUSY_MESSAGE
            ? t('error.busy', this.config.locale)
            : error === RATE_LIMITED_MESSAGE
              ? t('error.rate_limited', this.config.locale)
            : error === CONVERSATION_QUOTA_MESSAGE || error === MONTHLY_SPEND_LIMIT_MESSAGE
              ? t('error.quota', this.config.locale)
              : error === WIDGET_GATE_MESSAGE
                ? t('error.chat_unavailable', this.config.locale)
              : error === UNAVAILABLE_WARMING_UP_MESSAGE
                ? t('error.warming_up', this.config.locale)
              : error === UNAVAILABLE_TIMEOUT_MESSAGE
                ? t('error.timeout', this.config.locale)
              : error === UNAVAILABLE_GENERIC_MESSAGE
                ? t('error.unavailable', this.config.locale)
                : undefined,
          turnKey,
        );
      },
      });
    } catch {
      if (!isCurrentTurn()) {
        clearTimeout(watchdog);
        this.releaseSendLock(turnKey);
        return;
      }
      // streamChat routes failures to onError; this only guards against an
      // unexpected throw leaving the UI stuck in its streaming state (and
      // an unhandled rejection from send()). Fill the bubble too — an
      // aborted/silent stream must never leave an empty reply behind
      // (booking-intent turns showed exactly that blank bubble).
      // fe2253: a partial reply used to finalize silently here, so
      // the cut-off text read as the complete answer with no retry
      // — unlike fe2053 truncation / fe2153 watchdog. Route a
      // still-streaming bubble through showUnavailable (empty ->
      // unavailable copy, partial -> kept text + exactly one Try
      // again replaying the same key). The streaming flag is the
      // guard fe2153 left for this slice: onComplete and
      // showUnavailable (onError incl. terminal quota/gate copy,
      // watchdog) both clear it, so a throw after a complete
      // answer or terminal copy never gains a Try again.
      if (assistantMsg.streaming) {
        this.showUnavailable(assistantMsg, userMessage, undefined, turnKey);
      }
    }

    clearTimeout(watchdog);
    if (!isCurrentTurn()) {
      // Stopped/restarted turn settling late: its bubble was already
      // finalized by abort(); never run the safety net over a newer
      // turn (fe1653). Lock release stays key-guarded.
      this.releaseSendLock(turnKey);
      return;
    }
    if (this.activeStreamMsg === assistantMsg) this.activeStreamMsg = null;
    // Safety net: a stream that settled without onComplete/onError
    // (silent abort) still owes the visitor a visible reply.
    // fe2353: this only filled EMPTY bubbles, so a silent settle
    // after tokens left the partial streaming=true forever —
    // cursor stuck, cut-off text reading as the complete answer,
    // no Try again, and excluded from persistence so it vanished
    // on reload. Route a still-streaming bubble through
    // showUnavailable like fe2053 truncation / fe2153 watchdog /
    // fe2253 catch (empty -> unavailable copy, partial -> kept
    // text + exactly one Try again replaying the same key). The
    // streaming flag is the guard: onComplete and showUnavailable
    // (onError incl. terminal quota/gate copy, watchdog, catch)
    // both clear it, so a complete answer or terminal copy
    // settling silently never gains a Try again, and the
    // .cw-try-again guard prevents a duplicate button.
    if (assistantMsg.streaming) {
      this.showUnavailable(assistantMsg, userMessage, undefined, turnKey);
    }
    // Safety net: always reset streaming state even if callbacks are missed
    if (this.isStreaming) {
      this.isStreaming = false;
      this.updateSendButton();
    }
    this.hideTypingIndicator();
    this.releaseSendLock(turnKey);
  }

  abort(): void {
    // fe1653: invalidate the live turn first — its fetch settles
    // asynchronously, and a typed/chip send (or restart + send) can
    // start a newer turn before that settle lands. Without the
    // generation bump the old tail cleared isStreaming/typing for
    // the new turn and rendered fake "temporarily unavailable" for
    // a turn the visitor stopped on purpose.
    this.streamGeneration++;
    const stoppedMsg = this.activeStreamMsg;
    this.activeStreamMsg = null;
    this.abortController?.abort();
    this.abortController = null;
    this.isStreaming = false;
    if (stoppedMsg?.streaming) {
      stoppedMsg.streaming = false;
      if (stoppedMsg.content.replace(/[\u2728\s]/g, '')) {
        // Partial reply stays as-is, finalized (cursor off, persisted).
        this.updateMessageContent(stoppedMsg);
      } else {
        // Nothing arrived: drop the empty placeholder instead of
        // leaving a blank bubble or inventing an unavailable error.
        this.removedMessageIds.add(stoppedMsg.id);
        this.messages = this.messages.filter((m) => m.id !== stoppedMsg.id);
        this.messagesEl?.querySelector(`[data-message-id="${stoppedMsg.id}"]`)?.remove();
      }
      this.hideTypingIndicator();
    }
    this.updateSendButton();
  }

  resetConversation(): void {
    this.startFreshConversation(generateSessionId(), {
      persistSession: true, adoptStoredTranscript: false,
    });
  }

  /** Shared teardown for Restart here and a reset adopted from
   *  another tab (fe0253): same latches, abort, DOM wipe and channel
   *  rebind either way. The adopting tab must not clear the new
   *  session's stored transcript — the resetting tab already wrote
   *  its welcome (and possibly turns) there — it loads it instead. */
  private startFreshConversation(
    nextSessionId: string,
    opts: { persistSession: boolean; adoptStoredTranscript: boolean },
  ): void {
    const transcriptFocusLost = this.focusInside(this.messagesEl)
      || this.focusInside(this.handoffEl) || this.focusInside(this.takeoverEl)
      || this.focusInside(this.actionPanel);
    this.releaseSendLock();
    const oldDraftKey = this.composerDraftKey();
    const oldHandoffDraftKey = this.handoffDraftKey();
    const oldMsgKey = this.getMessageStorageKey();
    const oldRemovedKey = this.getRemovedStorageKey();
    // fe1753: a fresh conversation owns fresh human/handoff latches;
    // requests still in flight from the old session settle as stale
    // (generation mismatch) and cannot touch this conversation.
    this.conversationGeneration++;
    this.humanRequestInFlight = false;
    this.humanRequestGeneration = null;
    this.handoffSubmitting = false;
    this.handoffSubmittingGeneration = null;
    this.abort();
    this.clearPendingSends();
    this.welcomeMessageId = null;
    // A fresh conversation re-detects the visitor's language from
    // their next message; an explicit selector pick still stands.
    // Selector + placeholder follow the clear at once — restart
    // after a Roman Urdu chat kept "Roman Urdu" selected over
    // English chrome (widget0632).
    this.visitorLocale = null;
    this.syncLanguageSelect();
    this.refreshComposerPlaceholder();
    this.messages = [];
    this.uiState = null;
    this.cta = null;
    this.suggestedOptions = [];
    this.quickReplies = [];
    this.suggestionHistory = [];
    this.humanTakeoverRequested = false;
    // fe1753: the old conversation's unread badge dies with it — a
    // reset adopted into a closed tab otherwise kept announcing the
    // discarded conversation's replies as unread.
    this.unreadCount = 0;
    this.updateBadge();
    this.takeoverShown = false;
    this.handoffShown = false;
    this.handoffDismissed = false;
    if (this.messagesEl) {
      this.messagesEl.innerHTML = '';
    }
    if (this.takeoverEl) this.takeoverEl.style.display = 'none';
    if (this.handoffEl) {
      this.handoffEl.style.display = 'none';
      // fe1753: the old session's typed lead details must not linger
      // in the DOM of the fresh conversation.
      this.handoffEl.innerHTML = '';
    }
    this.clearUiState();
    // fe1053: the old conversation's unsent draft must not carry
    // into the fresh one (same rule as the handoff fields above) —
    // clear the composer and its stored draft under the old key.
    if (this.inputEl) {
      this.inputEl.value = '';
      this.inputEl.style.height = 'auto';
      this.updateCharCounter();
      // Composer is empty now: placeholder in the fresh locale,
      // not the discarded conversation's (widget0632).
      this.refreshComposerPlaceholder();
    }
    try { window.sessionStorage.removeItem(oldDraftKey); } catch { /* private mode */ }
    // fe1153: the old session's lead draft goes too — it must not
    // linger in sessionStorage after the conversation it belonged
    // to was restarted away.
    try { window.sessionStorage.removeItem(oldHandoffDraftKey); } catch { /* private mode */ }
    this.config.sessionId = nextSessionId;
    if (opts.persistSession) {
      const key = this.getSessionStorageKey();
      if (key) {
        try {
          const wrapped = JSON.stringify({ sessionId: this.config.sessionId, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
          window.localStorage.setItem(key, wrapped);
        } catch { /* ignore */ }
      }
    }
    // Clear stored messages for the new session (own Restart only —
    // an adopted session's transcript belongs to the resetting tab),
    // and the old session's transcript so it does not linger as an
    // orphan (P2-8 partial) or get resurrected by this tab's saves.
    const msgKey = this.getMessageStorageKey();
    if (msgKey && !opts.adoptStoredTranscript) {
      try { window.localStorage.removeItem(msgKey); } catch { /* ignore */ }
    }
    if (oldMsgKey && oldMsgKey !== msgKey) {
      try { window.localStorage.removeItem(oldMsgKey); } catch { /* ignore */ }
    }
    // fe0153: the old session's tombstones go with its transcript.
    const removedKey = this.getRemovedStorageKey();
    if (removedKey && !opts.adoptStoredTranscript) {
      try { window.localStorage.removeItem(removedKey); } catch { /* ignore */ }
    }
    if (oldRemovedKey && oldRemovedKey !== removedKey) {
      try { window.localStorage.removeItem(oldRemovedKey); } catch { /* ignore */ }
    }
    this.removedMessageIds.clear();
    this.lastAgentSeq = 0;
    // fe1853: the operator channel was bound to the old session —
    // abort/resubscribe under the freshly minted one so the new
    // conversation neither receives the old one's operator messages
    // nor misses its own.
    this.rebindTakeoverChannel();
    if (opts.adoptStoredTranscript) this.loadMessages();
    if (this.messages.length === 0) {
      this.welcomeMessageId = this.addMessage({ role: 'assistant', content: this.getWelcomeMessage() }, { countUnread: false }).id;
    }
    // Starter actions belong to a conversation that has not started;
    // an adopted transcript with visitor turns must not regain them.
    if (!this.messages.some((m) => m.role === 'user')) {
      this.renderInitialActions();
    }
    this.scrollToBottom(true);
    // The transcript wipe removed whatever held focus; land on the
    // composer. Focus on the restart button itself is untouched.
    this.refocusComposerIfLost(transcriptFocusLost);
  }

  private addMessage(
    partial: Omit<ChatMessage, 'id' | 'timestamp'>,
    opts?: { countUnread?: boolean },
  ): ChatMessage {
    const msg: ChatMessage = {
      id: nextId(),
      timestamp: Date.now(),
      ...partial,
    };
    this.messages.push(msg);
    this.renderMessage(msg);
    this.saveMessages();
    // fe1753: the welcome greeting is not an unread reply (fe1353) —
    // a reset adopted into a closed widget badged its own greeting.
    if (msg.role === 'assistant' && !this.isOpen && opts?.countUnread !== false) {
      this.unreadCount++;
      this.updateBadge();
    }
    this.updateHandoffVisibility();
    return msg;
  }

  private renderMessage(msg: ChatMessage): void {
    if (!this.messagesEl) return;
    const el = document.createElement('div');
    el.className = `cw-message cw-message-${msg.role}`;
    el.setAttribute('data-message-id', msg.id);
    // Row direction follows the message's own content, not only the
    // widget locale: an Arabic reply on an English homepage otherwise
    // right-aligns its text (dir=auto) inside a left bubble with LTR
    // chip flow (visual-0753). Logical alignment/tails/timestamp then
    // mirror with the content. Neutral content keeps the locale dir.
    el.setAttribute('dir', dirForText(msg.content) ?? dirForLocale(this.config.locale));
    el.style.cssText = msg.role === 'user'
      ? 'display:flex;flex-direction:column;align-items:flex-end;width:100%;position:relative;'
      : 'display:flex;flex-direction:column;align-items:flex-start;width:100%;position:relative;';

    const bubble = document.createElement('div');
    bubble.className = 'cw-message-bubble';
    const isUser = msg.role === 'user';
    const isAgent = msg.sender === 'agent';
    const uc = this.config.primaryColor || '#006248';
    // Logical tail corners: user bubble sits at inline-end, assistant at
    // inline-start; physical bottom-right/left put the tail on the wrong
    // side under dir=rtl (Team4 2026-12-25).
    const bubbleStyle = isUser
      ? `background:linear-gradient(135deg,${uc} 0%,${this.darkenHex(uc, 0.2)} 100%);color:#fff;border-end-end-radius:6px;box-shadow:none;`
      : isAgent
        ? 'background:#E8F5E9;color:#1F2937;border:1px solid #C8E6C9;border-end-start-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.04);'
        : 'background:#F3F4F6;color:#1F2937;border-end-start-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.04);';
    bubble.style.cssText = `max-width:82%;padding:10px 14px;border-radius:16px;font-size:13.5px;line-height:1.55;word-wrap:break-word;${bubbleStyle}`;

    if (!isUser) {
      const icon = document.createElement('span');
      icon.style.cssText = 'margin-inline-end:6px;opacity:0.6;display:inline-flex;vertical-align:-2px;';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = chromeIconSvg(isAgent ? 'user' : 'sparkles', 13);
      bubble.appendChild(icon);
    }

    if (isAgent) {
      const label = document.createElement('div');
      label.className = 'cw-agent-label';
      label.textContent = t('agent.label', this.config.locale);
      label.style.cssText = `font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${this.config.primaryColor || '#006248'};margin-bottom:4px;`;
      bubble.appendChild(label);
    }

    const content = document.createElement('div');
    content.className = 'cw-message-content';
    content.setAttribute('dir', 'auto');
    // Language of parts: an Urdu/Arabic reply on an English widget
    // inherited lang="en" and was read in an English voice (visual-0953).
    const contentLang = langForText(msg.content);
    if (contentLang) content.setAttribute('lang', contentLang);
    if (isUser) {
      // fe0353: Shift+Enter lines in the visitor's own message
      // collapsed to spaces (no pre-wrap anywhere on the bubble);
      // assistant text gets <br> from renderMarkdown instead.
      content.style.whiteSpace = 'pre-wrap';
      content.textContent = msg.content;
    } else {
      content.innerHTML = this.renderMarkdown(msg.content);
    }
    bubble.appendChild(content);

    if (msg.streaming) {
      const cursor = document.createElement('span');
      cursor.className = 'cw-cursor';
      cursor.setAttribute('aria-hidden', 'true');
      cursor.style.cssText = 'display:inline-block;width:2px;height:14px;background:' + (isUser ? '#fff' : (this.config.primaryColor || '#006248')) + ';margin-inline-start:2px;animation:cw-blink 1s step-end infinite;vertical-align:text-bottom;';
      bubble.appendChild(cursor);
    }

    el.appendChild(bubble);

    const ts = document.createElement('div');
    const time = formatMessageTime(msg.timestamp, this.config.locale);
    ts.textContent = time;
    ts.className = 'cw-msg-time';
    ts.style.cssText = `font-size:10px;color:#6B7280;margin-top:4px;opacity:0.9;transition:opacity 0.15s ease;${isUser ? 'text-align:end;padding-inline-end:4px;' : 'text-align:start;padding-inline-start:0;'}`;
    el.appendChild(ts);
    el.addEventListener('mouseenter', () => { ts.style.opacity = '1'; });
    el.addEventListener('mouseleave', () => { ts.style.opacity = '0.9'; });

    // fe0053: a restored failed-turn bubble re-renders its Try
    // again (live path appends via showUnavailable; the guard in
    // appendTryAgain keeps exactly one).
    if (msg.retry) this.appendTryAgain(el, msg);

    this.messagesEl.appendChild(el);
  }


  /** Graceful card media fallback when the tenant record has no
   *  usable image: tenant-accent tint, image icon and product
   *  initial — same 92px media area/radius as a real photo, never
   *  a bare letter on grey. Layout/typography identical for every
   *  tenant; only the accent colour is tenant branding. */
  private cardMediaFallback(title: unknown): HTMLDivElement {
    const placeholder = document.createElement('div');
    placeholder.className = 'cw-card-media-placeholder';
    placeholder.setAttribute('aria-hidden', 'true');
    placeholder.style.cssText = 'width:100%;height:92px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;background:linear-gradient(135deg,color-mix(in srgb, var(--cw-primary-color,#006248) 16%, white),color-mix(in srgb, var(--cw-primary-color,#006248) 6%, white));color:var(--cw-primary-color,#006248);';
    placeholder.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-4.5-4.5L6 21"/></svg>';
    const initial = document.createElement('span');
    initial.textContent = (String(title || '').trim()[0] || '•').toUpperCase();
    initial.style.cssText = 'font-size:13px;font-weight:800;letter-spacing:0.08em;line-height:1;';
    placeholder.appendChild(initial);
    return placeholder;
  }

  /** Product cards + source citations from the tenant's own chunks,
   *  rendered under the answer: image, title, price, view link. */
  private renderProductCards(msgEl: HTMLDivElement): void {
    msgEl.querySelectorAll('.cw-product-cards,.cw-citations').forEach((el) => el.remove());
    const cards: any[] = Array.isArray((this.uiState as any)?.productCards)
      ? (this.uiState as any).productCards : [];
    const citations: any[] = Array.isArray((this.uiState as any)?.citations)
      ? (this.uiState as any).citations : [];
    if (cards.length > 0) {
      const wrap = document.createElement('div');
      wrap.className = 'cw-product-cards';
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-label', this.cardCta('').groupLabel);
      wrap.tabIndex = 0;
      // Brain164: as a flex-column child the row's min-width:auto
      // let 3x148px cards overflow the panel and clip instead of
      // scrolling. Stretch + min-width:0 + max-width keeps the
      // scroll region inside the message column.
      wrap.style.cssText = 'display:flex;gap:8px;margin-top:8px;overflow-x:hidden;overflow-y:hidden;width:100%;max-width:100%;min-width:0;align-self:stretch;box-sizing:border-box;';
      for (const card of cards.slice(0, 3)) {
        const safeUrl = sanitizeWidgetUrl(card.url);
        const safeImage = sanitizeWidgetImageUrl(card.imageUrl);
        const el = document.createElement(safeUrl ? 'a' : 'div') as HTMLElement;
        if (safeUrl) {
          (el as HTMLAnchorElement).href = safeUrl;
          (el as HTMLAnchorElement).target = '_blank';
          (el as HTMLAnchorElement).rel = 'noopener noreferrer';
        }
        el.style.cssText = 'flex:1 1 0;width:auto;max-width:100%;min-width:0;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;background:#fff;text-decoration:none;color:#111827;display:flex;flex-direction:column;box-sizing:border-box;';
        if (safeImage) {
          const img = document.createElement('img');
          capImageReferrer(img);
          img.alt = ''; // title text next to it names the card/link
          // Eager, not lazy: at most 3 cards inside an already-open
          // chat, and lazy defers the horizontally offscreen 2nd/3rd
          // card images so they render blank (VM visual 2026-12-25
          // 05:53). A broken image collapses instead of leaving a
          // blank 92px block.
          img.loading = 'eager';
          img.decoding = 'async';
          img.style.cssText = 'width:100%;height:92px;object-fit:cover;display:block;background:#F3F4F6;';
          // Broken image swaps to the same graceful fallback as a
          // missing one — never a collapsed/uneven card top.
          // Listener BEFORE src: a cached-broken URL can error
          // before a post-src listener attaches in some webviews,
          // leaving the broken glyph on the card (widget0632).
          img.addEventListener('error', () => img.replaceWith(this.cardMediaFallback(card.title)));
          img.src = safeImage;
          el.appendChild(img);
        } else {
          el.appendChild(this.cardMediaFallback(card.title));
        }
        const body = document.createElement('div');
        body.style.cssText = 'padding:8px;display:flex;flex-direction:column;gap:2px;';
        const title = document.createElement('div');
        title.setAttribute('dir', 'auto');
        title.textContent = card.title || '';
        title.style.cssText = 'font-size:12px;font-weight:600;line-height:1.3;overflow-wrap:anywhere;';
        body.appendChild(title);
        if (card.price) {
          // Compare-at is the WAS price (text answers say "was X"):
          // rendering both amounts bare in one bold style left the
          // visitor unable to tell which price they pay, and a stale
          // compare-at at/below the current price printed as a fake
          // discount. Current price plain, was price struck + muted
          // with a localized sr-only label, both <bdi>-isolated so an
          // RTL panel cannot reorder the amounts (fe2232).
          const price = document.createElement('div');
          price.style.cssText = 'font-size:12.5px;font-weight:700;color:var(--cw-primary-color,#006248);display:flex;gap:6px;flex-wrap:wrap;align-items:baseline;';
          const current = document.createElement('bdi');
          current.textContent = card.price;
          price.appendChild(current);
          const nowAmt = cardPriceAmount(card.price);
          const wasAmt = card.compareAtPrice ? cardPriceAmount(card.compareAtPrice) : null;
          const showWas = !!card.compareAtPrice
            && !(nowAmt !== null && wasAmt !== null && wasAmt <= nowAmt);
          if (showWas) {
            const was = document.createElement('s');
            was.style.cssText = 'font-size:11.5px;font-weight:500;color:#6B7280;text-decoration:line-through;';
            const sr = document.createElement('span');
            sr.className = 'cw-sr-only';
            sr.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;';
            sr.textContent = `${t('product.was', this.config.locale)} `;
            was.appendChild(sr);
            const wasBdi = document.createElement('bdi');
            wasBdi.textContent = card.compareAtPrice;
            was.appendChild(wasBdi);
            price.appendChild(was);
          }
          body.appendChild(price);
        }
        if (card.availability) {
          const avail = document.createElement('div');
          avail.setAttribute('dir', 'auto');
          avail.textContent = card.availability;
          avail.style.cssText = 'font-size:11px;color:#6B7280;';
          body.appendChild(avail);
        }
        if (safeUrl) {
          const view = document.createElement('div');
          chromeLabelWithIcon(view, this.cardCta(card.title).viewLabel, 'arrow', this.config.locale);
          view.style.cssText = 'font-size:11.5px;font-weight:600;color:var(--cw-primary-color,#006248);margin-top:2px;';
          body.appendChild(view);
        } else if (card.title) {
          // A card without a URL was a dead end. Give it a real next
          // step: ask in chat with this vertical's own wording
          // (order / book / reserve / consult …), where the matching
          // deterministic path replies for exactly this item.
          const cta = this.cardCta(card.title);
          const ask = document.createElement('button');
          ask.type = 'button';
          // cw-card-order kept as a legacy alias for existing probes.
          ask.className = 'cw-card-cta cw-card-order';
          ask.dataset.ctaKind = cta.kind;
          chromeLabelWithIcon(ask, cta.label, 'arrow', this.config.locale);
          ask.style.cssText = 'font-size:11.5px;font-weight:600;color:var(--cw-primary-color,#006248);margin-top:2px;padding:4px 0;min-height:44px;background:none;border:none;cursor:pointer;text-align:start;font-family:inherit;';
          ask.addEventListener('click', () => {
            this.sendPromptText(cta.payload);
          });
          body.appendChild(ask);
        }
        el.appendChild(body);
        if (safeUrl) this.appendNewTabWarning(el);
        wrap.appendChild(el);
      }
      msgEl.appendChild(wrap);
    }
    if (citations.length > 0) {
      const cite = document.createElement('div');
      cite.className = 'cw-citations';
      cite.style.cssText = 'margin-top:6px;font-size:11px;color:#6B7280;display:flex;gap:8px;flex-wrap:wrap;';
      const label = document.createElement('span');
      label.textContent = t('product.source', this.config.locale);
      cite.appendChild(label);
      for (const c of citations.slice(0, 3)) {
        const safeUrl = sanitizeWidgetUrl(c.url);
        // One source per answer line: label (link when the source is
        // a page) plus the grounding snippet when the server sent
        // one — a knowledge-base section has no URL to click, so the
        // snippet is what lets the visitor verify the answer.
        const item = document.createElement('span');
        item.className = 'cw-citation';
        item.style.cssText = 'display:inline-flex;flex-direction:column;gap:1px;max-width:100%;';
        if (!safeUrl) {
          // Unsafe/missing URL: show the label as plain text, never a
          // clickable javascript:/data: link, and never echo the raw URL.
          if (c.label) { const span = document.createElement('span'); span.textContent = c.label; item.appendChild(span); }
        } else {
          const a = document.createElement('a');
          a.href = safeUrl; a.target = '_blank'; a.rel = 'noopener noreferrer';
          a.textContent = c.label || safeUrl;
          this.appendNewTabWarning(a);
          a.style.cssText = 'color:var(--cw-primary-color,#006248);text-decoration:underline;';
          item.appendChild(a);
        }
        if (typeof c.snippet === 'string' && c.snippet.trim()) {
          const snip = document.createElement('span');
          snip.className = 'cw-citation-snippet';
          snip.setAttribute('dir', 'auto');
          snip.textContent = c.snippet.trim().slice(0, 160);
          snip.style.cssText = 'font-size:10.5px;color:#9CA3AF;overflow-wrap:anywhere;';
          item.appendChild(snip);
        }
        if (item.childNodes.length > 0) cite.appendChild(item);
      }
      msgEl.appendChild(cite);
    }
  }

  private renderMessageChips(msgEl: HTMLDivElement, chips: any[], options: string[]): void {
    // A config-poll re-render rebuilds the starter chips under the
    // welcome bubble; keep a keyboard visitor on the same chip.
    const focusedIdx = [...msgEl.querySelectorAll('.cw-message-chips .cw-chip')]
      .indexOf(document.activeElement as Element);
    msgEl.querySelectorAll('.cw-message-chips').forEach(el => el.remove());
    if (chips.length === 0 && options.length === 0) {
      this.refocusComposerIfLost(focusedIdx >= 0);
      return;
    }

    const container = document.createElement('div');
    container.className = 'cw-message-chips';
    // Chip flow follows the labels' own script: Arabic chips returned
    // for an Arabic question flowed LTR on an English-locale widget
    // (visual-0753), even attached to an English welcome row.
    const labelText = [
      ...chips.map((chip: any) => String(chip?.label ?? '')),
      ...options.map((opt) => String(opt ?? '')),
    ].join(' ');
    container.setAttribute('dir', dirForText(labelText) ?? dirForLocale(this.config.locale));
    const chipsLang = langForText(labelText);
    if (chipsLang) container.setAttribute('lang', chipsLang);
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', t('chat.suggested', this.config.locale));
    container.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;width:100%;justify-content:flex-start;';

    const uc = this.config.primaryColor || '#006248';

    const getChipStyle = (category: string, variant: string): string => {
      const base = 'border-radius:16px;padding:8px 14px;min-height:44px;font-size:12px;cursor:pointer;white-space:normal;text-align:start;max-width:100%;overflow-wrap:anywhere;line-height:1.35;transition:all .15s;font-weight:500;border:1px solid;display:inline-flex;align-items:center;gap:4px;';
      const catStyles: Record<string, string> = {
        demo: `background:${uc};color:#fff;border-color:${uc};`,
        pricing: 'background:#f0fdf4;color:#166534;border-color:#bbf7d0;',
        features: 'background:#f0f4ff;color:#374151;border-color:#d0d7e8;',
        escalation: 'background:#fef2f2;color:#991b1b;border-color:#fecaca;',
        qualification: 'background:#fffbeb;color:#92400e;border-color:#fde68a;',
        sales: `background:${uc};color:#fff;border-color:${uc};`,
        support: 'background:#f0f4ff;color:#374151;border-color:#d0d7e8;',
        competitor: 'background:#faf5ff;color:#6b21a8;border-color:#e9d5ff;',
        security: 'background:#f0fdf4;color:#166534;border-color:#bbf7d0;',
        followup: 'background:#f9fafb;color:#6b7280;border-color:#e5e7eb;',
      };
      const varStyles: Record<string, string> = {
        primary: `background:${uc};color:#fff;border-color:${uc};`,
        secondary: 'background:#f0f4ff;color:#374151;border-color:#d0d7e8;',
        outline: `background:transparent;color:${uc};border-color:${uc};`,
      };
      return base + (catStyles[category] || varStyles[variant] || varStyles.secondary);
    };

    const renderBtn = (label: string, fullLabel: string, category: string, variant: string, payload: string, action: string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cw-chip cw-chip-${category || 'default'}`;
      btn.setAttribute('dir', 'auto'); // mixed-script labels self-direct
      const chipLang = langForText(fullLabel);
      if (chipLang) btn.setAttribute('lang', chipLang);
      btn.textContent = label;
      // fe1653: a capped display must not be the accessible name —
      // AT read the cut text as the whole action while the chip
      // sends the full unseen label. Full label in aria + title.
      const truncated = label !== fullLabel;
      if (truncated) btn.title = fullLabel;
      // A navigate chip that really opens a new tab warns AT first;
      // same-origin and store-funnel-fallback chips stay in-tab/chat.
      const funnelOnStore = action === 'navigate' && this.isStoreWidget()
        && /sign ?up|trial|demo/i.test(`${fullLabel} ${payload}`);
      if (action === 'navigate' && !funnelOnStore && this.opensNewTab(payload)) {
        btn.setAttribute('aria-label', `${fullLabel}${this.newTabWarningText()}`);
      } else if (truncated) {
        btn.setAttribute('aria-label', fullLabel);
      }
      btn.style.cssText = getChipStyle(category, variant);
      btn.addEventListener('mouseenter', () => { btn.style.transform = 'translateY(-1px)'; btn.style.boxShadow = '0 2px 8px rgba(0,0,0,0.1)'; });
      btn.addEventListener('mouseleave', () => { btn.style.transform = ''; btn.style.boxShadow = ''; });
      btn.addEventListener('click', () => {
        // Store widgets never follow platform funnel navigation, even
        // from a stale backend chip: fall back to asking in chat.
        const funnelOnStore = action === 'navigate' && this.isStoreWidget()
          && /sign ?up|trial|demo/i.test(`${label} ${payload}`);
        if (!funnelOnStore && action === 'navigate' && payload && this.openSafeUrl(payload)) {
        } else {
          // fe1553: direct prompt send — no composer overwrite, no
          // silent return while a turn is streaming.
          this.sendPromptText(payload || label);
        }
      });
      container.appendChild(btn);
    };

    const seen = new Set<string>();
    // fe1953: the 64-char cap is display-only. Using the truncated
    // label as the send payload mutilated long options (chip sent a
    // question cut mid-sentence, unlike typed/pre-open full text),
    // and deduping on it collapsed distinct options sharing a
    // 64-char prefix. Payload + dedupe key use the full trimmed text.
    const full = (label: unknown): string => String(label ?? '').trim();
    // fe1653: the old bare slice(0, 64) had no ellipsis, so distinct
    // options sharing a 64-char prefix rendered as identical chips
    // sending different questions, and the cut split surrogate
    // pairs/grapheme clusters (emoji, Arabic combining marks).
    // Head…tail keeps the distinguishing qualifier (…Queensland? vs
    // …Tasmania?) inside the same cap, grapheme-safe.
    const display = (label: string): string => {
      const segmenter = (Intl as any).Segmenter
        ? new (Intl as any).Segmenter(undefined, { granularity: 'grapheme' })
        : null;
      const graphemes: string[] = segmenter
        ? [...segmenter.segment(label)].map((s: any) => s.segment)
        : Array.from(label);
      if (graphemes.length <= 64) return label;
      const head = graphemes.slice(0, 40).join('').trimEnd();
      const tail = graphemes.slice(-23).join('').trimStart();
      return `${head}…${tail}`;
    };
    chips.forEach((chip: any) => {
      const label = full(chip?.label);
      if (!label || seen.has(label.toLowerCase()) || seen.size >= 4) return;
      seen.add(label.toLowerCase());
      renderBtn(display(label), label, chip.category || '', chip.variant || 'secondary', chip.payload || label, chip.action || 'send_text');
    });
    if (seen.size === 0) {
      options.forEach((opt) => {
        const label = full(opt);
        if (!label || seen.has(label.toLowerCase()) || seen.size >= 4) return;
        seen.add(label.toLowerCase());
        renderBtn(display(label), label, 'followup', 'secondary', label, 'send_text');
      });
    }

    msgEl.appendChild(container);
    if (focusedIdx >= 0) {
      const btns = container.querySelectorAll('.cw-chip');
      const target = btns[Math.min(focusedIdx, btns.length - 1)] as HTMLElement | undefined;
      if (target) target.focus();
      else this.refocusComposerIfLost(true);
    }
  }

  private updateMessageContent(msg: ChatMessage): void {
    if (!this.messagesEl) return;
    const el = this.messagesEl.querySelector(`[data-message-id="${msg.id}"]`);
    if (!el) return;
    // Streaming reply starts empty (locale dir); flip the row once the
    // arriving text has a strong character (visual-0753 Arabic reply).
    const contentDir = dirForText(msg.content);
    if (contentDir) el.setAttribute('dir', contentDir);
    const contentEl = el.querySelector('.cw-message-content');
    const streamLang = langForText(msg.content);
    if (contentEl && streamLang) contentEl.setAttribute('lang', streamLang);
    if (contentEl) {
      if (msg.role === 'user') {
        contentEl.textContent = msg.content;
      } else {
        contentEl.innerHTML = this.renderMarkdown(msg.content);
      }
    }
    const cursor = el.querySelector('.cw-cursor');
    if (cursor && !msg.streaming) {
      cursor.remove();
    }
    // Persist the finished reply: addMessage saved the empty streaming
    // placeholder, and without this re-save history restored a blank
    // bubble for every assistant turn.
    if (!msg.streaming && msg.content.trim()) this.saveMessages();
    // A4: streaming mutated text inside an existing log node, which
    // aria-relevant="additions" does not announce — speak the final
    // text once via the announcer (no-op while still streaming, for
    // visitor/welcome messages, and on repeat updates).
    this.announceCompletedMessage(msg);
  }

  private scrollToBottom(force = false): void {
    if (!this.messagesEl) return;
    if (!force && !this.stickToBottom) return;
    this.stickToBottom = true;
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private renderUiState(): void {
    if (!this.actionPanel) return;
    // Same-index focus preservation as chips/pre-open: a stream
    // ui_state update rebuilds this panel under a tabbing visitor.
    // [tabindex="0"] included: the scrollable .cw-active-card region is
    // a tab stop too — counting only button/a dropped focus to <body>
    // when the panel rebuilt under a visitor sitting on the card.
    const panelFocusables = 'button,a[href],[tabindex="0"]';
    const panelFocusedIdx = [...this.actionPanel.querySelectorAll(panelFocusables)]
      .indexOf(document.activeElement as Element);
    const panelFocusInside = this.focusInside(this.actionPanel);

    const buttonGroup = [
      ...(this.config.suggestedActions || []),
      ...(this.uiState?.buttons || []),
      ...(this.uiState?.suggestedActions || []),
    ];
    const hasActiveCard = Boolean(this.uiState?.activeCard);
    const hasCta = Boolean(this.cta && typeof this.cta === 'object' && typeof (this.cta as Record<string, unknown>).label === 'string');
    const hasButtons = buttonGroup.length > 0;
    const hasSuggestedOptions = this.suggestedOptions.length > 0;

    if (!hasActiveCard && !hasCta) {
      this.actionPanel.style.display = 'none';
      this.actionPanel.innerHTML = '';
      this.refocusComposerIfLost(panelFocusInside);
      return;
    }

    this.actionPanel.innerHTML = '';
    this.actionPanel.style.display = 'flex';

    if (hasActiveCard) {
      const card = this.createActiveCard(this.uiState!.activeCard!);
      this.actionPanel.appendChild(card);
    }

    // Legacy grey chip buttons and suggested options are now disabled —
    // Smart Choices renders chips directly below assistant messages.

    if (hasCta) {
      const ctaButton = this.createCtaButton(this.cta as Record<string, unknown>);
      if (ctaButton) {
        this.actionPanel.appendChild(ctaButton);
      }
    }
    if (panelFocusedIdx >= 0) {
      const focusables = this.actionPanel.querySelectorAll(panelFocusables);
      const target = focusables[Math.min(panelFocusedIdx, focusables.length - 1)] as HTMLElement | undefined;
      if (target) target.focus();
      else this.refocusComposerIfLost(true);
    }
  }

  private renderInitialActions(underLatest = false): void {
    this.suggestionHistory = [];
    if (!this.messagesEl) return;
    this.messagesEl.querySelectorAll('.cw-starter-chips,.cw-welcome-cards,.cw-welcome-section,.cw-welcome-escape,.cw-welcome-icon').forEach((el) => el.remove());

    const starters = this.config.starterOptions?.length
      ? this.config.starterOptions
      : this.defaultStarterOptions();

    // Welcome bubble normally; latest assistant bubble when
    // re-offering chips on a restored conversation (Brain164).
    const assistantEls = this.messagesEl.querySelectorAll('.cw-message-assistant');
    const firstAssistantEl = (underLatest
      ? assistantEls[assistantEls.length - 1]
      : assistantEls[0]) as HTMLDivElement;
    if (!firstAssistantEl) return;

    // Build starter chips as SmartButtons. On the SaaS tenant the funnel
    // starters (Start Free / Watch Demo / Book a Demo) are actions, not
    // chat questions: they navigate to /signup, matching the server
    // quick replies. Pricing/features starters stay chat answers.
    // Store/other tenants never get funnel navigation.
    const starterButtons: SmartButton[] = starters.map((text, i) => {
      const category = this.config.suggestedActions?.[i]?.category || (i === 0 ? 'guidance' : i === 1 ? 'demo' : 'plans');
      const funnel = this.isSaasWidget() && !this.isStoreWidget()
        && /^\s*(start free|watch demo|book a demo|book demo|get started free)\s*$/i.test(text);
      return {
        id: `starter-${i}`,
        // GroupC jan2: config starters are English labels; display
        // localizes for ar/ur, payload below stays English routing.
        label: localizeStarterLabel(text, this.config.locale),
        action: funnel ? 'navigate' as const : 'send_text' as const,
        payload: funnel ? '/signup' : text,
        variant: i === 0 ? 'primary' as const : 'secondary' as const,
        category,
      };
    });

    // Render chips below the welcome bubble
    this.renderMessageChips(firstAssistantEl, starterButtons, []);
    this.scrollToBottom(true);
  }

  private getContextualButtons(buttonGroup: SmartButton[]): SmartButton[] {
    const usedLabels = new Set(this.suggestionHistory.map((action) => action.label.toLowerCase()));
    const filtered = buttonGroup.filter((button) => !usedLabels.has(button.label.toLowerCase()));
    const nextActions = filtered.slice(0, 6);
    this.suggestionHistory = [...this.suggestionHistory, ...nextActions];
    return nextActions;
  }

  private clearUiState(): void {
    this.uiState = null;
    this.cta = null;
    this.suggestedOptions = [];
    this.quickReplies = [];
    if (this.actionPanel) {
      const panelFocusLost = this.focusInside(this.actionPanel);
      this.actionPanel.style.display = 'none';
      this.actionPanel.innerHTML = '';
      this.refocusComposerIfLost(panelFocusLost);
    }
  }

  private createActiveCard(card: NonNullable<ConversationUIState['activeCard']>): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'cw-active-card';
    el.style.cssText = 'background:linear-gradient(135deg,#fff 0%,#f8fafc 100%);border:1px solid #E5E7EB;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px;box-shadow:0 16px 40px rgba(15, 23, 42, 0.08);max-height:280px;overflow-y:auto;';
    // Localized title — the raw server card.type ("lead_form" -> "Lead
    // Form") was shown in English to every locale. Unknown types get the
    // generic localized title, never the raw English identifier.
    const titleKeys: Record<string, string> = {
      pricing: 'card.active_pricing',
      demo_booking: 'card.active_demo_booking',
      lead_form: 'card.active_lead_form',
      code_snippet: 'card.active_code_snippet',
      trust_summary: 'card.active_trust_summary',
    };
    const cardTitle = t(titleKeys[card.type] || 'card.active_default', this.config.locale);
    // Scrollable (max-height + overflow-y) region: keyboard-focusable and
    // named, same rule as the messages log.
    el.setAttribute('tabindex', '0');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', cardTitle);

    const title = document.createElement('div');
    title.style.cssText = 'font-size:12.5px;font-weight:700;color:#111827;display:flex;justify-content:space-between;align-items:center;gap:8px;';
    const titleText = document.createElement('span');
    titleText.style.cssText = 'min-width:0;overflow-wrap:anywhere;';
    titleText.textContent = cardTitle;
    title.appendChild(titleText);
    const badge = document.createElement('span');
    badge.style.cssText = 'flex-shrink:0;';
    badge.textContent = t('welcome.recommended', this.config.locale);
    title.appendChild(badge);
    el.appendChild(title);

    const body = document.createElement('div');
    body.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    const data = card.data || {};
    const summary = document.createElement('div');
    summary.style.cssText = 'font-size:11.5px;color:#374151;line-height:1.5;';
    summary.textContent = this.getCardSummary(data);
    body.appendChild(summary);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';

    const cardActions = this.getCardActions(card.type, data);
    cardActions.forEach((button) => actions.appendChild(this.createActionButton(button)));
    body.appendChild(actions);
    el.appendChild(body);

    return el;
  }

  private createUnknownGuidanceCard(message: string): HTMLDivElement | null {
    const guide = buildUnknownResponseGuide(message, 0.3);
    if (!guide) return null;

    const el = document.createElement('div');
    el.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:12px;background:#FEF2F2;border:1px solid #FECACA;';

    const title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:700;color:#991B1B;';
    title.textContent = t('guidance.title', this.config.locale);
    el.appendChild(title);

    const body = document.createElement('div');
    body.style.cssText = 'font-size:12px;color:#7F1D1D;line-height:1.5;';
    body.textContent = guide;
    el.appendChild(body);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';
    const ctas: SmartButton[] = [
      { id: 'fallback-contact', label: t('cta.contact_sales', this.config.locale), action: 'send_text', payload: 'Connect me with sales', variant: 'primary' },
      { id: 'fallback-demo', label: t('cta.book_demo', this.config.locale), action: 'send_text', payload: 'I want to book a demo', variant: 'secondary' },
      { id: 'fallback-message', label: t('cta.leave_message', this.config.locale), action: 'send_text', payload: 'Leave a message', variant: 'secondary' },
    ];
    ctas.forEach((cta) => actions.appendChild(this.createActionButton(cta)));
    el.appendChild(actions);
    return el;
  }

  private getCardSummary(data: Record<string, unknown>): string {
    if (data.summary && typeof data.summary === 'string') return data.summary;
    if (data.title && typeof data.title === 'string') return data.title;
    if (data.description && typeof data.description === 'string') return data.description;
    if (data.name && typeof data.name === 'string') return data.name;
    return t('guidance.default_summary', this.config.locale);
  }

  private getCardActions(cardType: string, data: Record<string, unknown>): SmartButton[] {
    const base: SmartButton[] = [];
    if (cardType === 'pricing' || cardType === 'demo_booking') {
      base.push({ id: 'book-demo', label: t('cta.book_15min', this.config.locale), action: 'send_text', payload: 'I want to book a demo', variant: 'primary' });
      base.push({ id: 'compare-plans', label: t('cta.compare_plans', this.config.locale), action: 'send_text', payload: 'Compare plans and pricing', variant: 'secondary' });
    }
    if (cardType.includes('service') || cardType === 'trust_summary') {
      base.push({ id: 'talk-sales', label: t('cta.talk_to_sales', this.config.locale), action: 'send_text', payload: 'Connect me with sales', variant: 'secondary' });
    }
    if (base.length === 0) {
      base.push({ id: 'best-solution', label: t('cta.best_solution', this.config.locale), action: 'send_text', payload: 'Recommend the best fit for my needs', variant: 'secondary' });
    }
    return base;
  }

  private createActionButton(button: SmartButton): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cw-action-button';
    btn.textContent = button.label;
    btn.style.cssText = `padding:8px 12px;min-height:44px;max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:start;border-radius:999px;border:none;cursor:pointer;font-size:12.5px;transition:transform 0.15s ease, box-shadow 0.15s ease;${button.variant === 'primary' ? `background:${this.config.primaryColor || '#006248'};color:#fff;box-shadow:0 10px 20px rgba(0,98,72,0.16);` : 'background:#fff;color:#1F2937;border:1px solid #D1D5DB;'}`;
    if (button.category) {
      // Inline SVG, not category emoji: emoji font na ho to suggested
      // actions tofu box se shuru hotay thay (host-font class, 0832).
      btn.style.display = 'inline-flex';
      btn.style.alignItems = 'center';
      btn.style.gap = '6px';
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.cssText = 'display:inline-flex;flex-shrink:0;';
      icon.innerHTML = chromeIconSvg(button.category, 14);
      btn.textContent = '';
      btn.appendChild(icon);
      btn.appendChild(document.createTextNode(button.label));
    }
    // navigate/open_modal buttons that really open a new tab warn AT
    // first (aria-label also drops the decorative category emoji from
    // the accessible name); same-tab/store-fallback ones do not warn.
    const funnelOnStore = this.isStoreWidget()
      && /sign ?up|trial|demo/i.test(`${button.label} ${button.payload}`);
    if ((button.action === 'navigate' || button.action === 'open_modal')
      && !funnelOnStore && this.opensNewTab(String(button.payload || ''))) {
      btn.setAttribute('aria-label', `${button.label}${this.newTabWarningText()}`);
    }
    btn.addEventListener('mouseenter', () => {
      btn.style.transform = 'translateY(-1px)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.transform = 'translateY(0)';
    });
    btn.addEventListener('click', () => this.handleActionButton(button));
    return btn;
  }

  private handleActionButton(button: SmartButton): void {
    if (isHighIntentLeadMessage(button.label) || isHighIntentLeadMessage(button.payload)) {
      this.maybeShowHandoffForm({ explicit: true });
    }
    switch (button.action) {
      case 'send_text':
      case 'select_choice':
        if (button.payload) this.sendPromptText(String(button.payload));
        break;
      case 'navigate':
      case 'open_modal':
        if (this.isStoreWidget() && /sign ?up|trial|demo/i.test(`${button.label} ${button.payload}`)) {
          this.sendPromptText(button.label);
        } else {
          this.openSafeUrl(button.payload);
        }
        break;
      default:
        if (button.payload) this.sendPromptText(String(button.payload));
        break;
    }
  }

  private renderTypingIndicator(): void {
    if (!this.actionPanel) return;
    const panelFocusLost = this.focusInside(this.actionPanel);
    this.actionPanel.innerHTML = '';
    this.actionPanel.style.display = 'flex';
    const indicator = document.createElement('div');
    indicator.setAttribute('role', 'status');
    indicator.setAttribute('aria-label', t('typing.thinking', this.config.locale));
    this.messagesEl?.setAttribute('aria-busy', 'true');
    indicator.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:999px;background:#F3F4F6;color:#4B5563;font-size:13px;';
    indicator.innerHTML = `<span aria-hidden="true" style="display:inline-flex;gap:4px"><span style="width:6px;height:6px;border-radius:50%;background:#6B7280;animation: cw-pulse 1s ease-in-out infinite"></span><span style="width:6px;height:6px;border-radius:50%;background:#6B7280;animation: cw-pulse 1s ease-in-out infinite 0.15s"></span><span style="width:6px;height:6px;border-radius:50%;background:#6B7280;animation: cw-pulse 1s ease-in-out infinite 0.3s"></span></span> ${t('typing.thinking', this.config.locale)}`;
    this.actionPanel.appendChild(indicator);
    this.refocusComposerIfLost(panelFocusLost);
  }

  private hideTypingIndicator(): void {
    this.messagesEl?.setAttribute('aria-busy', 'false');
    // Unconditional: onComplete/onError call this BEFORE clearing
    // isStreaming, so gating on !isStreaming left "Thinking…" on screen
    // forever next to the finished/fallback answer.
    this.renderUiState();
  }

  private createCtaButton(cta: Record<string, unknown>): HTMLDivElement | null {
    const label = typeof cta.label === 'string' ? cta.label : undefined;
    const link = typeof cta.link === 'string' ? cta.link : undefined;
    if (!label || !link) return null;
    const safe = sanitizeWidgetUrl(link);
    if (!safe) return null;
    // Store widgets never render platform funnel CTAs, even if a stale
    // backend response sends one.
    if (this.isStoreWidget()
      && /trial|demo|pricing plan|sign ?up/i.test(`${label} ${link}`)) return null;

    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'display:flex;justify-content:center;';

    // A real anchor, not a button + window.open: same-origin funnel
    // links (Start Free -> /signup) navigate the same tab and cannot be
    // eaten by popup blockers; cross-origin links open a new tab.
    const btn = document.createElement('a');
    btn.className = 'cw-cta';
    btn.href = safe;
    btn.textContent = label;
    try {
      const parsed = new URL(safe);
      if (/^https?:$/.test(parsed.protocol)
        && typeof window !== 'undefined' && parsed.origin !== window.location.origin) {
        btn.target = '_blank';
        btn.rel = 'noopener noreferrer';
        this.appendNewTabWarning(btn);
      }
    } catch { /* sanitized href stays same-tab */ }
    btn.style.cssText = `display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:100%;max-width:100%;overflow-wrap:anywhere;padding:10px 14px;min-height:44px;border:none;border-radius:10px;background:${this.config.primaryColor || '#006248'};color:#fff;font-weight:700;cursor:pointer;font-size:13px;text-decoration:none;text-align:center;`;
    btn.addEventListener('click', () => { if (isHighIntentLeadMessage(label)) this.maybeShowHandoffForm({ explicit: true }); });
    wrapper.appendChild(btn);
    return wrapper;
  }

  private updateSendButton(): void {
    if (!this.sendBtnEl) return;
    if (this.isStreaming) {
      this.sendBtnEl.innerHTML = `<span style="font-size:14px;line-height:1;">&#9632;</span>`;
      this.sendBtnEl.setAttribute('aria-label', t('input.stop', this.config.locale));
      this.sendBtnEl.disabled = false;
      this.sendBtnEl.style.opacity = '1';
      this.sendBtnEl.style.cursor = 'pointer';
      // No onclick here — see the single-handler note at creation.
    } else {
      this.sendBtnEl.innerHTML = this.getSendIconSvg();
      this.sendBtnEl.setAttribute('aria-label', t('input.send', this.config.locale));
      // Trimmed, like send(): trailing spaces must not disable a
      // message Enter would happily send.
      const textLen = (this.inputEl?.value || '').trim().length;
      this.sendBtnEl.disabled = textLen > 2000;
      this.sendBtnEl.style.opacity = textLen > 2000 ? '0.5' : '1';
      this.sendBtnEl.style.cursor = textLen > 2000 ? 'not-allowed' : 'pointer';
      // No onclick here — see the single-handler note at creation.
    }
  }

  private updateCharCounter(): void {
    if (!this.charCounterEl || !this.inputEl) return;
    // Measure the trimmed text send() will actually send, not the raw
    // value: 1999 chars + trailing spaces previously showed red
    // "2005/2000", aria-invalid and a disabled send button while Enter
    // sent fine — contradictory feedback, worst via screen reader.
    const len = this.inputEl.value.trim().length;
    if (len > 1500) {
      this.charCounterEl.style.display = 'block';
      this.charCounterEl.textContent = `${len}/2000`;
      this.charCounterEl.style.color = len > 2000 ? '#DC2626' : '#6B7280';
    } else {
      this.charCounterEl.style.display = 'none';
    }
    // Threshold announcements (once per rising band, never per
    // keystroke) + aria-invalid so the disabled send button past
    // 2000 has a stated, localized reason, not colour alone.
    const band = len > 2000 ? 3 : len > 1900 ? 2 : len > 1500 ? 1 : 0;
    if (band > this.charLimitBand) {
      if (band === 3) {
        this.announceStatus(t('input.too_long', this.config.locale));
      } else {
        this.announceStatus(
          t('input.limit_warning', this.config.locale).replace('{remaining}', String(2000 - len)),
        );
      }
    }
    this.charLimitBand = band;
    if (len > 2000) {
      this.inputEl.setAttribute('aria-invalid', 'true');
      if (this.inputLimitErrorEl) {
        this.inputLimitErrorEl.textContent = t('input.too_long', this.config.locale);
        this.inputEl.setAttribute('aria-describedby', this.inputLimitErrorEl.id);
      }
    } else {
      this.inputEl.removeAttribute('aria-invalid');
      this.inputEl.removeAttribute('aria-describedby');
      if (this.inputLimitErrorEl) this.inputLimitErrorEl.textContent = '';
    }
    // Also update send button state
    if (this.sendBtnEl && !this.isStreaming) {
      this.sendBtnEl.disabled = len > 2000;
      this.sendBtnEl.style.opacity = len > 2000 ? '0.5' : '1';
      this.sendBtnEl.style.cursor = len > 2000 ? 'not-allowed' : 'pointer';
    }
  }

  private updateBadge(): void {
    if (!this.unreadBadge) return;
    if (this.unreadCount > 0) {
      this.unreadBadge.textContent = this.unreadCount > 9 ? '9+' : String(this.unreadCount);
      this.unreadBadge.style.display = 'flex';
      const unreadKey = this.unreadCount === 1 ? 'bubble.unread_one' : 'bubble.unread_many';
      const unreadText = t(unreadKey, this.config.locale).replace('{count}', String(this.unreadCount));
      this.bubbleEl?.setAttribute('aria-label', `${this.launcherLabelText()}, ${unreadText}`);
    } else {
      this.unreadBadge.style.display = 'none';
      this.bubbleEl?.setAttribute('aria-label', this.launcherLabelText());
    }
  }

  private renderMarkdown(text: string): string {
    // Escape quotes as well as angle brackets: link URLs are interpolated
    // into an href="..." attribute below, so an unescaped quote in message
    // text could break out of the attribute and inject event handlers.
    let html = text
      .replace(/\r\n?/g, '\n')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      // fe0453: placeholder sentinels for inline-code spans below must
      // never collide with message text. fe0653: same for the fenced
      // code-block placeholders. fe1153: and the thematic-break ones.
      // fe1253: and the task-list ones. fe1453: and the autolink ones.
      .replace(/[\uE000-\uE009]/g, '');

    // fe0653: fenced code blocks (``` / ~~~) rendered with literal
    // fences, and the snippet's own lines were markdown-processed
    // (a "- " line became a bullet, ** became bold, a bare URL
    // linkified) — LLM-first answers hand visitors copy-paste
    // snippets (embed tag, coupon block, API example), so the
    // visitor saw neither a code block nor the literal snippet.
    // Extract whole blocks to placeholders before any inline
    // processing; contents are already HTML-escaped above and stay
    // literal. An unterminated fence (streaming partial) runs to
    // end of message, matching how the partial answer is shown.
    const fenceBlocks: string[] = [];
    {
      const srcLines = html.split('\n');
      const kept: string[] = [];
      for (let i = 0; i < srcLines.length; i++) {
        const open = srcLines[i].match(/^[ \t]{0,3}(`{3,}|~{3,})[^`~\n]*$/);
        if (!open) { kept.push(srcLines[i]); continue; }
        const fence = open[1];
        const body: string[] = [];
        i++;
        while (i < srcLines.length) {
          const close = srcLines[i].match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
          if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
          body.push(srcLines[i]);
          i++;
        }
        fenceBlocks.push(body.join('\n'));
        kept.push(`\uE002${fenceBlocks.length - 1}\uE003`);
      }
      html = kept.join('\n');
    }

    // fe0453: inline code (`SAVE10`, plan names) rendered with literal
    // backticks, and its contents were bold/link processed. Extract
    // spans to placeholders first so contents stay literal, restore
    // after linkification.
    const codeSpans: string[] = [];
    html = html.replace(/`([^`\n]+)`/g, (_m, code: string) => {
      codeSpans.push(code);
      return `\uE000${codeSpans.length - 1}\uE001`;
    });

    // fe1453: CommonMark angle-bracket autolinks
    // (<https://example.com/book>, <support@example.com> — the forms
    // LLM-first answers use for booking/contact links) rendered with
    // literal angle brackets, the announcer read the brackets aloud,
    // and the email form was not a link at all. The brackets arrive
    // escaped as &lt;/&gt; (message text typed as "&lt;" escapes to
    // &amp;lt; and cannot false-match). Extract to placeholders
    // before emphasis/link processing so underscores/pipes in the
    // address can never be mangled or split a table cell, and so an
    // autolink the sanitizer rejects (credential-bearing URL,
    // security129) stays inert instead of being linkified by the
    // bare-URL pass below. Fenced/inline code was already extracted
    // above, so autolink syntax inside code stays literal. Only
    // http(s)/mailto/tel schemes and dotted-domain emails match —
    // any other angle text (<small>, <javascript:…>) is prose.
    // Anchors are built at restore time (end of this method), where
    // the shared sanitizer + new-tab warning apply exactly as for
    // markdown/bare links.
    const autolinks: string[] = [];
    html = html.replace(
      /&lt;((?:https?:\/\/|mailto:|tel:)(?:[^\s<>&]|&amp;)+)&gt;/gi,
      (_m, inner: string) => {
        autolinks.push(inner);
        return `\uE008${autolinks.length - 1}\uE009`;
      });
    html = html.replace(
      /&lt;([A-Za-z0-9.!#$%*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)&gt;/g,
      (_m, inner: string) => {
        autolinks.push(inner);
        return `\uE008${autolinks.length - 1}\uE009`;
      });

    // fe1153: a thematic break ("---" between plan/policy sections,
    // the separator LLM answers use constantly) rendered as literal
    // marker prose, and the spaced forms ("- - -", "* * *") became a
    // one-item bullet holding "* *". Extract whole rule lines to
    // placeholders before emphasis processing — "* * *" would
    // otherwise be mangled by the italic pass into "<em> </em> *"
    // before the line loop ever sees it. Fenced/inline code was
    // already extracted above, so a rule inside code stays literal;
    // a table separator row carries pipes and never matches. The
    // original line is kept so an indented rule under an open list
    // item can stay that item's continuation (fe0853), marker and
    // all, exactly like an indented quote line (fe0953).
    const ruleLines: string[] = [];
    html = html.split('\n').map((l) => {
      if (!/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(l)) return l;
      ruleLines.push(l);
      return `\uE004${ruleLines.length - 1}\uE005`;
    }).join('\n');

    // fe1253: a GFM task-list marker ("- [x] Create your account" /
    // "- [ ] Add your products", the checklist shape LLM answers use
    // for onboarding steps and booking prep) rendered as literal
    // bracket prose inside the bullet, with no checked state. Extract
    // the marker to a placeholder before emphasis/link processing —
    // "[ ] (Optional) ..." would otherwise be eaten by the link pass
    // as a label-only pseudo-link and lose both marker and text.
    // Fenced/inline code was already extracted above, so a marker
    // inside code stays literal; an invalid marker ("[y]", "[]",
    // "[ ]No-space") and brackets in prose never match. The line
    // loop below renders the placeholder as a disabled checkbox
    // (the state is the agent's report, not a visitor control).
    const taskMarks: boolean[] = [];
    html = html.split('\n').map((l) =>
      l.replace(/^([ \t]*(?:[-*]|\d{1,3}[.)])[ \t]+)\[([ xX])\](?=[ \t]|$)/,
        (_m, prefix: string, mark: string) => {
          taskMarks.push(mark !== ' ');
          return `${prefix}\uE006${taskMarks.length - 1}\uE007`;
        })).join('\n');

    // Bidi isolate for prices inside RTL text: "$49/month" embedded in
    // an Arabic sentence rendered reversed (".month/49$") in the
    // 2026-12-24 visual retest. <bdi> keeps the amount LTR as one unit.
    if (/[\u0590-\u08FF]/.test(html)) {
      html = html.replace(/(?:A\$|US\$|\$|€|£)\d[\d,.]*(?:\/(?:month|mo|year|yr))?/g, '<bdi>$&</bdi>');
    }

    // fe1053: GFM strikethrough (~~A$79.95~~, the replaced-price /
    // superseded-term shape LLM answers use) rendered with literal
    // tildes and no <del> semantics. Runs before bold/links so
    // nesting works both ways (~~**old**~~, **~~old~~**,
    // ~~[old terms](url)~~); fenced/inline code was already
    // extracted above, so ~~ inside code stays literal, and the
    // price <bdi> inserted above rides inside the <del>. Markers
    // hugging whitespace ("a ~~ b ~~ c") and unmatched markers
    // stay literal prose. Inline line-through because the bubble
    // sits in a host page whose reset may strip <del> styling;
    // no muted colour — struck text must stay readable.
    html = html.replace(/~~(?=\S)(.+?)(?<=\S)~~/g,
      '<del style="text-decoration:line-through;">$1</del>');
    // Bold: **text**
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    // fe1353: the other CommonMark emphasis spelling — __bold__ /
    // _italic_, which LLM-first answers use interchangeably with the
    // asterisk forms — rendered with literal underscores, and the
    // announcer read them aloud. Underscore emphasis must NOT fire
    // intraword (that is the CommonMark rule, and why snake_case
    // tenant slugs, field names and file names survive): the opening
    // marker may not follow a letter/digit/underscore and the closing
    // marker may not precede one, in any script (\p{L}/\p{N} cover
    // Arabic/Urdu words too). A marker hugging whitespace or another
    // underscore stays literal, so "a _ b _ c" and "___x___" are
    // prose, not emphasis. "/" is excluded before an opener so an
    // underscore path segment in a bare/markdown URL
    // (example.com/_private/page, example.com/_a_/b_c) can never
    // italicize inside the href the link passes below build; "="
    // likewise for a query value. Fenced/inline code was already
    // extracted above, so underscores inside code stay literal.
    // Runs between the asterisk passes so nesting works both ways
    // (**_both_**, _**both**_, __*mixed*__, *__mixed__*).
    html = html.replace(/(?<![\p{L}\p{N}_\/=])__(?![\s_])(.+?)(?<![\s_])__(?![\p{L}\p{N}_])/gu,
      '<strong>$1</strong>');
    // Italic: *text*
    html = html.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
    // fe1353: _italic_ (see __bold__ above).
    html = html.replace(/(?<![\p{L}\p{N}_\/=])_(?![\s_])(.+?)(?<![\s_])_(?![\p{L}\p{N}_])/gu,
      '<em>$1</em>');
    // Links: [text](url) — only http/https/mailto URLs become anchors.
    // Anything else (javascript:, data:, protocol-relative, relative, or a
    // URL containing whitespace/quotes) renders as plain label text.
    // Visually-hidden new-tab warning inside every target="_blank"
    // anchor; mailto:/tel: hand off to the mail/phone app in-tab, so
    // they get neither target="_blank" nor the warning.
    const srWarning = `<span class="cw-sr-only" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;">${this.newTabWarningText().replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>`;
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, rawUrl: string) => {
      const url = rawUrl.trim();
      if (!/^(?:https?:\/\/|mailto:|tel:)[^\s"'<>]+$/i.test(url)) return label;
      if (/^(?:mailto:|tel:)/i.test(url)) {
        // security127: never interpolate the raw mailto:/tel: — the
        // shared sanitizer strips mail headers / dial parameters
        // (message text is LLM-over-scraped-knowledge, so the href
        // is attacker-influencable). Unsafe renders as plain label.
        const safe = sanitizeWidgetUrl(url);
        if (!safe) return label;
        return `<a href="${safe}" style="color:#1d4ed8;text-decoration:underline;">${label}</a>`;
      }
      // security129: http(s) markdown links go through the shared
      // sanitizer too (only mailto:/tel: did) — a credential-bearing
      // https://trusted@evil.example/ href must not render live.
      // fe0253: the URL arrives HTML-escaped ('&' as '&amp;'); decode
      // before sanitizing so the parser sees the real query, then
      // re-escape '&' for the attribute.
      const safe = sanitizeWidgetUrl(url.replace(/&amp;/g, '&'));
      if (!safe) return label;
      const href = safe.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      return `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">${label}${srWarning}</a>`;
    });
    // Bare URLs — only match http(s) URLs already present after HTML
    // escaping. fe0253: '&' reaches here as '&amp;', so the match
    // accepts that entity as a unit — excluding '&' truncated every
    // multi-parameter link at its first '&' and left the remaining
    // '&param=value' as plain text beside a wrong href. Trailing
    // sentence punctuation and an unbalanced closing bracket belong
    // to the sentence, not the URL ('.../vest.' / '(.../vest)').
    html = html.replace(/(?<!["'=])(https?:\/\/(?:[^\s<>&"']|&amp;)+)/g, (match) => {
      let urlText = match;
      let trailing = '';
      for (;;) {
        const punct = urlText.match(/[.,;:!?]+$/);
        if (punct) {
          trailing = punct[0] + trailing;
          urlText = urlText.slice(0, -punct[0].length);
          continue;
        }
        const closer = urlText.slice(-1);
        const opener = closer === ')' ? '(' : closer === ']' ? '[' : closer === '}' ? '{' : '';
        if (opener && urlText.split(closer).length > urlText.split(opener).length) {
          trailing = closer + trailing;
          urlText = urlText.slice(0, -1);
          continue;
        }
        break;
      }
      // security129: same guard for bare URLs — credential-bearing
      // ones stay inert text instead of linkifying to the real host.
      const safe = sanitizeWidgetUrl(urlText.replace(/&amp;/g, '&'));
      if (!safe) return match;
      const href = safe.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      return `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">${urlText}${srWarning}</a>${trailing}`;
    });

    // fe0453: restore inline-code spans now that bold/italic/link
    // processing is done, so their contents stay literal.
    if (codeSpans.length > 0) {
      html = html.replace(/\uE000(\d+)\uE001/g, (_m, i: string) =>
        `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:0.92em;background:rgba(0,0,0,0.06);padding:1px 4px;border-radius:4px;overflow-wrap:anywhere;">${codeSpans[Number(i)] ?? ''}</code>`);
    }

    // Convert lines starting with - or * to bullet items, "1." / "1)"
    // lines to ordered items (fe0453: numbered steps rendered as
    // literal text with no list semantics), and markdown heading
    // lines to a styled block instead of literal "##" markers. The
    // heading is a div, not an hN: the bubble sits inside a host
    // page whose heading outline it must not pollute.
    const lines = html.split('\n');
    // fe0753: a stack of open lists, one entry per nesting level,
    // each with the indent its items sit at. Every level has an
    // open <li> (a nested list lives inside its parent item), so
    // closing a level is </li> then the list tag.
    const listStack: { kind: 'ul' | 'ol'; indent: number }[] = [];
    const processed: string[] = [];
    const closeList = () => {
      while (listStack.length > 0) {
        processed.push('</li>', `</${listStack.pop()!.kind}>`);
      }
    };
    // Indent width of a leading-whitespace run, tabs to the next
    // multiple of 4 (fe0753 item nesting, fe0853 continuation).
    const indentWidth = (ws: string): number => {
      let width = 0;
      for (const ch of ws) width = ch === '\t' ? width + (4 - (width % 4)) : width + 1;
      return width;
    };
    const openList = (kind: 'ul' | 'ol', indent: number, start?: string) => {
      listStack.push({ kind, indent });
      processed.push(kind === 'ul'
        ? '<ul style="margin:4px 0;padding-inline-start:18px;list-style:disc;">'
        : `<ol${start && start !== '1' ? ` start="${start}"` : ''} style="margin:4px 0;padding-inline-start:20px;list-style:decimal;">`);
    };
    // fe0553: GFM table rows. Split on unescaped pipes that sit
    // outside generated tags and inline-code contents (a pipe inside
    // `A|B` is cell text, not a delimiter); \| is a literal pipe.
    const splitTableRow = (row: string): string[] => {
      const cells: string[] = [];
      let cell = '';
      let inTag = false;
      let inCode = false;
      for (let i = 0; i < row.length; i++) {
        if (row.startsWith('<code', i)) inCode = true;
        else if (row.startsWith('</code>', i)) inCode = false;
        const ch = row[i];
        if (ch === '<') inTag = true;
        else if (ch === '>') inTag = false;
        if (ch === '|' && !inTag && !inCode) {
          if (cell.endsWith('\\')) { cell = `${cell.slice(0, -1)}|`; continue; }
          cells.push(cell); cell = ''; continue;
        }
        cell += ch;
      }
      cells.push(cell);
      // Outer pipes produce empty edge cells; drop only those.
      if (cells.length > 1 && cells[0].trim() === '') cells.shift();
      if (cells.length > 1 && cells[cells.length - 1].trim() === '') cells.pop();
      return cells.map((c) => c.trim());
    };
    // A table is a pipe header line whose NEXT line is a separator
    // row of the same width (|:--|:-:|--:|); anything else with
    // pipes is prose and stays plain. Alignment maps to logical
    // start/end so an RTL bubble mirrors instead of pinning left.
    const tableAt = (i: number): { html: string; next: number } | null => {
      if (!lines[i].includes('|') || i + 1 >= lines.length) return null;
      const header = splitTableRow(lines[i]);
      const separator = splitTableRow(lines[i + 1]);
      if (header.length < 2 || separator.length !== header.length) return null;
      if (!separator.every((c) => /^:?-{1,}:?$/.test(c))) return null;
      const aligns = separator.map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'end' : 'start');
      const cellStyle = (a: string) =>
        `padding:4px 8px;border:1px solid rgba(0,0,0,0.15);text-align:${a};vertical-align:top;overflow-wrap:anywhere;`;
      let out = '<div style="overflow-x:auto;max-width:100%;margin:6px 0;">'
        + '<table style="border-collapse:collapse;width:100%;font-size:0.95em;"><thead><tr>'
        + header.map((h, c) => `<th scope="col" style="${cellStyle(aligns[c])}font-weight:700;">${h}</th>`).join('')
        + '</tr></thead><tbody>';
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') {
        const row = splitTableRow(lines[j]);
        out += '<tr>' + header.map((_h, c) =>
          `<td style="${cellStyle(aligns[c])}">${row[c] ?? ''}</td>`).join('') + '</tr>';
        j++;
      }
      return { html: `${out}</tbody></table></div>`, next: j };
    };
    for (let li = 0; li < lines.length; li++) {
      let line = lines[li];
      const table = tableAt(li);
      if (table) {
        closeList();
        processed.push(table.html);
        li = table.next - 1;
        continue;
      }
      // fe1153: thematic-break placeholder (extracted above). An
      // indented rule under an open list item stays that item's
      // continuation, so restore its original line and let the
      // normal branches below handle it.
      const ruleMatch = line.match(/^\uE004(\d+)\uE005$/);
      const ruleOriginal = ruleMatch ? ruleLines[Number(ruleMatch[1])] ?? '' : '';
      const isRule = ruleMatch !== null
        && !(listStack.length > 0
          && indentWidth(ruleOriginal.match(/^[ \t]*/)![0]) >= 2);
      if (ruleMatch && !isRule) line = ruleOriginal;
      // fe0753: indented sub-items ("  - price" under "- Starter",
      // "  1. step" under a bullet) rendered as literal-marker
      // prose / a stray top-level list — LLM answers nest plan
      // details and steps constantly, so the hierarchy was lost.
      const bulletMatch = line.match(/^([ \t]*)[\-\*]\s+(.*)/);
      // 1-3 digits + delimiter + space: decimals ("59.95") and years
      // ("2026. We launched") at line start stay plain text.
      const orderedMatch = bulletMatch ? null : line.match(/^([ \t]*)(\d{1,3})[.)]\s+(.*)/);
      const headingMatch = bulletMatch || orderedMatch
        ? null
        : line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
      // fe0953: a blockquote line ("> **Note:** ...", quoted policy
      // or testimonial) rendered with the literal ">" marker as
      // prose. The ">" arrives escaped as &gt; — message text typed
      // as "&gt;" escapes to &amp;gt; and cannot false-match, and
      // fenced/inline code was already extracted above, so a ">"
      // inside code never reaches here. An indented quote line
      // under an open list item stays that item's continuation
      // (fe0853), marker and all.
      const quoteMatch = bulletMatch || orderedMatch || headingMatch
        ? null
        : line.match(/^([ \t]{0,3})&gt;[ \t]?(.*)$/);
      const isQuote = quoteMatch !== null
        && !(listStack.length > 0 && indentWidth(quoteMatch[1]) >= 2);
      if (isRule) {
        // fe1153: a real <hr> separator — grey border reads on
        // light and dark themes, explicit border-top survives a
        // host-page reset, and a screen reader gets separator
        // semantics instead of literal dashes.
        closeList();
        processed.push('<hr style="border:none;border-top:1px solid rgba(127,127,127,0.45);margin:8px 0;">');
      } else if (bulletMatch || orderedMatch) {
        const kind = bulletMatch ? 'ul' : 'ol';
        const indent = indentWidth(bulletMatch ? bulletMatch[1] : orderedMatch![1]);
        if (listStack.length === 0) {
          // A wholesale-indented first list is still top-level.
          openList(kind, indent, orderedMatch?.[2]);
        } else {
          // Dedent past any level this item sits shallower than,
          // then nest one level if it sits 2+ deeper than the
          // level that remains (a 1-space wobble stays a sibling).
          while (listStack.length > 1
            && indent < listStack[listStack.length - 1].indent) {
            processed.push('</li>', `</${listStack.pop()!.kind}>`);
          }
          const top = listStack[listStack.length - 1];
          if (indent >= top.indent + 2 && listStack.length < 4) {
            openList(kind, indent, orderedMatch?.[2]);
          } else if (top.kind !== kind) {
            // Kind change at this level: close it and reopen —
            // a nested parent <li> underneath stays open, so the
            // new list still lives inside the parent item.
            processed.push('</li>', `</${listStack.pop()!.kind}>`);
            openList(kind, indent, orderedMatch?.[2]);
          } else {
            processed.push('</li>');
          }
        }
        // fe1253: a task item's placeholder (extracted above) becomes
        // a disabled checkbox carrying the checked state natively, so
        // a screen reader browsing the bubble hears it in its own
        // language and the announcer no longer reads "[ ]" aloud. An
        // unordered task item drops its bullet and hangs the checkbox
        // where the bullet sat (logical margin, so RTL mirrors); an
        // ordered one keeps its number ahead of the checkbox.
        const itemText = bulletMatch ? bulletMatch[2] : orderedMatch![3];
        const taskMatch = itemText.match(/^\uE006(\d+)\uE007[ \t]?(.*)$/);
        if (taskMatch) {
          const checked = taskMarks[Number(taskMatch[1])] ? ' checked' : '';
          const box = `<input type="checkbox" disabled${checked} style="margin:0;margin-inline-end:6px;vertical-align:-1px;cursor:default;">`;
          processed.push(bulletMatch
            ? `<li style="margin:2px 0;list-style:none;margin-inline-start:-18px;">${box}${taskMatch[2]}`
            : `<li style="margin:2px 0;">${box}${taskMatch[2]}`);
        } else {
          processed.push(`<li style="margin:2px 0;">${itemText}`);
        }
      } else if (headingMatch) {
        closeList();
        processed.push(`<div style="font-weight:700;margin:6px 0 2px;">${headingMatch[1]}</div>`);
      } else if (isQuote) {
        // fe0953: consecutive quote lines are ONE blockquote (an
        // empty ">" line is a paragraph break inside it, not the
        // end). Logical border/padding so an RTL bubble mirrors;
        // the grey border/background read on light and dark themes
        // alike, and the text inherits the bubble colour.
        closeList();
        const parts = [quoteMatch![2]];
        while (li + 1 < lines.length) {
          const next = lines[li + 1].match(/^[ \t]{0,3}&gt;[ \t]?(.*)$/);
          if (!next) break;
          parts.push(next[1]);
          li++;
        }
        while (parts.length > 0 && parts[0].trim() === '') parts.shift();
        while (parts.length > 0 && parts[parts.length - 1].trim() === '') parts.pop();
        const body = parts
          .filter((p, i) => p.trim() !== '' || (i > 0 && parts[i - 1].trim() !== ''))
          .join('<br>');
        processed.push(`<blockquote style="margin:6px 0;padding-block:6px;padding-inline:10px;border-inline-start:3px solid rgba(127,127,127,0.55);background:rgba(127,127,127,0.08);border-radius:4px;">${body}</blockquote>`);
      } else if (line.trim() === '' && listStack.length > 0 && (() => {
        // fe0853: a blank line inside a list (loose list — detail
        // paragraph under an item, or items spaced apart) closed
        // the list and the next item restarted as a new one. Keep
        // the list open across the blank only when what follows is
        // another item or an indented continuation; a blank before
        // closing prose still ends the list as before.
        let j = li + 1;
        while (j < lines.length && lines[j].trim() === '') j++;
        if (j >= lines.length) return false;
        const next = lines[j];
        if (/^[ \t]*[\-\*]\s+/.test(next) || /^[ \t]*\d{1,3}[.)]\s+/.test(next)) return true;
        return indentWidth(next.match(/^[ \t]*/)![0]) >= 2
          && !/^\s{0,3}#{1,6}\s+/.test(next) && tableAt(j) === null;
      })()) {
        // Swallow the blank; the item/continuation that follows
        // renders inside the still-open list.
        continue;
      } else if (listStack.length > 0
        && indentWidth(line.match(/^[ \t]*/)![0]) >= 2) {
        // fe0853: an indented continuation line under an item
        // ("- Starter" / "  Best for small shops.") closed the
        // whole list, rendered as detached margin prose, and the
        // next item restarted as a brand-new list. It belongs to
        // the item at its indent level: dedent past any deeper
        // level first (a 2-space detail after a sub-list is the
        // parent item's, a 4-space one the sub-item's), then put
        // it on its own line inside that item. Unindented prose
        // still closes the list — closing lines stay outside.
        const contIndent = indentWidth(line.match(/^[ \t]*/)![0]);
        while (listStack.length > 1
          && contIndent <= listStack[listStack.length - 1].indent) {
          processed.push('</li>', `</${listStack.pop()!.kind}>`);
        }
        const last = processed[processed.length - 1] ?? '';
        // After a closed sub-list the detail already starts a new
        // line inside the parent item; otherwise break explicitly
        // so it does not glue onto the item text.
        processed.push(last === '</ul>' || last === '</ol>'
          ? line.trim()
          : `<br>${line.trim()}`);
      } else {
        closeList();
        processed.push(line);
      }
    }
    closeList();

    // fe0353: preserve the answer's line structure. Joining with '\n'
    // rendered as one run-on block — the bubble has no
    // white-space:pre-wrap, so the browser collapsed every newline
    // (paragraphs, opening-hours lines, numbered steps) to a space.
    // Lines now join with <br> (blank line = paragraph break);
    // excess blank lines collapse to one, leading/trailing blanks
    // drop, and no <br> sits next to list structure (the <ul> margin
    // already separates it, and a stray break would add a blank line
    // inside/around the list).
    const isListPart = (s: string) => s.startsWith('<ul') || s.startsWith('<ol')
      || s.startsWith('<li') || s === '</li>' || s === '</ul>' || s === '</ol>'
      || s.startsWith('<div style="font-weight:700')
      || s.startsWith('<div style="overflow-x:auto')
      // fe0953: a blockquote is a block too — its margin separates
      // it, no join <br> beside it.
      || s.startsWith('<blockquote')
      // fe1153: same for a thematic break's <hr>.
      || s.startsWith('<hr')
      // fe0653: a fenced-block placeholder is a block too — no <br>
      // beside the <pre> it becomes below.
      || s.startsWith('\uE002')
      // fe0853: a continuation entry carries its own leading <br>;
      // a join break beside it would double the line gap.
      || s.startsWith('<br>');
    const compact: string[] = [];
    for (const entry of processed) {
      const blank = entry.trim() === '';
      if (blank && (compact.length === 0 || compact[compact.length - 1] === '')) continue;
      compact.push(blank ? '' : entry);
    }
    while (compact.length > 0 && compact[compact.length - 1] === '') compact.pop();
    let out = '';
    compact.forEach((entry, i) => {
      if (i > 0 && !isListPart(entry) && !isListPart(compact[i - 1])) out += '<br>';
      out += entry;
    });
    // fe0653: restore fenced blocks as real <pre><code>. Code is
    // LTR even in an Arabic/Urdu RTL bubble, and the block scrolls
    // inside the bubble instead of overflowing it on mobile.
    if (fenceBlocks.length > 0) {
      out = out.replace(/\uE002(\d+)\uE003/g, (_m, i: string) =>
        `<pre dir="ltr" style="margin:6px 0;padding:8px 10px;background:rgba(0,0,0,0.06);border-radius:6px;overflow-x:auto;max-width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:0.9em;white-space:pre;text-align:left;"><code>${fenceBlocks[Number(i)] ?? ''}</code></pre>`);
    }
    // fe1453: restore autolinks as real anchors. Same guards as the
    // markdown/bare link passes: the shared sanitizer decides
    // (credential-bearing http(s), mail-header/dial-parameter
    // injection), '&' arrives as '&amp;' and is decoded before
    // sanitizing then re-escaped for the attribute, http(s) opens a
    // new tab with the sr-only warning, mailto/tel hand off in-tab.
    // A rejected autolink restores as its literal bracketed text.
    // The label is the address as written (mailto:/tel: prefix
    // dropped — the visitor reads the address, not the scheme).
    if (autolinks.length > 0) {
      out = out.replace(/\uE008(\d+)\uE009/g, (_m, i: string) => {
        const inner = autolinks[Number(i)] ?? '';
        const isEmail = !/^(?:https?:\/\/|mailto:|tel:)/i.test(inner);
        const raw = isEmail ? `mailto:${inner}` : inner.replace(/&amp;/g, '&');
        const safe = sanitizeWidgetUrl(raw);
        if (!safe) return `&lt;${inner}&gt;`;
        const href = safe.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        const label = inner.replace(/^(?:mailto:|tel:)/i, '');
        if (/^(?:mailto:|tel:)/i.test(raw)) {
          return `<a href="${href}" style="color:#1d4ed8;text-decoration:underline;">${label}</a>`;
        }
        return `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">${label}${srWarning}</a>`;
      });
    }
    return out;
  }

  private getMessageStorageKey(): string | null {
    if (this.config.sessionId) return `cw_msgs_${this.config.sessionId}`;
    return null;
  }

  /** fe0153: tombstones for bubbles removed in any tab (Try again
   *  consumes the failure bubble). Without them a removal never
   *  reaches other tabs and merge-before-write resurrects it. */
  private getRemovedStorageKey(): string | null {
    if (this.config.sessionId) return `cw_msgs_removed_${this.config.sessionId}`;
    return null;
  }

  private parseRemovedIds(raw: string | null): string[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (id): id is string => typeof id === 'string' && !!id && id.length <= 128,
      ).slice(-100);
    } catch { return []; }
  }

  private persistRemovedMessageIds(): void {
    const key = this.getRemovedStorageKey();
    if (!key) return;
    try {
      const merged = [...new Set([
        ...this.parseRemovedIds(window.localStorage.getItem(key)),
        ...this.removedMessageIds,
      ])].slice(-100);
      window.localStorage.setItem(key, JSON.stringify(merged));
    } catch { /* ignore quota errors */ }
  }

  /** Adopt tombstones written by another tab: remember them (so no
   *  save resurrects the bubble) and drop matching local bubbles.
   *  A live streaming bubble is never removed from under its turn. */
  private adoptRemovedIds(ids: string[]): number {
    let removed = 0;
    for (const id of ids) {
      if (this.removedMessageIds.has(id)) continue;
      this.removedMessageIds.add(id);
      const local = this.messages.find((m) => m.id === id);
      if (!local || local.streaming) continue;
      this.messages = this.messages.filter((m) => m.id !== id);
      const el = this.messagesEl?.querySelector(`[data-message-id="${id}"]`);
      if (el) {
        const focusLost = el.contains(document.activeElement);
        el.remove();
        if (focusLost && this.isOpen) this.inputEl?.focus();
      }
      removed += 1;
    }
    return removed;
  }

  /** Identity of a stored/rendered message for merge + dedupe: local id,
   *  plus stable server id / operator sequence when present. */
  private static messageKeys(m: { id?: string; serverId?: string; sender?: string; sequenceNumber?: number }): string[] {
    const keys: string[] = [];
    if (m.id) keys.push(`id:${m.id}`);
    if (m.serverId) keys.push(`srv:${m.serverId}`);
    if (m.sender === 'agent' && typeof m.sequenceNumber === 'number' && m.sequenceNumber > 0) {
      keys.push(`seq:${m.sequenceNumber}`);
    }
    return keys;
  }

  private parseStoredMessages(raw: string | null): ChatMessage[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out: ChatMessage[] = [];
      const seen = new Set<string>();
      for (const m of parsed.slice(-50)) {
        if (!m || typeof m.content !== 'string' || !m.content.trim() || !m.role) continue;
        const msg: ChatMessage = {
          id: typeof m.id === 'string' && m.id ? m.id : nextId(),
          role: m.role,
          content: m.content,
          // Stored JSON is visitor-controlled: a 0/NaN/future stamp
          // rendered as "12:00 AM" epoch or a time that has not
          // happened (VM visual 2026-12-31 pre-seeded look). Heal
          // to now; a small clock-skew allowance keeps honest
          // cross-device stamps.
          timestamp: typeof m.timestamp === 'number' && Number.isFinite(m.timestamp)
            && m.timestamp > 0 && m.timestamp <= Date.now() + 5 * 60 * 1000
            ? m.timestamp : Date.now(),
          sender: m.sender === 'agent' ? 'agent' : undefined,
          sequenceNumber: typeof m.sequenceNumber === 'number' ? m.sequenceNumber : undefined,
          serverId: typeof m.serverId === 'string' ? m.serverId : undefined,
          // fe0053: restore the failed-turn retry context (validated
          // shape only — stored JSON is visitor-controlled).
          retry: m.retry && typeof m.retry.userMessage === 'string' && m.retry.userMessage.trim()
            ? {
              userMessage: m.retry.userMessage,
              idempotencyKey: typeof m.retry.idempotencyKey === 'string'
                ? m.retry.idempotencyKey : undefined,
            }
            : undefined,
        };
        const keys = ChatWidget.messageKeys(msg);
        if (keys.some((k) => seen.has(k))) continue;
        // Legacy transcripts (pre-P1-4 fix) accumulated operator copies
        // with no seq/serverId on every reload; collapse exact
        // consecutive agent duplicates so old histories heal on load.
        const prev = out[out.length - 1];
        if (msg.sender === 'agent' && !msg.serverId && !msg.sequenceNumber
          && prev?.sender === 'agent' && prev.content === msg.content) continue;
        keys.forEach((k) => seen.add(k));
        out.push(msg);
      }
      // fe0053 legacy heal: pre-fix transcripts persisted the
      // unavailable bubble with no retry context, so it restored as
      // "tap Try again" with no button. Exact error copy (current
      // locale) after a user message re-derives the retry from that
      // message; a genuine answer never equals the error copy.
      const unavailableCopy = t('error.unavailable', this.config.locale);
      for (let i = 1; i < out.length; i++) {
        const msg = out[i];
        if (!msg.retry && msg.role === 'assistant' && !msg.sender
          && msg.content === unavailableCopy && out[i - 1].role === 'user') {
          msg.retry = { userMessage: out[i - 1].content };
        }
      }
      return out;
    } catch { return []; }
  }

  private saveMessages(): void {
    const key = this.getMessageStorageKey();
    if (!key) return;
    try {
      // Merge-before-write (P1-5): union with whatever another tab has
      // stored for this session, so a stale tab's save can never wipe
      // turns it has not seen. In-memory copies win for the same id
      // (streaming content updates); locally removed ids stay removed.
      const stored = this.parseStoredMessages(window.localStorage.getItem(key));
      // fe0153: adopt another tab's tombstones before merging, so a
      // tab that missed the storage event still cannot resurrect a
      // bubble the visitor already retried away.
      const removedKey = this.getRemovedStorageKey();
      if (removedKey) {
        this.adoptRemovedIds(this.parseRemovedIds(
          window.localStorage.getItem(removedKey)));
      }
      // Never persist a still-streaming reply: a save triggered
      // mid-stream (operator message, cross-tab sync) would store the
      // partial text and a reload would restore it as the finished
      // answer. The completed reply saves on stream end.
      const mine = this.messages.filter((m) => !m.streaming && m.content && m.content.trim()
        && !this.removedMessageIds.has(m.id));
      const myKeys = new Set(mine.flatMap((m) => ChatWidget.messageKeys(m)));
      const merged = [
        ...stored.filter((m) => !this.removedMessageIds.has(m.id)
          && !ChatWidget.messageKeys(m).some((k) => myKeys.has(k))),
        ...mine,
      ].sort((a, b) => a.timestamp - b.timestamp).slice(-50);
      const toSave = merged.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        timestamp: m.timestamp,
        sender: m.sender,
        sequenceNumber: m.sequenceNumber,
        serverId: m.serverId,
        retry: m.retry,
      }));
      window.localStorage.setItem(key, JSON.stringify(toSave));
    } catch { /* ignore quota errors */ }
  }

  private loadMessages(): void {
    const key = this.getMessageStorageKey();
    if (!key) return;
    try {
      // fe0153: tombstoned bubbles stay removed across reloads even
      // if a stale tab wrote them back into the transcript.
      const removedKey = this.getRemovedStorageKey();
      if (removedKey) {
        this.parseRemovedIds(window.localStorage.getItem(removedKey))
          .forEach((id) => this.removedMessageIds.add(id));
      }
      const restored = this.parseStoredMessages(window.localStorage.getItem(key))
        .filter((msg) => !this.removedMessageIds.has(msg.id));
      // A lone restored assistant bubble is the welcome greeting,
      // not history: re-stamp it to this visit instead of showing
      // the hour it was first seeded ("12:00 AM" on a morning open,
      // VM visual 2026-12-31). Real multi-turn transcripts keep
      // their true stamps (and now show the date when not today).
      if (restored.length === 1 && restored[0].role === 'assistant' && !restored[0].sender) {
        restored[0].timestamp = Date.now();
      }
      for (const msg of restored) {
        this.messages.push(msg);
        this.renderMessage(msg);
        if (msg.sender === 'agent' && msg.sequenceNumber) {
          // Reload must resume polling after the last operator message
          // already on screen, not from 0 (P1-4 duplicate accumulation).
          this.lastAgentSeq = Math.max(this.lastAgentSeq, msg.sequenceNumber);
        }
      }
      if (restored.length === 0) return;
      // Persisted-profile reload (hunt-0553): the transcript is
      // already in the visitor's language (Roman Urdu history and
      // chips) but visitorLocale started null, so the selector and
      // placeholder read English. Replay the visitor's own turns
      // through the same detection typed sends use — display sync
      // only, an explicit stored pick still outranks it.
      for (const msg of restored) {
        if (msg.role === 'user') this.noteVisitorMessageLanguage(msg.content);
      }
      // A lone restored assistant message is the earlier welcome greeting:
      // let fresh config refresh it instead of pinning stale copy forever.
      if (this.messages.length === 1 && this.messages[0].role === 'assistant' && !this.messages[0].sender) {
        this.welcomeMessageId = this.messages[0].id;
      }
      this.scrollToBottom(true);
    } catch { /* ignore parse errors */ }
  }

  /** Another tab wrote this session's transcript: merge its new turns
   *  into this tab (render + adopt) instead of diverging (P1-5). */
  /** fe0253: another tab reset (or its session expired and it minted
   *  a fresh one): adopt the new session here too. Without this the
   *  tab kept showing — and sending on — the conversation the
   *  visitor had just reset, and its next save resurrected the
   *  deleted transcript under the old session key. Only validated,
   *  unexpired, widget-minted ids are adopted, and never over a
   *  host-provided session identity. */
  private adoptSessionFromStorage(raw: string | null): void {
    if (this.hostProvidedSessionId || !raw) return;
    let nextSessionId: string | null = null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.sessionId === 'string'
        && typeof parsed.expiresAt === 'number' && Date.now() < parsed.expiresAt) {
        nextSessionId = parsed.sessionId;
      }
    } catch {
      // Legacy plain-string form (restoreSessionId accepts it too).
      nextSessionId = raw;
    }
    if (!nextSessionId || !/^session_[A-Za-z0-9_-]{8,120}$/.test(nextSessionId)) return;
    if (nextSessionId === this.config.sessionId) return;
    this.startFreshConversation(nextSessionId, {
      persistSession: false, adoptStoredTranscript: true,
    });
  }

  private handleStorageSync(e: StorageEvent): void {
    // fe0253: session identity first — a reset writes this key
    // before the new transcript, and the old transcript's removal
    // (newValue null) must not be the only signal we ignore.
    if (e.key && e.key === this.getSessionStorageKey()) {
      this.adoptSessionFromStorage(e.newValue);
      return;
    }
    const key = this.getMessageStorageKey();
    if (!key || !e.newValue) return;
    // fe0153: another tab removed a bubble (Try again consumed the
    // failure bubble) — drop it here too instead of leaving a stale
    // partial + Try again next to the completed answer.
    if (e.key === this.getRemovedStorageKey()) {
      this.adoptRemovedIds(this.parseRemovedIds(e.newValue));
      return;
    }
    if (e.key !== key) return;
    const incoming = this.parseStoredMessages(e.newValue);
    const known = new Set(this.messages.flatMap((m) => ChatWidget.messageKeys(m)));
    let added = 0;
    // fe1353: synced turns bypass addMessage, so they never badged
    // or announced — a visitor chatting in tab A while this tab's
    // widget sat closed saw no unread count for the replies tab A
    // received, though the same replies via stream/poll here badge.
    // Collect the genuinely new assistant turns (never the visitor's
    // own, never an adopted greeting) and count them while closed.
    const newReplies: ChatMessage[] = [];
    // A never-opened tab has no local welcome yet: the first synced
    // assistant bubble is the other tab's greeting, not a reply.
    let greetingPending = this.messages.length === 0 && !this.welcomeMessageId;
    for (const msg of incoming) {
      if (this.removedMessageIds.has(msg.id)) continue;
      if (ChatWidget.messageKeys(msg).some((k) => known.has(k))) continue;
      // fe0253: this tab minted its own lone welcome before the
      // other tab's stored welcome arrived (reset adoption race, or
      // two tabs mounting together) — adopt the stored bubble in
      // its place instead of showing the greeting twice.
      let isGreeting = false;
      if (this.welcomeMessageId && this.messages.length === 1
        && this.messages[0].id === this.welcomeMessageId
        && msg.role === 'assistant' && !msg.sender) {
        const localWelcome = this.messages[0];
        this.messages = [];
        this.messagesEl?.querySelector(
          `[data-message-id="${localWelcome.id}"]`)?.remove();
        this.welcomeMessageId = msg.id;
        isGreeting = true;
      } else if (greetingPending && added === 0 && msg.role === 'assistant' && !msg.sender) {
        this.welcomeMessageId = msg.id;
        isGreeting = true;
      }
      if (msg.role === 'assistant') greetingPending = false;
      this.messages.push(msg);
      this.renderMessage(msg);
      // A visitor turn synced from another tab carries the chat
      // language with it — selector/placeholder follow (widget0632).
      if (msg.role === 'user') this.noteVisitorMessageLanguage(msg.content);
      if (msg.role === 'assistant' && !isGreeting) newReplies.push(msg);
      if (msg.sender === 'agent' && msg.sequenceNumber) {
        this.lastAgentSeq = Math.max(this.lastAgentSeq, msg.sequenceNumber);
      }
      ChatWidget.messageKeys(msg).forEach((k) => known.add(k));
      added += 1;
    }
    if (added > 0) {
      this.messages.sort((a, b) => a.timestamp - b.timestamp);
      this.scrollToBottom();
      // Persist the union so neither tab's next save drops a turn.
      this.saveMessages();
      if (!this.isOpen && newReplies.length > 0) {
        this.unreadCount += newReplies.length;
        this.updateBadge();
        // While closed the log is detached, so the body-level
        // announcer is the only channel (same rule as operator
        // messages); speak the latest synced reply, badge carries
        // the count. While open the log addition announces itself.
        this.announceCompletedMessage(newReplies[newReplies.length - 1]);
      }
    }
  }

  private sendLockKey(): string | null {
    return this.config.sessionId ? `cw_send_lock_${this.config.sessionId}` : null;
  }

  /**
   * Cross-tab send lock (P1-5): one in-flight turn per session across
   * tabs, so the same session cannot double-send (duplicate turns /
   * booking / lead) from two tabs. Returns the idempotency key for the
   * turn, or null when another tab holds a fresh lock. A retry of the
   * same text after a dead tab's lock expired reuses that turn's
   * idempotency key, so the server can dedupe a possibly-persisted turn.
   * Lock TTL outlasts the stream ladder + watchdog (90s).
   */
  private claimSendLock(text: string, preferredKey?: string): string | null {
    const key = this.sendLockKey();
    if (!key) return '';
    const textHash = `${text.length}:${text.slice(0, 64)}`;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const lock = JSON.parse(raw);
        if (lock && lock.owner !== this.tabId && typeof lock.expiresAt === 'number'
          && lock.expiresAt > Date.now()) {
          return null;
        }
        const reuse = lock && lock.textHash === textHash && typeof lock.idempotencyKey === 'string'
          ? lock.idempotencyKey : null;
        const idempotencyKey = preferredKey || reuse
          || `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
        window.localStorage.setItem(key, JSON.stringify({
          owner: this.tabId, expiresAt: Date.now() + 95_000, idempotencyKey, textHash,
        }));
        this.activeIdempotencyKey = idempotencyKey;
        return idempotencyKey;
      }
    } catch { /* storage unavailable — fall through to unlocked send */ }
    try {
      const idempotencyKey = preferredKey
        || `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      window.localStorage.setItem(key, JSON.stringify({
        owner: this.tabId, expiresAt: Date.now() + 95_000, idempotencyKey, textHash,
      }));
      this.activeIdempotencyKey = idempotencyKey;
      return idempotencyKey;
    } catch {
      // Private mode etc.: no cross-tab lock possible; send unlocked
      // rather than blocking the visitor entirely.
      this.activeIdempotencyKey = null;
      return '';
    }
  }

  private releaseSendLock(expectedKey?: string): void {
    const key = this.sendLockKey();
    if (!expectedKey || this.activeIdempotencyKey === expectedKey) {
      this.activeIdempotencyKey = null;
    }
    if (!key) return;
    try {
      const raw = window.localStorage.getItem(key);
      const lock = raw ? JSON.parse(raw) : null;
      // Only remove our own lock, and only the turn we mean to release —
      // a late settle must not unlock a newer turn from this tab.
      if (lock?.owner === this.tabId
        && (!expectedKey || lock.idempotencyKey === expectedKey)) {
        window.localStorage.removeItem(key);
      }
    } catch { /* ignore */ }
  }

  private isSafeUrl(url: string | undefined | null): boolean {
    return sanitizeWidgetUrl(url) !== null;
  }

  /** Store/ecommerce widget: platform funnel navigation (signup/demo/
   *  trial) must never fire here, even if a stale backend response or
   *  starter list carries one. */
  private isStoreWidget(): boolean {
    const type = canonicalWidgetTypeText(this.businessProfile);
    const storeHost = typeof location !== 'undefined' && /myshopify/.test(location.hostname);
    return /ecommerce|retail|store|shop|petsupplies|^pet$|^beauty$|^home$/.test(type) || storeHost;
  }

  /** Card CTA for this tenant; a store host (myshopify) with a
   *  missing/unknown profile type is still commerce, so it keeps
   *  order wording instead of dropping to the neutral ask. */
  private cardCta(title: string): ReturnType<typeof cardCtaForProfile> {
    const cta = cardCtaForProfile(this.businessProfile, this.config.locale, title);
    if (cta.kind === 'about' && this.isStoreWidget()) {
      return cardCtaForProfile({ businessType: 'ecommerce' }, this.config.locale, title);
    }
    return cta;
  }

  private isSaasWidget(): boolean {
    return /saas|software|b2b|platform/.test(canonicalWidgetTypeText(this.businessProfile));
  }

  /** Open only an allowlisted, parser-normalized URL; returns false (and
   *  opens nothing) for javascript:/data:/vbscript: and friends.
   *  Same-origin destinations (the SaaS funnel: /signup) navigate the
   *  SAME tab: window.open('_blank') is silently dropped by popup
   *  blockers and in-app browsers, which left the homepage "Start Free"
   *  CTA dead for visitors (live report 2026-12-20). Cross-origin
   *  product/order links keep opening a new tab so the host store page
   *  stays put. */
  /** True only when openSafeUrl(url) would really open a NEW tab:
   *  cross-origin http(s). Same-origin, mailto: and tel: navigate the
   *  same tab, so warning about a new tab there would lie to AT. */
  private opensNewTab(url: string | undefined | null): boolean {
    const safe = sanitizeWidgetUrl(url);
    if (!safe) return false;
    try {
      const parsed = new URL(safe);
      return /^https?:$/.test(parsed.protocol)
        && typeof window !== 'undefined'
        && parsed.origin !== window.location.origin;
    } catch { return false; }
  }

  /** Localized "(opens in a new tab)" suffix for AT (WCAG G200/G201):
   *  every target="_blank" anchor and every button that window.open()s
   *  a new tab must warn before activation, in the visitor's locale. */
  private newTabWarningText(): string {
    return ` (${t('link.new_tab', this.config.locale)})`;
  }

  private appendNewTabWarning(el: HTMLElement): void {
    const span = document.createElement('span');
    span.className = 'cw-sr-only';
    // Visually hidden, NOT display:none (that drops it from the
    // accessibility tree and the warning is never spoken).
    span.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;';
    span.textContent = this.newTabWarningText();
    el.appendChild(span);
  }

  private openSafeUrl(url: string | undefined | null): boolean {
    const safe = sanitizeWidgetUrl(url);
    if (!safe) return false;
    try {
      const parsed = new URL(safe);
      if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:'
        || (typeof window !== 'undefined' && parsed.origin === window.location.origin)) {
        window.location.assign(safe);
        return true;
      }
    } catch { /* fall through to new-tab open */ }
    window.open(safe, '_blank', 'noopener,noreferrer');
    return true;
  }

  private sanitizeColor(color: string | undefined | null): string {
    return ensureWhiteTextContrast(color);
  }

  private hexToRgba(hex: string, alpha: number): string {
    const h = hex.replace('#', '');
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  private darkenHex(hex: string, factor: number): string {
    const h = hex.replace('#', '');
    const r = Math.round(parseInt(h.substring(0, 2), 16) * (1 - factor));
    const g = Math.round(parseInt(h.substring(2, 4), 16) * (1 - factor));
    const b = Math.round(parseInt(h.substring(4, 6), 16) * (1 - factor));
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }


  private getBubbleStyles(): string {
    const pos = this.config.position === 'bottom-left' ? 'left:20px;' : 'right:20px;';
    const c = this.config.primaryColor || '#006248';
    const dark = this.darkenHex(c, 0.2);
    const vis = this.isOpen ? 'none' : 'flex';
    return `position:fixed;bottom:calc(20px + env(safe-area-inset-bottom,0px));${pos}height:48px;padding:0 18px;border-radius:24px;background:linear-gradient(135deg,${c} 0%,${dark} 100%);color:#fff;cursor:pointer;display:${vis};align-items:center;gap:9px;box-shadow:0 8px 32px ${this.hexToRgba(c, 0.45)},0 2px 8px rgba(0,0,0,0.1);z-index:999999;transition:transform 0.2s cubic-bezier(0.34,1.56,0.64,1), box-shadow 0.2s ease;border:2px solid rgba(255,255,255,0.2);font-family:${WIDGET_FONT_STACK};font-size:13.5px;font-weight:600;letter-spacing:0.01em;white-space:nowrap;animation:cw-bubble-pulse 3s ease-in-out infinite;`;
  }

  private getContainerStyles(): string {
    const pos = this.config.position === 'bottom-left' ? 'left:20px;' : 'right:20px;';
    this.mobileLayout = typeof window !== 'undefined' && window.innerWidth < 640;
    if (this.mobileLayout) {
      return `position:fixed;left:10px;right:10px;bottom:10px;width:auto;height:min(70dvh, 600px);background:var(--cw-bg-color,#FAFBFC);z-index:999998;flex-direction:column;overflow:hidden;border-radius:20px;box-shadow:0 24px 80px rgba(15, 23, 42, 0.25),0 0 0 1px rgba(0,0,0,0.04);font-family:${WIDGET_FONT_STACK};padding-bottom:env(safe-area-inset-bottom,0px);`;
    }
    return `position:fixed;bottom:20px;${pos}width:380px;max-width:min(calc(100vw - 24px), 380px);height:min(640px, calc(100dvh - 80px));background:var(--cw-bg-color,#FAFBFC);border-radius:18px;box-shadow:0 24px 80px rgba(15, 23, 42, 0.22),0 0 0 1px rgba(0,0,0,0.04);z-index:999998;flex-direction:column;overflow:hidden;font-family:${WIDGET_FONT_STACK};padding-bottom:env(safe-area-inset-bottom,0px);`;
  }

  private getChatIconSvg(): string {
    return `<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
  }

  private getSendIconSvg(): string {
    return `<svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`;
  }

  private getSessionStorageKey(): string | null {
    if (this.config.tenantId) return `cw_session_${this.config.tenantId}`;
    if (this.config.widgetToken) return `cw_session_token_${this.config.widgetToken}`;
    return null;
  }

  /** Transcript retention matches the 24h session lifetime: remove
   *  cw_msgs_* transcripts whose newest message is older than that
   *  (orphans left by sessions that expired before cleanup existed).
   *  Fresh transcripts survive — including another tenant's active one
   *  on the same origin — as does the current session's, and any whose
   *  age cannot be determined. */
  private sweepStaleTranscripts(): void {
    try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const keepKey = this.getMessageStorageKey();
      const stale: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith('cw_msgs_') || k.startsWith('cw_msgs_removed_')
          || k === keepKey) continue;
        try {
          const parsed = JSON.parse(window.localStorage.getItem(k) || '[]');
          if (!Array.isArray(parsed)) continue;
          const stamps = parsed
            .map((m: any) => (typeof m?.timestamp === 'number' ? m.timestamp : NaN))
            .filter((n: number) => Number.isFinite(n));
          if (stamps.length > 0 && Math.max(...stamps) < cutoff) stale.push(k);
        } catch { /* unreadable entry — leave it */ }
      }
      stale.forEach((k) => {
        try { window.localStorage.removeItem(k); } catch { /* ignore */ }
        // fe0153: tombstones share the transcript's lifetime.
        try {
          window.localStorage.removeItem(`cw_msgs_removed_${k.slice('cw_msgs_'.length)}`);
        } catch { /* ignore */ }
      });
    } catch { /* localStorage unavailable */ }
  }

  private restoreSessionId(): void {
    if (this.config.sessionId) return;
    const key = this.getSessionStorageKey();
    if (!key) {
      // No tenant/token to key persistence on yet — still generate a
      // sessionId so this page load has a stable conversation identity.
      // fetchTokenInBackground re-runs this once the tenant is known and
      // upgrades to the persisted, tenant-keyed session.
      this.config.sessionId = generateSessionId();
      return;
    }
    let endedSessionId: string | null = null;
    try {
      const stored = window.localStorage.getItem(key);
      if (stored) {
        // Support both plain string (legacy) and JSON with expiry
        try {
          const parsed = JSON.parse(stored);
          if (parsed?.sessionId && parsed.expiresAt && Date.now() < parsed.expiresAt) {
            this.config.sessionId = parsed.sessionId;
            this.sweepStaleTranscripts();
            return;
          }
          // Expired (or no expiry recorded) — the session has ended, so
          // its transcript must not linger as an unreachable orphan.
          if (typeof parsed?.sessionId === 'string' && parsed.sessionId) {
            endedSessionId = parsed.sessionId;
          }
        } catch {
          // Legacy plain string — accept but set expiry going forward
          this.config.sessionId = stored;
          const wrapped = JSON.stringify({ sessionId: stored, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
          window.localStorage.setItem(key, wrapped);
          this.sweepStaleTranscripts();
          return;
        }
      }
    } catch {
      // localStorage unavailable
    }

    this.config.sessionId = generateSessionId();
    try {
      const wrapped = JSON.stringify({ sessionId: this.config.sessionId, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
      window.localStorage.setItem(key, wrapped);
    } catch {
      // ignore write failures
    }
    if (endedSessionId && endedSessionId !== this.config.sessionId) {
      try { window.localStorage.removeItem(`cw_msgs_${endedSessionId}`); } catch { /* ignore */ }
      try { window.localStorage.removeItem(`cw_msgs_removed_${endedSessionId}`); } catch { /* ignore */ }
    }
    this.sweepStaleTranscripts();
  }

  private deriveBusinessProfileFromConfig(): BusinessContextLike {
    return buildBusinessProfileFromWidgetConfig(this.config);
  }

  private getWelcomeMessage(): string {
    const locale = this.config.locale;
    // A configured greeting is the business's own words — it wins over the
    // generated fallback, including when it arrives via remote config.
    const configured = this.config.greeting?.trim();
    if (configured) return configured;
    const baseGreeting = buildBusinessGreeting(this.businessProfile, locale);
    const subtitle = this.messages.length === 0 ? t('welcome.choose_path', locale) : '';
    const continuityCue = this.messages.length > 0 ? ` ${buildContinuityCue(this.messages, this.messages[this.messages.length - 1]?.content || '', locale)}` : '';
    const contextHint = this.messages.length > 0 ? t('welcome.continue_hint', locale) : '';
    return `${baseGreeting}${subtitle}${contextHint}${continuityCue}`;
  }

  private updateHeaderText(): void {
    if (this.headerEl) {
      const c = this.config.primaryColor || '#006248';
      const cDark = this.darkenHex(c, 0.3);
      this.headerEl.style.background = `linear-gradient(135deg,${cDark} 0%,${c} 100%)`;
    }
    if (this.headerTitleEl) {
      this.headerTitleEl.textContent = this.headerTitleText();
    }
    this.container?.setAttribute('aria-label', this.headerTitleText());
    if (this.headerSubtitleEl) {
      this.headerSubtitleEl.textContent = this.headerSubtitleText();
    }
    const logoUrl = sanitizeWidgetImageUrl(this.config.logoUrl || this.config.avatarUrl);
    if (logoUrl) {
      this.headerEl?.querySelector('.cw-logo-monogram')?.remove();
      if (!this.headerLogoEl) {
        // headerTitleEl sits in the text column; its parent is the
        // header info flex row the initial-render logo lives in.
        const info = this.headerTitleEl?.parentElement?.parentElement;
        if (info) {
          const logo = document.createElement('img');
          logo.className = 'cw-logo';
          // Decorative, like initial render: the adjacent header title
          // (and panel aria-label) already names the business, so
          // alt=companyName made screen readers announce it twice and
          // the 'Logo' fallback was unlocalized chrome.
          logo.alt = '';
          capImageReferrer(logo);
          logo.style.cssText = 'width:30px;height:30px;border-radius:8px;object-fit:contain;flex-shrink:0;background:#fff;border:1px solid rgba(255,255,255,0.25);';
          // Same dead-URL fallback as the mount-time logo: a logo
          // arriving via remote config rendered the broken-image
          // glyph in the header (widget0632). Listener before the
          // src assignment below; headerLogoEl keeps pointing at
          // the detached img so config polls don't recreate it.
          logo.addEventListener('error', () => logo.replaceWith(this.headerMonogram()));
          info.insertBefore(logo, info.firstChild);
          this.headerLogoEl = logo;
        }
      }
      if (this.headerLogoEl) this.headerLogoEl.src = logoUrl;
    } else if (this.headerLogoEl) {
      const mono = this.headerMonogram();
      this.headerLogoEl.replaceWith(mono);
      this.headerLogoEl = null;
    } else if (this.headerEl && !this.headerEl.querySelector('.cw-logo')) {
      const info = this.headerTitleEl?.parentElement?.parentElement;
      info?.insertBefore(this.headerMonogram(), info.firstChild);
    }
    // No-logo tenants keep the mount-time monogram: it was minted
    // from the fallback title ("AI Sales Agent" -> "A") before
    // remote config named the business, and nothing refreshed it —
    // the restaurant demo header read "Olive Table" beside a white
    // "A" (live 2026-12-31). Keep the initial in step with the
    // title on every header repaint.
    const mono = this.headerEl?.querySelector('.cw-logo-monogram');
    if (mono) {
      mono.textContent = (String(this.headerTitleText() || '').trim()[0] || 'B').toUpperCase();
    }
  }

  /**
   * Remote config can change the tenant locale after mount (embed mounts
   * in English/default, the stored tenant locale lands with the config
   * poll). Header subtitle and new messages already follow the new
   * locale, but the rendered chrome kept the mount locale: container/
   * bubble/pre-open lang+dir and the static aria-labels stayed English
   * (LTR) for an Urdu/Arabic tenant, so screen readers announced RTL
   * chrome as English and the layout never flipped. Re-apply the
   * locale-owned attributes in place; message content keeps its own
   * per-message lang/dir.
   */
  private applyLocaleChrome(): void {
    const locale = this.config.locale;
    const lang = detectLocale(locale);
    // Selector shows the language the chat is in (explicit pick,
    // else detected visitor language, else tenant locale) — a
    // config-locale repaint must not flip it back to "English"
    // mid-Roman-Urdu conversation. Its own label localizes too.
    if (this.languageSelectEl) {
      const shown = detectLocale(this.composerLocale());
      if (this.languageSelectEl.value !== shown) {
        this.languageSelectEl.value = shown;
      }
      this.languageSelectEl.setAttribute('aria-label', t('header.language', locale));
      this.languageSelectEl.title = t('header.language', locale);
    }
    const dir = dirForLocale(locale);
    for (const el of [this.container, this.bubbleEl, this.preOpenPanelEl]) {
      el?.setAttribute('lang', lang);
      el?.setAttribute('dir', dir);
    }
    // Consent surfaces follow the chrome locale too — a prompt left
    // in English on an Arabic tenant is not an informed choice.
    this.renderConsentSurface(this.consentCardEl);
    this.renderConsentSurface(this.consentPanelEl);
    this.renderConsentLink();
    this.srAnnouncerEl?.setAttribute('lang', lang);
    // fe0553: a live localized connection-error banner follows the new
    // locale too (it sits outside the container, so the loop above
    // never reached it); caller-supplied copy is left untouched.
    if (this.connectionErrorEl && this.connectionErrorLocalized) {
      this.connectionErrorEl.setAttribute('lang', lang);
      this.connectionErrorEl.setAttribute('dir', dir);
      const copy = t('error.stream', locale);
      if (this.connectionErrorEl.textContent !== copy) {
        this.connectionErrorEl.textContent = copy;
      }
    }
    const relabel = (selector: string, key: Parameters<typeof t>[0]) => {
      this.container?.querySelector(selector)?.setAttribute('aria-label', t(key, locale));
    };
    relabel('.cw-close', 'header.close');
    relabel('.cw-restart', 'header.restart');
    relabel('.cw-human', 'human.button');
    this.preOpenPanelEl?.querySelector('.cw-preopen-close')
      ?.setAttribute('aria-label', t('preopen.dismiss', locale));
    this.messagesEl?.setAttribute('aria-label', t('chat.messages', locale));
    this.inputEl?.setAttribute('aria-label', t('input.label', locale));
    // Send button doubles as Stop mid-stream; keep the name truthful.
    this.sendBtnEl?.setAttribute('aria-label', t(this.isStreaming ? 'input.stop' : 'input.send', locale));
    // fe0432: the VISIBLE static chrome was still mount-locale — footer
    // copy, human-button tooltip, pre-open status/prompt/escape and the
    // default starter options/chips (welcomeSignature carries no locale,
    // so the config poll never re-rendered them). An Urdu tenant mounting
    // in English got an RTL panel with English footer/pre-open text.
    const humanBtn = this.container?.querySelector('.cw-human') as HTMLElement | null;
    if (humanBtn) humanBtn.title = t('human.button', locale);
    this.renderFooterText();
    this.applyBrandingFooter();
    if (this.preOpenStatusEl) this.preOpenStatusEl.textContent = t('preopen.status', locale);
    if (this.preOpenEscapeEl) {
      chromeLabelWithIcon(this.preOpenEscapeEl, t('preopen.escape', locale), 'arrow', locale);
    }
    // An active proactive prompt owns the question + options (behaviour
    // copy, not static chrome) — never clobber it mid-display.
    if (!this.proactivePrompt) {
      if (this.preOpenQuestionEl) this.preOpenQuestionEl.textContent = t('preopen.prompt', locale);
      this.renderPreOpenOptions();
    }
    // Default starter chips under the welcome bubble: re-render only
    // while they are still the untouched welcome surface — a visitor
    // mid-conversation, mid-stream, or keyboard-focused on a chip keeps
    // what they are looking at (tenant starter copy is unchanged either
    // way, renderInitialActions reuses config.starterOptions).
    const chipsEl = this.messagesEl?.querySelector('.cw-message-chips');
    if (chipsEl && !this.isStreaming
      && !this.messages.some((m) => m.role === 'user')
      && !chipsEl.contains(document.activeElement)) {
      this.renderInitialActions();
    }
    // fe1753: one-shot surfaces built once kept the mount language for
    // as long as they stay up — the lead handoff form (until
    // submit/dismiss), the human-takeover banner (until release) and
    // the busy notice. An ar/ur tenant whose visitor opened the chat
    // + contact form before remote config landed got an RTL panel
    // around an English lead form, while its submit-time errors
    // already spoke the new locale.
    if (this.busyNoticeEl && this.busyNoticeKey) {
      this.busyNoticeEl.setAttribute('lang', lang);
      this.busyNoticeEl.setAttribute('dir', dir);
      this.busyNoticeEl.textContent = t(this.busyNoticeKey, locale);
    }
    if (this.takeoverShown && this.takeoverEl) {
      // Text swap only — re-showing would re-announce the takeover.
      const lines = this.takeoverEl.querySelectorAll('p');
      if (lines[0]) lines[0].textContent = t('takeover.banner_title', locale);
      if (lines[1]) lines[1].textContent = t('takeover.banner_desc', locale);
    }
    if (this.handoffShown && this.handoffEl
      && this.handoffEl.style.display !== 'none'
      && this.handoffEl.querySelector('.cw-handoff-email')
      // A submit in flight owns this exact form node (fe1753 stale-
      // submit guard); rebuilding it would detach the submit button
      // and swallow the success/error render. Its inline errors
      // already use the current locale.
      && !this.handoffSubmitting) {
      const values = ['.cw-handoff-email', '.cw-handoff-phone', '.cw-handoff-message']
        .map((sel) => (this.handoffEl!.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? '');
      const focusedSel = ['.cw-handoff-email', '.cw-handoff-phone', '.cw-handoff-message', '.cw-handoff-submit', '.cw-handoff-close', '.cw-handoff-dismiss']
        .find((sel) => this.handoffEl!.querySelector(sel) === document.activeElement);
      const errEl = this.handoffEl.querySelector('.cw-handoff-error') as HTMLElement | null;
      const errorVisible = !!errEl && errEl.style.display !== 'none' && !!errEl.textContent;
      this.showHandoffForm();
      ['.cw-handoff-email', '.cw-handoff-phone', '.cw-handoff-message'].forEach((sel, i) => {
        const el = this.handoffEl!.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement | null;
        if (el && values[i]) el.value = values[i];
      });
      if (errorVisible) {
        const nextErr = this.handoffEl.querySelector('.cw-handoff-error') as HTMLElement | null;
        if (nextErr) {
          nextErr.textContent = t('handoff.email_error', locale);
          nextErr.style.display = 'block';
        }
        this.handoffEl.querySelector('.cw-handoff-email')
          ?.setAttribute('aria-invalid', 'true');
      }
      if (focusedSel) {
        (this.handoffEl.querySelector(focusedSel) as HTMLElement | null)?.focus();
      }
    }
  }

  private updateBubbleAndContainerStyles(): void {
    if (this.bubbleEl) {
      this.bubbleEl.style.cssText = this.getBubbleStyles();
      if (this.widgetState !== 'closed' && this.bubbleEl.parentNode) {
        this.bubbleEl.parentNode.removeChild(this.bubbleEl);
      } else if (this.widgetState === 'closed' && !this.bubbleEl.parentNode) {
        document.body.appendChild(this.bubbleEl);
      }
      this.applyLauncherLabel();
    }
    if (this.container) {
      const currentDisplay = this.container.style.display || 'none';
      this.container.style.cssText = this.getContainerStyles();
      this.container.style.setProperty('display', currentDisplay, 'important');
      // cssText reset wiped any A2 keyboard adjustment and its saved
      // box no longer matches the inline style — re-derive both.
      this.keyboardSavedBox = null;
      this.handleVisualViewport();
    }
  }

  /**
   * Called by autoInit after the bubble is already visible. Applies the
   * background-fetched token and triggers remote config fetch so the widget
   * upgrades from embed-only styling to full server-driven configuration
   * (branding, greeting, starter options, theme, etc.).
   */
  fetchTokenInBackground(token: string, tenantId?: string): void {
    this.config.widgetToken = token;
    if (tenantId && tenantId !== this.config.tenantId) {
      const hadTenant = Boolean(this.config.tenantId);
      // fe1253: capture the handoff keys under the ephemeral
      // identity BEFORE the switch — they embed tenant + session,
      // so reading them after either assignment names the wrong key.
      const oldHandoffKeys = hadTenant ? [] : [
        this.handoffDraftKey(),
        this.handoffDismissKey(),
        this.handoffSubmittedKey(),
      ];
      this.config.tenantId = tenantId;
      if (!hadTenant) {
        // Session was ephemeral (no tenant to key persistence on at mount).
        // Switch to the persisted tenant-keyed session for continuity
        // across page loads, then restore any saved messages for it.
        const ephemeralSessionId = this.config.sessionId;
        this.config.sessionId = undefined as any;
        this.restoreSessionId();
        // fe1053: the draft key just changed with tenant + session.
        // A draft typed under the ephemeral key migrates to the
        // persisted session; an empty composer adopts that session's
        // saved draft instead of orphaning it.
        if (this.inputEl?.value) this.saveComposerDraft();
        else this.restoreComposerDraft();
        // fe1253: the handoff lead state gets the same migration.
        // An apiKey embed can show the form and live-save typed
        // email/phone/message (fe1153), record a dismissal, or even
        // submit before the tenant is known; leaving that state
        // under the ephemeral key lost the lead details on the next
        // reload, re-asked a dismissed/submitted form, and left the
        // personal details orphaned in sessionStorage. State typed
        // in this tab visit wins over any persisted-session value.
        const newHandoffKeys = [
          this.handoffDraftKey(),
          this.handoffDismissKey(),
          this.handoffSubmittedKey(),
        ];
        try {
          oldHandoffKeys.forEach((oldKey, i) => {
            const value = window.sessionStorage.getItem(oldKey);
            if (value === null || oldKey === newHandoffKeys[i]) return;
            window.sessionStorage.setItem(newHandoffKeys[i], value);
            window.sessionStorage.removeItem(oldKey);
          });
        } catch { /* private mode */ }
        if (this.messages.length === 0) {
          this.loadMessages();
        } else if (this.config.sessionId !== ephemeralSessionId) {
          // fe1853: lastAgentSeq was tracking the ephemeral session's
          // operator sequence; carrying it into the persisted session
          // would skip that session's early operator messages.
          // Rendered messages still dedupe by server id / sequence.
          this.lastAgentSeq = 0;
        }
        // fe1853: if the operator channel already started under the
        // ephemeral id (apiKey embeds), rebind it to the persisted
        // session; the start-once calls below then no-op. When it
        // had not started yet, those calls start it under the new id.
        if (this.config.sessionId !== ephemeralSessionId) {
          this.rebindTakeoverChannel();
        }
      }
    }
    this.setConnectionError(null);
    // Token resolved: flush any queued visitor behavior events.
    this.behaviorTracker?.scheduleFlush();
    // Token resolved: release any visitor messages queued while waiting.
    void this.flushPendingSends();
    // Fetch remote config now that we have a valid token, and keep it fresh.
    // Empty apiUrl = same-origin, so this resolves to /api/widget/config.
    this.fetchRemoteConfig();
    this.startConfigPolling();
    // Authenticated channels deferred at mount (see mount()) start now.
    // Both are start-once, so token refreshes don't duplicate them.
    this.startAgentPolling();
    this.subscribeTakeoverEvents();
  }

  /**
   * Show (or clear, with null) a visible failure state. Used when the token
   * exchange fails so visitors see the chat is unavailable instead of a
   * bubble that silently never works.
   */
  setConnectionError(message?: string | null): void {
    if (typeof document === 'undefined') return;
    if (message === null || message === '') {
      this.connectionErrorEl?.remove();
      this.connectionErrorEl = null;
      this.connectionErrorLocalized = false;
      return;
    }
    if (!this.connectionErrorEl) {
      const el = document.createElement('div');
      el.className = 'cw-connection-error';
      el.setAttribute('role', 'alert');
      this.connectionErrorEl = el;
    }
    // design-defects-0232: in-flow above the composer while open,
    // fixed above the bubble while closed — never over the input.
    this.placeNotice(this.connectionErrorEl, '#7f1d1d');
    // fe0553: no message = localized default in the widget's own
    // lang/dir (the busy notice already did this; this banner was
    // hardcoded English with neither, so RTL tenants got an English
    // LTR alert read in the host page's language). Caller-supplied
    // copy stays verbatim and self-directs.
    this.connectionErrorLocalized = message === undefined;
    if (this.connectionErrorLocalized) {
      this.connectionErrorEl.setAttribute('lang', detectLocale(this.config.locale));
      this.connectionErrorEl.setAttribute('dir', dirForLocale(this.config.locale));
      this.connectionErrorEl.textContent = t('error.stream', this.config.locale);
    } else {
      this.connectionErrorEl.removeAttribute('lang');
      this.connectionErrorEl.setAttribute('dir', 'auto');
      this.connectionErrorEl.textContent = message ?? '';
    }
  }

  /**
   * White-label footer. The server sends hideBranding=true only for
   * Advanced (or agency-child-of-Advanced) tenants that opted in via
   * branding settings; everyone else keeps the attribution footer.
   * Display toggling (not removal) so a config poll can restore it
   * if the plan/flag changes mid-session.
   */
  private applyBrandingFooter(): void {
    if (!this.footerEl) return;
    this.footerEl.style.display = this.config.hideBranding ? 'none' : '';
  }

  /** Footer copy in the current locale (fe0432: re-rendered on a
   *  remote-config locale change, not frozen at mount locale). */
  private renderFooterText(): void {
    if (!this.footerEl) return;
    // design-defects-0232: VM visual still read "Powered byBurFlow"
    // at 10px — separation now 11px text + 0.35em !important margin
    // (host resets like `* { margin: 0 !important }` cannot collapse
    // it; literal space kept for text/AT, logical side for RTL).
    this.footerEl.innerHTML = `<span style="font-size:11px;color:#4B5563;letter-spacing:0.02em;word-spacing:0.08em;">${t('input.footer', this.config.locale).replace(/<b>/g, `<b style="color:${this.sanitizeColor(this.config.primaryColor)};margin-inline-start:0.35em !important;">`)}</span>`;
  }

  private fetchRemoteConfig(): Promise<void> {
    if (!this.config.widgetToken) return Promise.resolve();
    // lat0032: join the in-flight attempt instead of starting a
    // concurrent one. A token refresh landing mid-flight is
    // picked up by the next poll tick; concurrency stays at one
    // even when the socket hangs.
    if (this.configFetchInFlight) return this.configFetchInFlight;
    const run = this.fetchRemoteConfigOnce();
    this.configFetchInFlight = run;
    const clear = () => {
      if (this.configFetchInFlight === run) this.configFetchInFlight = null;
    };
    void run.then(clear, clear);
    return run;
  }

  private async fetchRemoteConfigOnce(): Promise<void> {
    const controller = typeof AbortController !== 'undefined'
      ? new AbortController()
      : undefined;
    this.configFetchController = controller ?? null;
    const timer = controller
      ? setTimeout(() => controller.abort(), CONFIG_FETCH_TIMEOUT_MS)
      : undefined;
    try {
      const url = `${this.config.apiUrl}/api/widget/config`;
      const configHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.widgetToken) configHeaders['x-widget-token'] = this.config.widgetToken;
      const response = await fetch(url, {
        headers: configHeaders,
        signal: controller?.signal,
      });
      if (!response?.ok) {
        console.warn(`[BurFlow Widget] Config fetch failed: HTTP ${response?.status} — tenant-specific options may not load.`);
        return;
      }
      const remoteConfig = await response.json();
      this.applyRemoteConfig(remoteConfig);
    } catch (err: any) {
      // fe1632: generic frame only — an ok + non-JSON config body
      // makes response.json() throw a SyntaxError whose message
      // embeds a raw-body snippet; never print it on tenant sites.
      console.warn('[BurFlow Widget] Config fetch error: request failed — falling back to defaults. Check CORS / network.');
    } finally {
      // Cleared only once the attempt settles, so a fast answer
      // is never aborted afterwards. Identity check: an unmount
      // + remount may already have installed a newer controller.
      if (timer) clearTimeout(timer);
      if (this.configFetchController === (controller ?? null)) {
        this.configFetchController = null;
      }
    }
  }

  private applyRemoteConfig(remote: Partial<WidgetConfig>): void {
    const merged = this.normalizeAliases(remote);
    // Merge, never wipe: a poll payload must not erase identity/transport
    // state or overwrite live values with null/undefined. Config polling
    // runs every 30s for the whole session; treating each payload as a
    // fresh config destroyed conversation UI state (see below).
    for (const key of Object.keys(merged) as (keyof WidgetConfig)[]) {
      if (merged[key] === undefined || merged[key] === null) delete merged[key];
    }
    // GroupC jan2 consent re-key: a data-token embed mounted
    // tenant-less; the config payload names its tenant. Adopt it
    // for consent storage only (identity/transport keys below are
    // still never overwritten by a poll): a choice already stored
    // for THIS tenant applies and hides the prompt; a decision
    // made this page load under the 'site' fallback migrates to
    // the tenant key (it was this tenant's prompt); otherwise the
    // prompt stays and the eventual decision stores per tenant.
    const remoteTenantId = typeof (merged as any).tenantId === 'string'
      && (merged as any).tenantId ? (merged as any).tenantId as string : undefined;
    if (remoteTenantId && remoteTenantId !== this.consentTenantId) {
      const stored = readStoredConsentChoice(remoteTenantId);
      this.consentTenantId = remoteTenantId;
      if (stored) {
        this.consentChoice = stored;
        if (this.config.consentPromptEnabled !== false
          && typeof window !== 'undefined') {
          (window as any).BurFlowConsent = stored;
        }
        this.hideConsentCard();
      } else if (this.consentChoice) {
        storeConsentChoice(remoteTenantId, this.consentChoice);
      }
    }
    for (const key of ['sessionId', 'tenantId', 'apiUrl', 'apiKey', 'widgetToken'] as const) {
      delete (merged as Record<string, unknown>)[key];
    }
    const prevLocale = detectLocale(this.config.locale);
    const prevTheme = this.config.theme;
    const prevPosition = this.config.position;
    const prevPrimaryColor = this.config.primaryColor;
    const prevAccentColor = (this.config as any).accentColor;
    const welcomeSignature = () => JSON.stringify([
      this.config.greeting, this.config.companyName,
      this.config.starterOptions, this.config.suggestedActions?.map((a) => a.label),
    ]);
    const prevWelcomeSignature = welcomeSignature();
    this.config = { ...this.config, ...merged };
    // The visitor's explicit language pick survives every config
    // poll — without this the tenant locale flipped the chrome (and
    // RTL direction) back ~30s after the visitor chose Arabic/Urdu.
    if (this.localeOverride) this.config.locale = this.localeOverride;
    // Colour precedence: the owner's dashboard colour (remote
    // ownerPrimaryColor / customPrimaryColor / primaryColor, all
    // server-sanitized and absent when the owner never set one) wins over
    // a legacy snippet data-primary-color — otherwise an installed snippet
    // froze the colour forever and dashboard changes never reached the
    // site. The embed colour is fallback only: it paints before the
    // remote config loads, and stays when the owner set nothing (it then
    // also beats the scanner-detected colour inside effectivePrimary,
    // since an explicit embed choice outranks a detected guess). New
    // snippets no longer hardcode a colour at all.
    const ownerPrimary = (remote as any).ownerPrimaryColor
      || (remote as any).customPrimaryColor
      || merged.primaryColor
      || null;
    const effectivePrimary = ownerPrimary
      || this.embedPrimaryColor
      || (remote as any).effectivePrimary
      || '#006248';
    const effectiveHeaderBg = (remote as any).customHeaderBg
      || (ownerPrimary ? (remote as any).effectiveHeaderBg : null)
      || this.embedPrimaryColor
      || (remote as any).effectiveHeaderBg
      || effectivePrimary;
    // Store for use in CSS
    this.config.primaryColor = ensureWhiteTextContrast(effectivePrimary);
    (this.config as any).effectiveHeaderBg = ensureWhiteTextContrast(effectiveHeaderBg);
    if ((this.config as any).accentColor) {
      (this.config as any).accentColor = ensureWhiteTextContrast((this.config as any).accentColor);
    }
    this.businessProfile = this.deriveBusinessProfileFromConfig();
    if (detectLocale(this.config.locale) !== prevLocale) this.applyLocaleChrome();
    // Composer preservation: never touch a draft or steal the placeholder
    // rotation while the visitor is typing/focused.
    if (this.inputEl && this.placeholders.length && !this.inputEl.value
      && document.activeElement !== this.inputEl) {
      this.inputEl.placeholder = this.placeholders[0];
    }
    this.applyBrandingVars();
    // Restyling the container (cssText reset) on every poll flickered the
    // open window and dropped inline state; only when visuals changed.
    const visualsChanged = merged.theme !== undefined && merged.theme !== prevTheme
      || merged.position !== undefined && merged.position !== prevPosition
      || this.config.primaryColor !== prevPrimaryColor
      || (this.config as any).accentColor !== prevAccentColor
      || !this.configLoadApplied;
    if (visualsChanged) this.updateBubbleAndContainerStyles();
    this.updateHeaderText();

    // Re-apply theme if it changed (light/dark/auto)
    if (merged.theme && merged.theme !== prevTheme) {
      this.applyBrandingVars();
    }
    // Position changed: updateBubbleAndContainerStyles above already
    // restyled bubble + container (preserving the open display). A
    // second bare cssText reset here wiped the inline
    // `display:flex !important` set on open, so the stylesheet's
    // `.cw-container{display:none !important}` hid the OPEN chat
    // while the bubble stayed detached — no way back (fe2353). The
    // pre-open panel was the one surface never moved: it kept the
    // old side's class + inline offset, so the teaser reappeared
    // opposite the moved launcher. Move it, preserving any
    // display/visibility suppression a dismiss wrote.
    if (merged.position && merged.position !== prevPosition && this.preOpenPanelEl) {
      const left = this.config.position === 'bottom-left';
      this.preOpenPanelEl.classList.toggle('cw-preopen-left', left);
      this.preOpenPanelEl.classList.toggle('cw-preopen-right', !left);
      this.preOpenPanelEl.style.left = left ? '80px' : '';
      this.preOpenPanelEl.style.right = left ? '' : '80px';
    }
    // Consent card follows the launcher corner too, and an owner
    // turning the built-in prompt off via remote config hides both
    // surfaces at once (their own banner then owns the choice).
    if (merged.position && merged.position !== prevPosition && this.consentCardEl) {
      const left = this.config.position === 'bottom-left';
      this.consentCardEl.style.left = left ? '20px' : '';
      this.consentCardEl.style.right = left ? '' : '20px';
    }
    if (merged.consentPromptEnabled === false) this.hideConsentCard();
    this.renderConsentLink();
    // Re-render header/launcher if primaryColor or accentColor changed
    if ((merged.primaryColor && merged.primaryColor !== prevPrimaryColor) ||
        (merged.accentColor && merged.accentColor !== prevAccentColor)) {
      this.applyBrandingVars();
      this.updateBubbleAndContainerStyles();
      this.updateHeaderText();
    }

    // Branding that only exists once config lands: visible launcher label,
    // pre-open panel identity/options, and header (via updateHeaderText).
    this.applyLauncherLabel();
    this.applyPreOpenBranding();
    this.applyBrandingFooter();
    const welcomeChanged = welcomeSignature() !== prevWelcomeSignature;
    if (welcomeChanged) this.renderPreOpenOptions();

    const hasUserMessage = this.messages.some((m) => m.role === 'user');
    if (this.isOpen && this.messages.length === 0) {
      this.welcomeMessageId = this.addMessage({ role: 'assistant', content: this.getWelcomeMessage() }, { countUnread: false }).id;
      this.renderInitialActions();
    } else if (!hasUserMessage && this.welcomeMessageId) {
      // The visitor opened the widget before config landed and is still
      // looking at the generic welcome: swap in the configured greeting
      // and starter options in place instead of leaving stale copy.
      const welcome = this.messages.find((m) => m.id === this.welcomeMessageId);
      if (welcome) {
        const next = this.getWelcomeMessage();
        if (welcome.content !== next) {
          welcome.content = next;
          this.updateMessageContent(welcome);
          this.saveMessages();
        }
        if (this.isOpen && welcomeChanged) this.renderInitialActions();
      }
    }

    // Deliberately do NOT clearUiState()/renderUiState() here: that ran on
    // every 30s poll and wiped the current turn's CTA/active card/chips
    // (and the typing indicator mid-stream) while the visitor was reading
    // or about to click. Turn UI state is owned by the chat stream, not
    // by config polling; new suggestedActions apply from the next turn.
    this.configLoadApplied = true;

    if (this.config.autoOpen && !this.isOpen && !this.autoOpenTimer && !this.autoOpenFired) {
      this.autoOpenFired = true;
      const delayMs = Math.max(0, Math.min((this.config.autoOpenDelay ?? 3), 60)) * 1000;
      this.autoOpenTimer = setTimeout(() => {
        this.autoOpenTimer = null;
        // fe1653: same guard as the constructor path — never reopen
        // a chat the visitor opened and closed inside the delay.
        if (!this.isOpen && !this.widgetOpenedOnce) this.toggle({ focusInput: false });
      }, delayMs);
    }
  }

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }
}
