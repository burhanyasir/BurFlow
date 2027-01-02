/**
 * Visitor behavior signals + proactive-help triggers for the widget.
 *
 * Privacy rules (enforced here and again on the server):
 * - Coarse funnel signals only: pathname (never query/hash, and
 *   credential/identity-shaped path segments — reset/magic-link/checkout
 *   tokens, UUIDs, emails — redacted to `:redacted`, see
 *   sanitizeBehaviorPath), page type,
 *   dwell/scroll buckets, a per-session sequence number + client timestamp
 *   (so the journey can be ordered), and a traffic-source bucket derived
 *   locally from the referrer's domain category / an allowlisted
 *   utm_source value. The full referrer URL, raw utm values and every
 *   other query parameter never leave the page. No form values, page
 *   titles, device fingerprints, keystrokes, mouse trails or replay.
 * - The session key is a random per-tab value in sessionStorage; it is not
 *   derived from the device and the server stores only a one-way hash.
 * - Consent-granted-only (privacy decision 2026-12-30): nothing is
 *   recorded or sent until the visitor has explicitly granted consent
 *   — embed config data-consent="granted" or the site flipping
 *   `window.BurFlowConsent = 'granted'` (banner acceptance). No signal
 *   at all ('not_denied'), Do Not Track, Global Privacy Control
 *   (`navigator.globalPrivacyControl`), a site-set denied flag, or
 *   data-behavior="off" all mean no collection and no behavior-based
 *   proactive prompts. A grant later in the page load starts
 *   collection from that moment — nothing before it is measured.
 * - Hard caps: at most 30 events per tab session, page views de-duplicated
 *   per path, proactive help at most once per tab session.
 */

import { readOkJson } from './ok-json';

export type BehaviorEventType =
  | 'page_view'
  | 'page_exit'
  | 'product_view'
  | 'cart_view'
  | 'add_to_cart'
  | 'checkout_view'
  | 'hesitation'
  | 'exit_intent'
  | 'proactive_shown'
  | 'proactive_clicked'
  | 'proactive_dismissed'
  | 'widget_open'
  | 'message_sent';

export type BehaviorPageType = 'home' | 'product' | 'cart' | 'checkout' | 'pricing' | 'other';
export type ProactiveTrigger = 'hesitation' | 'exit_intent';
/**
 * Proactive playbook variant. 'a' is the control copy; 'b' is a
 * benefit-led alternative asking the same answerable questions. One
 * variant is assigned per tab session (see assignProactiveVariant) so a
 * visitor never sees both, and only the letter is reported.
 */
export type ProactiveVariant = 'a' | 'b';

/**
 * Traffic-source bucket. Named buckets come from an allowlist only; any
 * other campaign tag collapses to 'campaign' and any other referrer to a
 * coarse category, so no raw utm value or referrer URL is ever sent.
 */
export type BehaviorSource =
  | 'direct'
  | 'google'
  | 'bing'
  | 'duckduckgo'
  | 'facebook'
  | 'instagram'
  | 'tiktok'
  | 'youtube'
  | 'x'
  | 'linkedin'
  | 'whatsapp'
  | 'email'
  | 'newsletter'
  | 'search'
  | 'social'
  | 'campaign'
  | 'referral';

export interface BehaviorEvent {
  type: BehaviorEventType;
  path: string;
  pageType: BehaviorPageType;
  trigger?: ProactiveTrigger;
  /** Playbook variant; attached to proactive_* events only. */
  variant?: ProactiveVariant;
  dwellMs?: number;
  scrollDepthPct?: number;
  /** Source bucket; attached to page_view events only. */
  source?: BehaviorSource;
  /** Monotonic per-tab-session sequence number, stamped by emit(). */
  seq?: number;
  /** Client epoch-ms timestamp, stamped by emit(). */
  ts?: number;
}

export const BEHAVIOR_SOURCES: BehaviorSource[] = [
  'direct', 'google', 'bing', 'duckduckgo', 'facebook', 'instagram',
  'tiktok', 'youtube', 'x', 'linkedin', 'whatsapp', 'email', 'newsletter',
  'search', 'social', 'campaign', 'referral',
];

const UTM_SOURCE_ALLOWLIST: Record<string, BehaviorSource> = {
  google: 'google',
  bing: 'bing',
  duckduckgo: 'duckduckgo',
  facebook: 'facebook',
  fb: 'facebook',
  instagram: 'instagram',
  ig: 'instagram',
  tiktok: 'tiktok',
  youtube: 'youtube',
  yt: 'youtube',
  x: 'x',
  twitter: 'x',
  linkedin: 'linkedin',
  whatsapp: 'whatsapp',
  email: 'email',
  newsletter: 'newsletter',
};

