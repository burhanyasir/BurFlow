/**
 * Visitor behavior signals + proactive-help triggers for the widget.
 *
 * Privacy rules (enforced here and again on the server):
 * - Coarse funnel signals only: pathname (never query/hash), page type,
 *   dwell/scroll buckets. No form values, page titles, referrers, device
 *   fingerprints, keystrokes, mouse trails or replay of any kind.
 * - The session key is a random per-tab value in sessionStorage; it is not
 *   derived from the device and the server stores only a one-way hash.
 * - Opt-out is honored before anything is recorded or sent: Do Not Track,
 *   a site-set denied flag (`window.BurFlowConsent = 'denied'` or
 *   data-consent="denied"), or data-behavior="off" disables collection and
 *   behavior-based proactive prompts entirely.
 * - Hard caps: at most 30 events per tab session, page views de-duplicated
 *   per path, proactive help at most once per tab session.
 */

export type BehaviorEventType =
  | 'page_view'
  | 'product_view'
  | 'cart_view'
  | 'add_to_cart'
  | 'checkout_view'
  | 'hesitation'
  | 'exit_intent'
  | 'proactive_shown'
  | 'proactive_clicked'
  | 'proactive_dismissed';

export type BehaviorPageType = 'home' | 'product' | 'cart' | 'checkout' | 'pricing' | 'other';
export type ProactiveTrigger = 'hesitation' | 'exit_intent';

export interface BehaviorEvent {
  type: BehaviorEventType;
  path: string;
  pageType: BehaviorPageType;
  trigger?: ProactiveTrigger;
  dwellMs?: number;
  scrollDepthPct?: number;
}

export interface ProactivePrompt {
  trigger: ProactiveTrigger;
  pageType: BehaviorPageType;
  message: string;
  options: string[];
}

export type ConsentState = 'granted' | 'not_denied' | 'denied';

export function classifyBehaviorPath(pathname: string): BehaviorPageType {
  const p = (pathname || '/').toLowerCase();
  if (p === '/' || p === '') return 'home';
  if (/(^|\/)(checkout|check-out)(\/|$)/.test(p)) return 'checkout';
  if (/(^|\/)(cart|basket|bag)(\/|$)/.test(p)) return 'cart';
  if (/(^|\/)(pricing|plans?)(\/|$)/.test(p)) return 'pricing';
  if (/(^|\/)(products?|item|shop|store|collections?)(\/|$)/.test(p)) return 'product';
  return 'other';
}