/** Known referrer hosts (suffix match) mapped to a named/category bucket. */
const REFERRER_HOSTS: [string, BehaviorSource][] = [
  ['google.', 'google'],
  ['bing.com', 'bing'],
  ['duckduckgo.com', 'duckduckgo'],
  ['facebook.com', 'facebook'],
  ['instagram.com', 'instagram'],
  ['tiktok.com', 'tiktok'],
  ['youtube.com', 'youtube'],
  ['youtu.be', 'youtube'],
  ['twitter.com', 'x'],
  ['x.com', 'x'],
  ['linkedin.com', 'linkedin'],
  ['whatsapp.com', 'whatsapp'],
  ['search.yahoo.', 'search'],
  ['ecosia.org', 'search'],
  ['search.brave.com', 'search'],
  ['yandex.', 'search'],
  ['baidu.com', 'search'],
  ['pinterest.', 'social'],
  ['reddit.com', 'social'],
  ['snapchat.com', 'social'],
  ['threads.net', 'social'],
];

/**
 * Derive the source bucket locally. An allowlisted utm_source wins; an
 * unlisted one becomes 'campaign' (the raw value is dropped). Otherwise
 * the referrer hostname is categorized — never sent — and a missing or
 * same-site referrer is 'direct'.
 */
export function behaviorSourceBucket(
  referrer: string,
  search: string,
  currentHost?: string,
): BehaviorSource {
  try {
    const utm = new URLSearchParams(search || '').get('utm_source');
    if (utm) {
      return UTM_SOURCE_ALLOWLIST[utm.trim().toLowerCase()] || 'campaign';
    }
  } catch {
    /* malformed query — fall through to referrer */
  }
  if (!referrer) return 'direct';
  let host = '';
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  if (!host || (currentHost && host === currentHost.toLowerCase())) return 'direct';
  for (const [suffix, bucket] of REFERRER_HOSTS) {
    // 'google.' matches a whole DNS label (any TLD); 'bing.com' matches the
    // host or a subdomain. Substring matching would let lookalike hosts in.
    const matches = suffix.endsWith('.')
      ? host.startsWith(suffix) || host.includes(`.${suffix}`)
      : host === suffix || host.endsWith(`.${suffix}`);
    if (matches) return bucket;
  }
  return 'referral';
}

export interface ProactivePrompt {
  trigger: ProactiveTrigger;
  pageType: BehaviorPageType;
  variant: ProactiveVariant;
  message: string;
  options: string[];
}

/**
 * Deterministic 50/50 variant assignment from an opaque seed (tenant +
 * ephemeral session key). FNV-1a hash, no device data involved: the same
 * tab session always lands in the same variant across page loads, and
 * nothing about the visitor influences the split.
 */
export function assignProactiveVariant(seed: string): ProactiveVariant {
  let hash = 0x811c9dc5;
  const text = seed || '';
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2 === 0 ? 'a' : 'b';
}

export type ConsentState = 'granted' | 'not_denied' | 'denied';

export function classifyBehaviorPath(pathname: string): BehaviorPageType {
  // location.pathname percent-encodes non-ASCII slugs (Arabic cart /
  // checkout), so decode before matching; malformed escapes keep raw.
  let decoded = pathname || '/';
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw */ }
  // NFC so a decomposed zamówienie matches the composed slug list.
  const p = decoded.normalize('NFC').toLowerCase();
  if (p === '/' || p === '') return 'home';
  // Localized slugs for the European/RTL stores BurFlow targets:
  // an English-only list emitted no cart/checkout/product signal
  // for a store in its own language, so its dashboard funnel read
  // zero. Segment-bounded, so /warenkorb-tipps is not a cart.
  // Server twin: saas-api visitor-behavior classifyPageType.
  if (/(^|\/)(checkout|check-out|kasse|commande|afrekenen|finalizar-compra|cassa|zamowienie|zamówienie|إتمام-الشراء)(\/|$)/.test(p)) return 'checkout';
  if (/(^|\/)(cart|basket|bag|warenkorb|panier|winkelwagen|winkelmand|carrito|carrello|carrinho|koszyk|السلة)(\/|$)/.test(p)) return 'cart';
  if (/(^|\/)(pricing|plans?|preise|tarifs|prijzen|precios|prezzi|precos|preços|cennik)(\/|$)/.test(p)) return 'pricing';
  if (/(^|\/)(products?|item|shop|store|collections?|produkte?|produits?|productos?|prodott[oi]|produtos?|منتج)(\/|$)/.test(p)) return 'product';
  return 'other';
}

/**
 * Redact credential/identity-shaped path segments before a path is
 * sent or stored (fe2232). Query/hash were already stripped, but
 * tenant sites put secrets IN the path — /reset-password/<token>,
 * /magic/<jwt>, /checkout/<uuid>, /account/<email>/orders — and the
 * raw pathname shipped that live token to BurFlow's server and into
 * the owner's dashboard journey. Ordinary slugs are the page-from/to
 * the owner reads, so they pass untouched: hyphenated word slugs
 * (dog-cooling-vest-australia, summer-sale-2026, vest-2-pack) never
 * match. A segment is redacted only when it is an email, a UUID, a
 * JWT, a long hex string, or a long mixed letter+digit token with no
 * word structure.
 */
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
  // own numerals, and the emitted form now keeps Unicode letters.
  if (/\p{Nd}{7,}/u.test(part)) return true;
  return part.length >= 24
    && /\p{L}/u.test(part) && /\p{Nd}/u.test(part)
    && (part.match(/-/g) || []).length <= 2
    && !/^[\p{L}\p{M}]+(-[\p{L}\p{M}]+)+(-\p{Nd}+)?$/u.test(part);
}