/** Contextual, honest help copy — questions the agent can actually answer. */
export function proactivePromptFor(
  trigger: ProactiveTrigger,
  pageType: BehaviorPageType,
): ProactivePrompt {
  if (pageType === 'cart' || pageType === 'checkout') {
    return {
      trigger,
      pageType,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — any question about delivery, returns or payment?'
          : 'Questions before checkout? I can help with delivery, returns or payment.',
      options: ['How long does delivery take?', 'What is the return policy?'],
    };
  }
  if (pageType === 'product') {
    return {
      trigger,
      pageType,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — want a quick answer about this product?'
          : 'Need a hand with this product? Ask about options, price or delivery.',
      options: ['Tell me about this product', 'How long does delivery take?'],
    };
  }
  if (pageType === 'pricing') {
    return {
      trigger,
      pageType,
      message:
        trigger === 'exit_intent'
          ? 'Before you go — want help picking the right plan?'
          : 'Not sure which plan fits? I can compare them for you.',
      options: ['Compare plans and pricing', 'Which plan is right for me?'],
    };
  }
  return {
    trigger,
    pageType,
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
const DEFAULT_HESITATION_MS = 25_000;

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

export class BehaviorTracker {
  private opts: BehaviorTrackerOptions;
  private queue: BehaviorEvent[] = [];
  private sentCount = 0;
  private seenPageViews = new Set<string>();
  private started = false;
  private pageEnteredAt = 0;
  private currentPath = '';
  private maxScrollPct = 0;
  private hesitationTimer: ReturnType<typeof setTimeout> | null = null;
  private routeTimer: ReturnType<typeof setInterval> | null = null;
  private proactiveFired = false;
  private exitFired = false;
  private sessionKey: string;
  private flushScheduled = false;

  constructor(opts: BehaviorTrackerOptions) {
    this.opts = opts;
    const key = `burflow_behavior_session_${opts.tenantId || 'site'}`;
    this.sessionKey = storageGet(key) || '';
    if (!this.sessionKey) {
      this.sessionKey = `s_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
      storageSet(key, this.sessionKey);
    }
    this.proactiveFired = storageGet(this.proactiveKey()) === '1';
  }

  private proactiveKey(): string {
    return `burflow_proactive_shown_${this.opts.tenantId || 'site'}`;
  }

  consentState(): ConsentState {
    if (this.opts.behaviorEnabled === false) return 'denied';
    if (this.opts.consent === 'denied') return 'denied';
    if (typeof navigator !== 'undefined' && (navigator as any).doNotTrack === '1') {
      return 'denied';
    }
    const siteFlag = (window as any).BurFlowConsent;
    if (siteFlag === 'denied') return 'denied';
    if (this.opts.consent === 'granted' || siteFlag === 'granted') return 'granted';
    return 'not_denied';
  }

  private allowed(): boolean {
    return typeof window !== 'undefined' && this.consentState() !== 'denied';
  }

  start(): void {
    if (this.started || !this.allowed()) return;
    this.started = true;
    this.enterPage();
    document.addEventListener('click', this.onClick, { capture: true, passive: true });
    document.addEventListener('mouseleave', this.onMouseLeave);
    window.addEventListener('popstate', this.onRouteChange);
    window.addEventListener('scroll', this.onScroll, { passive: true });
    // SPA route changes without history patching: cheap pathname poll.
    this.routeTimer = setInterval(this.onRouteChange, 2000);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    document.removeEventListener('click', this.onClick, { capture: true } as any);
    document.removeEventListener('mouseleave', this.onMouseLeave);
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

  private enterPage(): void {
    this.currentPath = window.location.pathname || '/';
    this.pageEnteredAt = this.now();
    this.maxScrollPct = 0;
    const pageType = classifyBehaviorPath(this.currentPath);
    if (!this.seenPageViews.has(this.currentPath)) {
      this.seenPageViews.add(this.currentPath);
      this.emit({ type: 'page_view', path: this.currentPath, pageType });
      if (pageType === 'product') this.emit({ type: 'product_view', path: this.currentPath, pageType });
      if (pageType === 'cart') this.emit({ type: 'cart_view', path: this.currentPath, pageType });
      if (pageType === 'checkout') this.emit({ type: 'checkout_view', path: this.currentPath, pageType });
    }
    this.armHesitation(pageType);
  }

  private armHesitation(pageType: BehaviorPageType): void {
    if (this.hesitationTimer) clearTimeout(this.hesitationTimer);
    // Hesitation only matters where a buying decision happens.
    if (!['product', 'cart', 'checkout', 'pricing'].includes(pageType)) return;
    const delay = this.opts.hesitationMs ?? DEFAULT_HESITATION_MS;
    this.hesitationTimer = setTimeout(() => {
      if (!this.started || this.opts.isEngaged()) return;
      this.emit({
        type: 'hesitation',
        path: this.currentPath,
        pageType,
        dwellMs: this.now() - this.pageEnteredAt,
        scrollDepthPct: this.maxScrollPct,
      });
      this.maybeProactive('hesitation', pageType);
    }, delay);
  }

  private onRouteChange = (): void => {
    if (!this.started) return;
    if ((window.location.pathname || '/') !== this.currentPath) this.enterPage();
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
    const label = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
    if (/add[\s_-]*to[\s_-]*(cart|bag|basket)|buy[\s_-]*now/.test(label)) {
      const pageType = classifyBehaviorPath(this.currentPath);
      this.emit({ type: 'add_to_cart', path: this.currentPath, pageType });
    }
  };

  private onMouseLeave = (event: MouseEvent): void => {
    if (this.exitFired || event.clientY > 0) return;
    this.exitFired = true;
    const pageType = classifyBehaviorPath(this.currentPath);
    this.emit({
      type: 'exit_intent',
      path: this.currentPath,
      pageType,
      dwellMs: this.now() - this.pageEnteredAt,
      scrollDepthPct: this.maxScrollPct,
    });
    this.maybeProactive('exit_intent', pageType);
  };

  private maybeProactive(trigger: ProactiveTrigger, pageType: BehaviorPageType): void {
    if (this.opts.proactiveEnabled === false) return;
    if (this.proactiveFired || this.opts.isEngaged() || !this.allowed()) return;
    this.proactiveFired = true;
    storageSet(this.proactiveKey(), '1');
    this.emit({ type: 'proactive_shown', path: this.currentPath, pageType, trigger });
    this.opts.onProactive(proactivePromptFor(trigger, pageType));
  }

  /** Called by the widget UI when the visitor acts on the prompt. */
  recordProactiveOutcome(outcome: 'clicked' | 'dismissed', trigger: ProactiveTrigger): void {
    this.emit({
      type: outcome === 'clicked' ? 'proactive_clicked' : 'proactive_dismissed',
      path: this.currentPath || window.location.pathname || '/',
      pageType: classifyBehaviorPath(this.currentPath || '/'),
      trigger,
    });
  }

  emit(event: BehaviorEvent): void {
    if (!this.allowed()) return;
    if (this.sentCount + this.queue.length >= MAX_EVENTS) return;
    this.queue.push(event);
    this.scheduleFlush();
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

  /** Send queued events once a widget token is available. */
  async flush(): Promise<void> {
    if (this.queue.length === 0 || !this.allowed()) return;
    const token = this.opts.getToken();
    if (!token) return; // token exchange still in flight; flush() retries
    const events = this.queue.splice(0, this.queue.length);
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
      });
      if (res?.ok) {
        this.sentCount += events.length;
      }
      // On failure the events are dropped, never retried in a loop:
      // behavior signals are best-effort and must not burden the page.
    } catch {
      /* best-effort */
    }
  }
}