/**
 * Strip parameter syntax from one decoded path segment (fe0232),
 * or return null when the segment must be redacted whole. A
 * credential that IS the segment was already caught (fe2232), but
 * a credential carried as a parameter VALUE inside a segment
 * bypassed every whole-segment shape check: matrix params
 * (/account;jsessionid=<hex>), key=value (/reset/token=<hex>),
 * encoded query/fragment delimiters (/vest%3Ftoken%3D<hex>,
 * /magic%23access_token%3D<jwt>) and separator-prefixed tokens
 * (/reset/token:<hex>, /reset%2F<hex>) were emitted verbatim.
 * Query/fragment/matrix tails are parameters, never page identity,
 * so everything from the first ? # ; or & is dropped; a bare
 * key=value tail drops its value; any credential-shaped sub-run
 * behind any separator, an email, or a sensitive key with a short
 * value (token:abc123) redacts the segment. Mirrored in the
 * ingest twin sanitizePath — keep both in step.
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
 * One canonical emitted/stored form for a slug segment (fe0432),
 * mirrored in the ingest twin sanitizePath — keep both in step.
 * The widget used to emit the raw percent-encoded segment while
 * ingest decoded it and dashed every non-ASCII character, so an
 * Arabic cart stored as /----- : unreadable in the dashboard and
 * colliding with every other Arabic page of the same length.
 * Both twins now converge on the decoded Unicode slug: NFC (so
 * composed/decomposed accents from different platforms are one
 * page), letters/marks/numbers in any script kept, ZWNJ/ZWJ kept
 * (ordinary orthography in Persian/Urdu/Indic slugs), everything
 * else — spaces, controls, bidi overrides that could spoof the
 * dashboard reading — dashed. Segment capped at 80 code points,
 * path at 200, same as ingest storage.
 */
function canonicalSlugSegment(bare: string): string {
  const cleaned = bare.normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\-._~!$&'()*+,;=:@\u200C\u200D]/gu, '-');
  return Array.from(cleaned).slice(0, 80).join('');
}

export function sanitizeBehaviorPath(pathname: string): string {
  const path = pathname || '/';
  const joined = path.split('/').map((segment) => {
    if (!segment) return segment;
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep raw */ }
    const bare = stripSegmentParameters(decoded);
    if (bare === null) return ':redacted';
    return canonicalSlugSegment(bare);
  }).join('/');
  return Array.from(joined).slice(0, 200).join('') || '/';
}

/** Contextual, honest help copy — questions the agent can actually answer. */
export function proactivePromptFor(
  trigger: ProactiveTrigger,
  pageType: BehaviorPageType,
  variant: ProactiveVariant = 'a',
): ProactivePrompt {
  // Variant B leads with the concrete benefit of asking now; the options
  // stay the same answerable questions, so the test measures copy, not
  // a different offer. Neither variant promises a discount or outcome.
  if (variant === 'b') {
    if (pageType === 'cart' || pageType === 'checkout') {
      return {
        trigger, pageType, variant,
        message: 'Quick check before you pay — delivery timing, returns and payment, answered in seconds.',
        options: ['How long does delivery take?', 'What is the return policy?'],
      };
    }
    if (pageType === 'product') {
      return {
        trigger, pageType, variant,
        message: 'Comparing options? Get the key details on this one — price, sizes and delivery — without digging.',
        options: ['Tell me about this product', 'How long does delivery take?'],
      };
    }
    if (pageType === 'pricing') {
      return {
        trigger, pageType, variant,
        message: 'See exactly what each plan includes side by side, so you only pay for what you will use.',
        options: ['Compare plans and pricing', 'Which plan is right for me?'],
      };
    }
    return {
      trigger, pageType, variant,
      message: 'Tell me what you are after and I will point you straight to the right option.',
      options: ['What do you offer?', 'How does pricing work?'],
    };
  }
  if (pageType === 'cart' || pageType === 'checkout') {
    return {
      trigger, pageType, variant,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — any question about delivery, returns or payment?'
          : 'Questions before checkout? I can help with delivery, returns or payment.',
      options: ['How long does delivery take?', 'What is the return policy?'],
    };
  }
  if (pageType === 'product') {
    return {
      trigger, pageType, variant,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — want a quick answer about this product?'
          : 'Need a hand with this product? Ask about options, price or delivery.',
      options: ['Tell me about this product', 'How long does delivery take?'],
    };
  }
  if (pageType === 'pricing') {
    return {
      trigger, pageType, variant,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — want help picking the right plan?'
          : 'Not sure which plan fits? I can compare them for you.',
      options: ['Compare plans and pricing', 'Which plan is right for me?'],
    };
  }
  return {
    trigger, pageType, variant,
    message:
      trigger === 'exit_intent'
        ? 'Before you go — can I answer anything quickly?'
        : 'Can I help you find what you are looking for?',
    options: ['What do you offer?', 'How does pricing work?'],
  };
}

export interface BehaviorTrackerOptions {
  apiUrl: string;
  tenantId?: string;
  /** Returns the current widget token (may arrive after mount). */
  getToken: () => string | undefined;
  /** Explicit consent from embed config, if the site provided one. */
  consent?: 'granted' | 'denied';
  behaviorEnabled?: boolean;
  proactiveEnabled?: boolean;
  /** True once the visitor has opened / engaged with the widget. */
  isEngaged: () => boolean;
  onProactive: (prompt: ProactivePrompt) => void;
  /** Injectable for tests. */
  now?: () => number;
  hesitationMs?: number;
}

const MAX_EVENTS = 30;
/**
 * Server ingest contract (saas-api visitor-behavior
 * MAX_EVENTS_PER_BATCH): a batch over 20 is rejected whole with
 * 400. The queue cap above is 30, so a queue that built up while
 * the widget token was still in flight must be sent in chunks of
 * at most this many — one oversized POST lost every queued
 * page_view / add_to_cart in it.
 */
const MAX_EVENTS_PER_BATCH = 20;
/** Transient ingest failures (network, 429, 5xx, stale token) are
 *  retried on a later flush — the server dedupes replays by
 *  session+type+seq, so a retry can never double-count. Bounded
 *  so a permanently failing endpoint cannot poison the queue and
 *  block fresh events behind the MAX_EVENTS cap. */
const MAX_FLUSH_FAILURES = 3;
/** Hard bound on one ingest POST. A cold-wake socket can hang
 *  without ever answering (no 502 yet): without a timeout the
 *  await never settles, the `flushing` latch stays set, and
 *  every later flush only sets flushAgain — the session's
 *  page_view / add_to_cart signals never reach the dashboard.
 *  Aborting takes the existing transient-requeue path below;
 *  the server dedupes the replay by session+type+seq. */
const FLUSH_TIMEOUT_MS = 15_000;
const DEFAULT_HESITATION_MS = 25_000;

/**
 * Browser-level opt-out signals. Do Not Track was honoured, but
 * Global Privacy Control (navigator.globalPrivacyControl === true —
 * Firefox / DuckDuckGo / Brave and extensions; several US state laws
 * require honouring it as an opt-out of tracking/sale/sharing) was
 * never read, so a visitor who explicitly opted out in their browser
 * still had journey signals recorded and sent. Both are static for
 * the page load and win over a site/config 'granted' flag, exactly
 * like DNT already did.
 */
export function browserOptedOut(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as any;
  return nav.doNotTrack === '1' || nav.globalPrivacyControl === true;
}

function storageGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    /* private mode etc. — in-memory caps still apply */
  }
}

/**
 * The session key joins a visitor's whole journey server-side, so mint
 * it from the CSPRNG (same pattern as chat-ui generateSessionId):
 * Math.random + timestamp was guessable enough to inject bought /
 * add-to-cart signals into another visitor's journey. Falls back to a
 * longer Math.random string only where WebCrypto is unavailable.
 */
export function generateBehaviorSessionKey(): string {
  const cryptoObj: any = (globalThis as any).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `s_${cryptoObj.randomUUID()}`;
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return `s_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
}

export class BehaviorTracker {
  private opts: BehaviorTrackerOptions;
  private queue: BehaviorEvent[] = [];
  private sentCount = 0;
  private seenPageViews = new Set<string>();
  private started = false;
  /**
   * Start of the current VISIBLE dwell segment, or null while the
   * tab is hidden / has never been viewed (dash0253). Dwell and
   * hesitation measure visible time only: a page opened in a
   * background tab must not report its background life as time
   * stayed, nor fire a proactive prompt nobody saw.
   */
  private dwellStartedAt: number | null = null;
  private hesitationFiredForPage = false;
  private currentPath = '';
  private maxScrollPct = 0;
  private hesitationTimer: ReturnType<typeof setTimeout> | null = null;
  private routeTimer: ReturnType<typeof setInterval> | null = null;
  private consentTimer: ReturnType<typeof setInterval> | null = null;
  private proactiveFired = false;
  private exitFired = false;
  private pageExitSent = false;
  private sessionKey: string;
  private cartLinkAttempted = false;
  private flushScheduled = false;
  private flushing = false;
  private flushAgain = false;
  private flushFailures = 0;
  private seq = 0;
  private source: BehaviorSource | null = null;
  /** Playbook variant for this tab session, fixed at construction. */
  readonly proactiveVariant: ProactiveVariant;
  private lastProactiveVariant: ProactiveVariant | null = null;

  constructor(opts: BehaviorTrackerOptions) {
    this.opts = opts;
    const key = `burflow_behavior_session_${opts.tenantId || 'site'}`;
    this.sessionKey = storageGet(key) || '';
    if (!this.sessionKey) {
      this.sessionKey = generateBehaviorSessionKey();
      storageSet(key, this.sessionKey);
    }
    this.proactiveFired = storageGet(this.proactiveKey()) === '1';
    // Sequence survives page loads within the tab so the whole journey
    // stays ordered server-side even when batches arrive out of order.
    const storedSeq = Number(storageGet(this.seqKey()));
    if (Number.isFinite(storedSeq) && storedSeq > 0) this.seq = Math.floor(storedSeq);
    // Session key persists in sessionStorage, so re-deriving the variant
    // on every page load keeps the same session in the same variant.
    this.proactiveVariant = assignProactiveVariant(`${opts.tenantId || 'site'}:${this.sessionKey}`);
  }

  private proactiveKey(): string {
    return `burflow_proactive_shown_${this.opts.tenantId || 'site'}`;
  }

  private seqKey(): string {
    return `burflow_behavior_seq_${this.opts.tenantId || 'site'}`;
  }

  private sourceKey(): string {
    return `burflow_behavior_source_${this.opts.tenantId || 'site'}`;
  }

  /**
   * Source bucket for this tab session, derived once from the landing
   * page's referrer/utm and reused on later pages (whose referrer would
   * just be the previous page on the same site). Only the bucket — never
   * the referrer URL or raw utm value — is kept or sent.
   */
  private sessionSource(): BehaviorSource {
    if (this.source) return this.source;
    const stored = storageGet(this.sourceKey()) as BehaviorSource | null;
    if (stored && BEHAVIOR_SOURCES.includes(stored)) {
      this.source = stored;
      return stored;
    }
    this.source = behaviorSourceBucket(
      document.referrer || '',
      window.location.search || '',
      window.location.hostname,
    );
    storageSet(this.sourceKey(), this.source);
    return this.source;
  }

  consentState(): ConsentState {
    if (this.opts.behaviorEnabled === false) return 'denied';
    if (this.opts.consent === 'denied') return 'denied';
    if (browserOptedOut()) return 'denied';
    const siteFlag = (window as any).BurFlowConsent;
    if (siteFlag === 'denied') return 'denied';
    if (this.opts.consent === 'granted' || siteFlag === 'granted') return 'granted';
    return 'not_denied';
  }

  private allowed(): boolean {
    // Consent-granted-only: 'not_denied' (no signal yet) collects
    // nothing, exactly like 'denied'. Only an explicit grant —
    // embed config or the site's BurFlowConsent flag — allows
    // recording/sending.
    return typeof window !== 'undefined' && this.consentState() === 'granted';
  }

  /**
   * A grant may still arrive via the site's consent flag: the
   * banner pattern where BurFlowConsent starts unset or 'denied'
   * and flips to 'granted' when the visitor accepts. Static
   * denials (behavior off, config consent denied, Do Not Track /
   * Global Privacy Control) never flip, so they never wait — a
   * banner acceptance must not start tracking a visitor whose
   * browser says opt out.
   */
  private consentMayGrant(): boolean {
    if (this.opts.behaviorEnabled === false) return false;
    if (this.opts.consent === 'denied') return false;
    if (browserOptedOut()) return false;
    return true;
  }

  start(): void {
    if (this.started || this.consentTimer) return;
    if (!this.allowed()) {
      // Nothing is measured before an explicit grant — no listeners,
      // no dwell clock, no page marked seen. But a banner acceptance later
      // in this page load must start tracking from the page the
      // visitor is then on: returning early here left the whole
      // load with no page_view/product/cart/dwell/journey even
      // after consent, so the owner funnel read zero visits for a
      // consenting visitor (only a later widget_open could emit,
      // with no page_view before it). Poll the flag cheaply, like
      // the SPA route poll below; stop() cancels the wait.
      if (typeof window !== 'undefined' && this.consentMayGrant()) {
        this.consentTimer = setInterval(() => {
          if (!this.allowed()) return;
          if (this.consentTimer) clearInterval(this.consentTimer);
          this.consentTimer = null;
          this.start();
        }, 1000);
      }
      return;
    }
    this.started = true;
    this.enterPage();
    document.addEventListener('click', this.onClick, { capture: true, passive: true });
    document.addEventListener('mouseleave', this.onMouseLeave);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);
    window.addEventListener('popstate', this.onRouteChange);
    window.addEventListener('scroll', this.onScroll, { passive: true });
    // SPA route changes without history patching: cheap pathname poll.
    this.routeTimer = setInterval(this.onRouteChange, 2000);
  }

  stop(): void {
    // Cancel a pending consent wait too: a tracker stopped (widget
    // unmounted) while the banner was still denied must not start
    // itself when the visitor later accepts.
    if (this.consentTimer) clearInterval(this.consentTimer);
    this.consentTimer = null;
    if (!this.started) return;
    this.started = false;
    document.removeEventListener('click', this.onClick, { capture: true } as any);
    document.removeEventListener('mouseleave', this.onMouseLeave);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    window.removeEventListener('popstate', this.onRouteChange);
    window.removeEventListener('scroll', this.onScroll);
    if (this.routeTimer) clearInterval(this.routeTimer);
    if (this.hesitationTimer) clearTimeout(this.hesitationTimer);
    this.routeTimer = null;
    this.hesitationTimer = null;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private isVisible(): boolean {
    // document.hidden, matching chat-ui's poll gating.
    return typeof document === 'undefined' || !document.hidden;
  }

  /** Visible dwell so far in this segment; 0 if never viewed. */
  private visibleDwellMs(): number {
    return this.dwellStartedAt === null
      ? 0
      : Math.max(0, this.now() - this.dwellStartedAt);
  }

  private enterPage(): void {
    this.currentPath = window.location.pathname || '/';
    // Background-open tab / route change while hidden: the dwell
    // clock starts when the page is actually seen, not at load.
    this.dwellStartedAt = this.isVisible() ? this.now() : null;
    this.hesitationFiredForPage = false;
    this.maxScrollPct = 0;
    this.pageExitSent = false;
    const pageType = classifyBehaviorPath(this.currentPath);
    if (!this.seenPageViews.has(this.currentPath)) {
      this.seenPageViews.add(this.currentPath);
      this.emit({ type: 'page_view', path: this.currentPath, pageType, source: this.sessionSource() });
      if (pageType === 'product') this.emit({ type: 'product_view', path: this.currentPath, pageType });
      if (pageType === 'cart') this.emit({ type: 'cart_view', path: this.currentPath, pageType });
      if (pageType === 'checkout') this.emit({ type: 'checkout_view', path: this.currentPath, pageType });
    }
    // Cart/checkout on a Shopify storefront: link the cart to this
    // visitor session so the eventual order can be attributed
    // (bought signal). Shopify-global gated so non-Shopify stores
    // never get a stray /cart/update.js request.
    if ((pageType === 'cart' || pageType === 'checkout') && (window as any).Shopify) {
      this.linkCartSession();
    }
    this.armHesitation(pageType);
  }

  private armHesitation(pageType: BehaviorPageType): void {
    if (this.hesitationTimer) clearTimeout(this.hesitationTimer);
    this.hesitationTimer = null;
    // Hesitation only matters where a buying decision happens.
    if (!['product', 'cart', 'checkout', 'pricing'].includes(pageType)) return;
    if (this.hesitationFiredForPage) return;
    // Never arm into a hidden tab (dash0253): the prompt would
    // count as shown unseen. onVisibilityChange re-arms when the
    // page is actually viewed, so the delay measures visible time.
    if (!this.isVisible()) return;
    const delay = this.opts.hesitationMs ?? DEFAULT_HESITATION_MS;
    this.hesitationTimer = setTimeout(() => {
      if (!this.started) return;
      // Hidden between arming and firing: stay silent; the
      // visible transition re-arms for the remaining look.
      if (!this.isVisible()) return;
      this.hesitationFiredForPage = true;
      if (this.opts.isEngaged()) return;
      this.emit({
        type: 'hesitation',
        path: this.currentPath,
        pageType,
        dwellMs: this.visibleDwellMs(),
        scrollDepthPct: this.maxScrollPct,
      });
      this.maybeProactive('hesitation', pageType);
    }, delay);
  }

  /**
   * Close out the current page with its dwell + scroll depth. Fires once
   * per page entry: on SPA route change, on tab hide, and on pagehide.
   * If the tab becomes visible again, a fresh dwell segment starts so a
   * later hide/exit is recorded too.
   */
  private exitPage(): void {
    if (!this.started || this.pageExitSent || !this.currentPath) return;
    this.pageExitSent = true;
    this.emit({
      type: 'page_exit',
      path: this.currentPath,
      pageType: classifyBehaviorPath(this.currentPath),
      dwellMs: this.visibleDwellMs(),
      scrollDepthPct: this.maxScrollPct,
    });
    this.dwellStartedAt = null;
  }

  private onPageHide = (): void => {
    this.exitPage();
    // Start the keepalive fetch synchronously; the page may be gone
    // before the scheduled microtask flush runs.
    void this.flush();
  };

  private onPageShow = (event: PageTransitionEvent): void => {
    // Restored from the back/forward cache after pagehide: start a fresh
    // dwell segment so the eventual real exit is still measured.
    if (event.persisted && this.pageExitSent) {
      this.pageExitSent = false;
      this.dwellStartedAt = this.isVisible() ? this.now() : null;
      if (this.currentPath) {
        this.armHesitation(classifyBehaviorPath(this.currentPath));
      }
    }
  };

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.exitPage();
      void this.flush();
    } else if (document.visibilityState === 'visible'
      && (this.pageExitSent || this.dwellStartedAt === null)) {
      // First actual view of a background-open tab, or return
      // after a hide: start a fresh visible dwell segment and
      // arm hesitation from here (dash0253).
      this.pageExitSent = false;
      this.dwellStartedAt = this.now();
      if (this.currentPath) {
        this.armHesitation(classifyBehaviorPath(this.currentPath));
      }
    }
  };

  private onRouteChange = (): void => {
    if (!this.started) return;
    if ((window.location.pathname || '/') !== this.currentPath) {
      this.exitPage();
      this.enterPage();
    }
  };

  private onScroll = (): void => {
    try {
      const doc = document.documentElement;
      const total = Math.max(1, doc.scrollHeight - window.innerHeight);
      const pct = Math.round((window.scrollY / total) * 100);
      if (pct > this.maxScrollPct) this.maxScrollPct = Math.max(0, Math.min(100, pct));
    } catch {
      /* ignore */
    }
  };

  private onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const el = target?.closest?.('button, a, [role="button"], input[type="submit"]') as HTMLElement | null;
    if (!el) return;
    // Never read form values; only the control's own label / hooks, and
    // only to recognize an add-to-cart action. The label is not sent.
    // textContent alone misses real store controls: an
    // <input type="submit" value="Add to cart"> carries its label in
    // `value`, Shopify product forms POST to /cart/add (button
    // name="add", label often an icon or another language), and many
    // themes hook data-add-to-cart. All three are the control's own
    // markup, read locally and never sent.
    const label = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('value') || ''} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
    const formAction = el.closest?.('form')?.getAttribute('action') || '';
    const href = el.getAttribute('href') || '';
    const isCartAddTarget = /(^|\/)cart\/add(\/|\?|#|$)/.test(formAction)
      || /(^|\/)cart\/add(\/|\?|#|$)/.test(href);
    // Localized add/buy-now verb phrases for the European/RTL
    // stores BurFlow targets — English-only matching recorded no
    // add_to_cart there, so the dashboard cart row read zero.
    // Verb forms only: a view-cart label ("Warenkorb ansehen",
    // "Voir le panier", "عرض السلة") must never count as an add.
    // Arabic diacritics are stripped so اشترِ الآن matches.
    const labelText = label.replace(/[\u064B-\u0652]/g, '');
    if (
      /add[\s_-]*to[\s_-]*(cart|bag|basket)|buy[\s_-]*now/.test(labelText)
      || /in den warenkorb|zum warenkorb hinzuf|jetzt kaufen|in winkelwagen|in winkelmand|voeg toe aan winkelwagen|nu kopen|ajouter au panier|acheter maintenant|a[ñn]adir al carrito|comprar ahora|aggiungi al carrello|acquista ora|adicionar ao carrinho|comprar agora|dodaj do koszyka|kup teraz|أضف إلى السلة|اضف الى السلة|اشتر الآن|کارٹ میں شامل کریں|ابھی خریدیں/.test(labelText)
      || el.hasAttribute('data-add-to-cart')
      || isCartAddTarget
    ) {
      const pageType = classifyBehaviorPath(this.currentPath);
      this.emit({ type: 'add_to_cart', path: this.currentPath, pageType });
      // A /cart/add form/link is a Shopify storefront signal: stamp
      // the cart attribute now, while the cart is being created, so
      // the order that follows carries burflow_session into the
      // order feed (shopify-order-bridge reads note_attributes).
      if (isCartAddTarget) this.linkCartSession();
    }
  };

  /**
   * Bought attribution writer (groupE jan2). The dashboard connect
   * copy and the Shopify order bridge both assume a `burflow_session`
   * cart attribute, but nothing ever wrote it — linkedOrders could
   * only ever read zero. Consent-granted only (same gate as every
   * signal), same-origin Shopify cart API, fire-and-forget, once
   * per tab session per session key. The value is the same opaque
   * random session key already sent with behavior events; the
   * server stores only its tenant-scoped hash. Failure is silent:
   * attribution is best-effort and must never break shopping.
   */
  private linkCartSession(): void {
    if (!this.allowed() || this.cartLinkAttempted) return;
    const flagKey = `burflow_cart_attr_${this.opts.tenantId || 'site'}`;
    if (storageGet(flagKey) === this.sessionKey) return;
    this.cartLinkAttempted = true;
    try {
      fetch('/cart/update.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        keepalive: true,
        body: JSON.stringify({ attributes: { burflow_session: this.sessionKey } }),
      }).then((res) => {
        if (res && res.ok) storageSet(flagKey, this.sessionKey);
      }).catch(() => { /* best-effort */ });
    } catch { /* best-effort */ }
  }

  private onMouseLeave = (event: MouseEvent): void => {
    if (this.exitFired || event.clientY > 0) return;
    this.exitFired = true;
    const pageType = classifyBehaviorPath(this.currentPath);
    this.emit({
      type: 'exit_intent',
      path: this.currentPath,
      pageType,
      dwellMs: this.visibleDwellMs(),
      scrollDepthPct: this.maxScrollPct,
    });
    this.maybeProactive('exit_intent', pageType);
  };

  private maybeProactive(trigger: ProactiveTrigger, pageType: BehaviorPageType): void {
    if (this.opts.proactiveEnabled === false) return;
    if (this.proactiveFired || this.opts.isEngaged() || !this.allowed()) return;
    this.proactiveFired = true;
    storageSet(this.proactiveKey(), '1');
    this.lastProactiveVariant = this.proactiveVariant;
    this.emit({
      type: 'proactive_shown', path: this.currentPath, pageType, trigger,
      variant: this.proactiveVariant,
    });
    this.opts.onProactive(proactivePromptFor(trigger, pageType, this.proactiveVariant));
  }

  /**
   * Engagement funnel steps, once per tab session each so the server can
   * count in-order page_view -> widget_open -> message_sent sessions.
   * No message content or identity is attached.
   */
  recordWidgetOpen(): void {
    this.recordEngagementOnce('widget_open');
  }

  recordMessageSent(): void {
    this.recordEngagementOnce('message_sent');
  }

  private recordEngagementOnce(type: 'widget_open' | 'message_sent'): void {
    const key = `burflow_behavior_${type}_${this.opts.tenantId || 'site'}`;
    if (storageGet(key) === '1') return;
    const path = this.currentPath || window.location.pathname || '/';
    // Spend the once-flag only on an event that actually emitted:
    // chat still works while behavior consent is denied or the
    // 30-event cap is full, and emit() drops the event in both
    // states — flagging first lost widget_open/message_sent for
    // the whole tab session even after consent was granted or a
    // fresh page load reset the cap, so the owner funnel read
    // "Opened the chat 0" for a visitor who demonstrably chatted.
    if (this.emit({ type, path, pageType: classifyBehaviorPath(path) })) {
      storageSet(key, '1');
    }
  }

  /** Called by the widget UI when the visitor acts on the prompt. */
  recordProactiveOutcome(outcome: 'clicked' | 'dismissed', trigger: ProactiveTrigger): void {
    this.emit({
      type: outcome === 'clicked' ? 'proactive_clicked' : 'proactive_dismissed',
      path: this.currentPath || window.location.pathname || '/',
      pageType: classifyBehaviorPath(this.currentPath || '/'),
      trigger,
      variant: this.lastProactiveVariant || this.proactiveVariant,
    });
  }

  /**
   * Consent withdrawn: drop events recorded under the earlier grant
   * but not yet sent, so a later re-grant cannot flush signals the
   * visitor has since revoked. A chunk already in flight cannot be
   * unsent; emit()/flush() gates stop everything after it.
   */
  dropQueuedEvents(): void {
    this.queue = [];
    this.flushAgain = false;
  }

  /** True when the event was queued; false when consent/cap dropped it. */
  emit(event: BehaviorEvent): boolean {
    if (!this.allowed()) return false;
    if (this.sentCount + this.queue.length >= MAX_EVENTS) return false;
    this.seq += 1;
    storageSet(this.seqKey(), String(this.seq));
    // Single emit boundary: every event type (page/product/cart/
    // checkout/exit/proactive/engagement) carries the redacted path,
    // whichever caller built it from location.pathname.
    this.queue.push({ ...event, path: sanitizeBehaviorPath(event.path), seq: this.seq, ts: this.now() });
    this.scheduleFlush();
    return true;
  }

  /**
   * Batch same-tick events (e.g. page_view + product_view) into one request
   * and never preempt the widget's own config fetch in the fetch queue.
   */
  scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      void this.flush();
    });
  }

  /**
   * Send queued events once a widget token is available, in
   * server-legal chunks (see MAX_EVENTS_PER_BATCH). A transient
   * failure (network throw, 429, 5xx — backend cold wake — or a
   * stale token's 401/403, which the chat token refresh replaces)
   * requeues the unsent events for the next flush trigger (next
   * event, token arrival, pagehide): the server dedupes replays
   * by session+type+seq, so retrying can never double-count a
   * visit or an add-to-cart. Retries are bounded
   * (MAX_FLUSH_FAILURES) and never loop on a timer, so a dead
   * endpoint cannot burden the page or poison the queue. A
   * permanent 4xx drops that chunk only.
   */
  async flush(): Promise<void> {
    if (this.queue.length === 0 || !this.allowed()) return;
    if (!this.opts.getToken()) return; // token exchange in flight; flush() retries
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const token = this.opts.getToken();
        if (!token) return;
        const events = this.queue.splice(0, MAX_EVENTS_PER_BATCH);
        let status = 0;
        const controller = typeof AbortController !== 'undefined'
          ? new AbortController()
          : undefined;
        const timer = controller
          ? setTimeout(() => controller.abort(), FLUSH_TIMEOUT_MS)
          : undefined;
        try {
          const res = await fetch(`${this.opts.apiUrl}/api/widget/behavior`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-widget-token': token },
            body: JSON.stringify({
              consent: this.consentState(),
              sessionKey: this.sessionKey,
              events,
            }),
            keepalive: true,
            signal: controller?.signal,
          });
          status = res?.status || 0;
          // fe1832: sent only on the ingest endpoint's JSON answer
          // (202 {recorded}) — an ok proxy HTML/empty body recorded
          // nothing, so the chunk requeues as transient (bounded,
          // server dedupes replays) instead of being dropped.
          if (res?.ok && (await readOkJson(res)).kind === 'json') {
            this.sentCount += events.length;
            this.flushFailures = 0;
            continue;
          }
          if (res?.ok) status = 0;
        } catch {
          status = 0; // network throw / flush timeout: transient, same handling below
        } finally {
          if (timer) clearTimeout(timer);
        }
        const transient = status === 0 || status === 401 || status === 403
          || status === 429 || status >= 500;
        if (transient && this.flushFailures < MAX_FLUSH_FAILURES) {
          this.flushFailures += 1;
          this.queue.unshift(...events);
          return; // wait for the next flush trigger; never spin
        }
        // Permanent rejection (or retries exhausted): drop this
        // chunk, keep sending any later chunks.
        this.flushFailures = 0;
      }
    } finally {
      this.flushing = false;
      if (this.flushAgain) {
        this.flushAgain = false;
        if (this.queue.length > 0) void this.flush();
      }
    }
  }
}
