/**
 * Proactive flows rules engine (Tidio-Flows-class triggers, consent-safe).
 *
 * Pure, deterministic decision layer: given a tenant's rules and a coarse
 * visitor context it decides whether ONE proactive prompt may show, and
 * why not when it may not. It collects nothing, sends nothing and stores
 * nothing — the widget keeps owning signal collection (behavior.ts, with
 * its DNT/GPC/opt-out handling) and the channel adapters
 * (channel-adapters.ts) own delivery. This module is the shared policy
 * both sides evaluate, so a trigger can never fire on a surface whose
 * consent state would have suppressed it on another.
 *
 * Consent model (stricter than the legacy opt-out widget default):
 * - Default `consentMode: 'explicit'`: behavior-based triggers
 *   (exit-intent, time-on-page, cart-abandon) fire only on an explicit
 *   'granted' consent state. 'unknown' and 'not_denied' suppress.
 * - `consentMode: 'opt_out'` exists for tenants whose jurisdiction /
 *   banner flow is opt-out based; it still suppresses on 'denied'.
 * - Do Not Track and Global Privacy Control suppress in BOTH modes and
 *   win over a site/config 'granted' flag, matching behavior.ts.
 * - Outbound channels (WhatsApp/Instagram) are never covered by web
 *   consent: channel-adapters.ts requires its own explicit per-channel
 *   opt-in before any send, dry-run or real.
 *
 * Vertical safety: rules are generic across every canonical vertical
 * (tenant-grounding Vertical), and validation rejects cross-vertical
 * leakage — a cart-abandon rule or shipping/returns copy on a clinic,
 * SaaS trial/demo copy on a store, menu/reservation copy off a
 * restaurant, and so on. The default packs below only ever offer
 * questions that vertical's agent can actually answer, and never
 * promise a discount/outcome the tenant has not verified.
 */

export const PROACTIVE_VERTICALS = [
  'pet', 'beauty', 'home', 'saas', 'restaurant', 'clinic',
  'real-estate', 'education', 'services', 'ecommerce', 'generic',
] as const;
export type ProactiveVertical = (typeof PROACTIVE_VERTICALS)[number];

/** Verticals whose visitors can put something in a cart / order. */
export const ORDERING_VERTICALS: readonly ProactiveVertical[] = [
  'pet', 'beauty', 'home', 'ecommerce', 'restaurant',
];
/** Verticals whose visitors book an appointment/reservation/viewing. */
export const BOOKING_VERTICALS: readonly ProactiveVertical[] = [
  'clinic', 'services', 'restaurant', 'real-estate', 'education',
];

export type ProactiveTriggerKind = 'exit_intent' | 'time_on_page' | 'cart_abandon';
export type ProactivePageType = 'home' | 'product' | 'cart' | 'checkout' | 'pricing' | 'other';
export type ProactiveConsentState = 'granted' | 'not_denied' | 'denied' | 'unknown';
export type ProactiveConsentMode = 'explicit' | 'opt_out';
export type ProactiveChannel = 'web' | 'whatsapp' | 'instagram';

export interface ProactiveRule {
  id: string;
  trigger: ProactiveTriggerKind;
  /** Verticals this rule may fire for; 'all' = every vertical (validated). */
  verticals: ProactiveVertical[] | 'all';
  enabled?: boolean;
  /** Page types the rule may fire on; omitted = any. */
  pageTypes?: ProactivePageType[];
  /** time_on_page: minimum VISIBLE time on the page. Default 45s. */
  minTimeOnPageMs?: number;
  /** exit_intent: minimum visible dwell before exit counts. Default 8s. */
  minDwellMs?: number;
  /** cart_abandon: cart must be idle (no cart activity) this long. Default 90s. */
  cartIdleMs?: number;
  /** Higher wins when several rules match. Defaults per trigger below. */
  priority?: number;
  /** Minimum gap after any proactive prompt in this session. Default 10m. */
  cooldownMs?: number;
  /** Hard cap per tab session across all rules. Default 1. */
  maxPerSession?: number;
  /** Prompt copy. Only {businessName} may be interpolated. */
  message: string;
  /** Answerable starter questions shown with the prompt (max 3). */
  options?: string[];
  /**
   * True only when the tenant has verified the incentive the copy claims
   * (discount, free shipping, …). Unverified incentive copy is rejected
   * by validation — proactive prompts never invent an offer.
   */
  incentiveVerified?: boolean;
}

export interface ProactiveContext {
  vertical: ProactiveVertical;
  pageType: ProactivePageType;
  consent: ProactiveConsentState;
  consentMode?: ProactiveConsentMode;
  doNotTrack?: boolean;
  globalPrivacyControl?: boolean;
  /** Visitor already opened/engaged the widget — never interrupt. */
  engaged?: boolean;
  /** Visitor dismissed a proactive prompt this session. */
  dismissed?: boolean;
  /** Prompts already shown this tab session. */
  shownCount?: number;
  /** Epoch ms of the last prompt shown, if any. */
  lastShownAt?: number | null;
  /** Epoch ms now (injectable for tests). */
  now?: number;
  /** Visible time on the current page (hidden-tab time excluded). */
  timeOnPageMs?: number;
  /** Exit-intent signal observed (mouse to chrome / back gesture). */
  exitIntent?: boolean;
  cart?: {
    itemCount: number;
    /** Ms since last cart activity (add/remove/quantity). */
    idleMs: number;
    /** Order completed — an abandoned-cart prompt after purchase is spam. */
    purchased?: boolean;
  } | null;
  businessName?: string;
}

export type ProactiveSuppressReason =
  | 'consent_denied'
  | 'consent_not_granted'
  | 'browser_opt_out'
  | 'engaged'
  | 'dismissed'
  | 'session_cap'
  | 'cooldown'
  | 'no_rule_matched'
  | 'invalid_rules';

export interface ProactiveDecision {
  action: 'show' | 'suppress';
  trigger?: ProactiveTriggerKind;
  ruleId?: string;
  channel: 'web';
  prompt?: { message: string; options: string[] };
  /** Why suppressed (or, on show, the single 'matched' marker). */
  reasons: (ProactiveSuppressReason | 'matched')[];
  /** Rule ids that were invalid and therefore never evaluated. */
  invalidRuleIds?: string[];
}

const DEFAULT_PRIORITY: Record<ProactiveTriggerKind, number> = {
  cart_abandon: 30,
  exit_intent: 20,
  time_on_page: 10,
};
const DEFAULT_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_MAX_PER_SESSION = 1;

/** Copy that only makes sense for some verticals — leakage guard. */
const VERTICAL_COPY_GUARDS: { pattern: RegExp; allowed: (v: ProactiveVertical) => boolean; label: string }[] = [
  {
    pattern: /\b(shipping|delivery|returns?|exchange|add to cart|your cart|checkout)\b/i,
    allowed: (v) => ORDERING_VERTICALS.includes(v),
    label: 'ordering copy',
  },
  {
    pattern: /\b(free trial|start free|book a demo|pricing plans?|per seat)\b/i,
    allowed: (v) => v === 'saas',
    label: 'SaaS funnel copy',
  },
  {
    pattern: /\b(menu|book a table|reservation)\b/i,
    allowed: (v) => v === 'restaurant',
    label: 'restaurant copy',
  },
  {
    pattern: /\b(viewings?|listings?)\b/i,
    allowed: (v) => v === 'real-estate',
    label: 'real-estate copy',
  },
  {
    pattern: /\b(courses?|admission|tuition|counselling|counseling)\b/i,
    allowed: (v) => v === 'education',
    label: 'education copy',
  },
  {
    pattern: /\b(appointment)\b/i,
    allowed: (v) => BOOKING_VERTICALS.includes(v) && v !== 'restaurant' && v !== 'real-estate' && v !== 'education',
    label: 'appointment copy',
  },
];

/** Incentive claims that need tenant verification before they may show. */
const INCENTIVE_RE = /(\d+\s*%\s*off|discount|free shipping|free gift|coupon|promo code|limited[- ]time|offer ends|sale ends)/i;

export interface ProactiveRuleValidation {
  ok: boolean;
  errors: string[];
}

/**
 * Validate one rule in isolation. A rule that fails validation is never
 * evaluated (fail-closed): a misconfigured tenant rule must not leak
 * another vertical's flow or an invented offer to a visitor.
 */
export function validateProactiveRule(rule: ProactiveRule): ProactiveRuleValidation {
  const errors: string[] = [];
  if (!rule || typeof rule !== 'object') return { ok: false, errors: ['rule is not an object'] };
  if (!rule.id || typeof rule.id !== 'string') errors.push('id is required');
  if (!['exit_intent', 'time_on_page', 'cart_abandon'].includes(rule.trigger)) {
    errors.push(`unknown trigger: ${String(rule.trigger)}`);
  }
  const verticals = rule.verticals === 'all' ? [...PROACTIVE_VERTICALS] : rule.verticals;
  if (!Array.isArray(verticals) || verticals.length === 0) {
    errors.push('verticals must be a non-empty list or "all"');
  } else {
    for (const v of verticals) {
      if (!PROACTIVE_VERTICALS.includes(v)) errors.push(`unknown vertical: ${String(v)}`);
    }
  }
  const knownVerticals = (Array.isArray(verticals) ? verticals : [])
    .filter((v): v is ProactiveVertical => PROACTIVE_VERTICALS.includes(v as ProactiveVertical));

  if (rule.trigger === 'cart_abandon') {
    const nonOrdering = knownVerticals.filter((v) => !ORDERING_VERTICALS.includes(v));
    if (nonOrdering.length > 0) {
      errors.push(`cart_abandon cannot fire for non-ordering verticals: ${nonOrdering.join(', ')}`);
    }
  }
  for (const [field, value] of [
    ['minTimeOnPageMs', rule.minTimeOnPageMs],
    ['minDwellMs', rule.minDwellMs],
    ['cartIdleMs', rule.cartIdleMs],
    ['cooldownMs', rule.cooldownMs],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      errors.push(`${field} must be a non-negative number`);
    }
  }
  if (rule.maxPerSession !== undefined
    && (!Number.isInteger(rule.maxPerSession) || rule.maxPerSession < 1 || rule.maxPerSession > 3)) {
    errors.push('maxPerSession must be an integer between 1 and 3');
  }
  const message = typeof rule.message === 'string' ? rule.message.trim() : '';
  if (!message) errors.push('message is required');
  if (message.length > 240) errors.push('message exceeds 240 characters');
  const options = rule.options ?? [];
  if (!Array.isArray(options) || options.length > 3
    || options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 80)) {
    errors.push('options must be at most 3 non-empty strings of 80 characters');
  }
  const copy = [message, ...options].join(' ');
  for (const guard of VERTICAL_COPY_GUARDS) {
    if (guard.pattern.test(copy)) {
      const leaking = knownVerticals.filter((v) => !guard.allowed(v));
      if (leaking.length > 0) {
        errors.push(`${guard.label} would leak to verticals: ${leaking.join(', ')}`);
      }
    }
  }
  if (INCENTIVE_RE.test(copy) && rule.incentiveVerified !== true) {
    errors.push('incentive copy requires incentiveVerified: true (tenant-verified offer)');
  }
  // Only {businessName} interpolation is supported; anything else would
  // render a raw placeholder (or worse, smuggle visitor data) to the page.
  for (const match of copy.matchAll(/\{([a-zA-Z]+)\}/g)) {
    if (match[1] !== 'businessName') errors.push(`unsupported placeholder: {${match[1]}}`);
  }
  return { ok: errors.length === 0, errors };
}

function ruleMatches(rule: ProactiveRule, ctx: ProactiveContext): boolean {
  if (rule.enabled === false) return false;
  const verticals = rule.verticals === 'all' ? PROACTIVE_VERTICALS : rule.verticals;
  if (!verticals.includes(ctx.vertical)) return false;
  if (rule.pageTypes && rule.pageTypes.length > 0 && !rule.pageTypes.includes(ctx.pageType)) {
    return false;
  }
  switch (rule.trigger) {
    case 'exit_intent':
      return ctx.exitIntent === true
        && (ctx.timeOnPageMs ?? 0) >= (rule.minDwellMs ?? 8_000);
    case 'time_on_page':
      return (ctx.timeOnPageMs ?? 0) >= (rule.minTimeOnPageMs ?? 45_000);
    case 'cart_abandon': {
      const cart = ctx.cart;
      return !!cart && cart.itemCount > 0 && cart.purchased !== true
        && cart.idleMs >= (rule.cartIdleMs ?? 90_000);
    }
    default:
      return false;
  }
}

/**
 * Evaluate rules against a visitor context. Consent and interruption
 * guards run before any rule matching, so no rule configuration can
 * override them. At most one prompt is ever returned.
 */
export function evaluateProactiveFlows(
  rules: ProactiveRule[],
  ctx: ProactiveContext,
): ProactiveDecision {
  const suppress = (
    reasons: ProactiveSuppressReason[],
    invalidRuleIds?: string[],
  ): ProactiveDecision => ({
    action: 'suppress', channel: 'web', reasons,
    ...(invalidRuleIds && invalidRuleIds.length ? { invalidRuleIds } : {}),
  });

  if (ctx.doNotTrack || ctx.globalPrivacyControl) return suppress(['browser_opt_out']);
  if (ctx.consent === 'denied') return suppress(['consent_denied']);
  const mode = ctx.consentMode ?? 'explicit';
  if (mode === 'explicit' && ctx.consent !== 'granted') {
    return suppress(['consent_not_granted']);
  }
  if (ctx.engaged) return suppress(['engaged']);
  if (ctx.dismissed) return suppress(['dismissed']);

  const valid: ProactiveRule[] = [];
  const invalidRuleIds: string[] = [];
  for (const rule of rules ?? []) {
    if (validateProactiveRule(rule).ok) valid.push(rule);
    else invalidRuleIds.push(rule?.id ?? '(missing id)');
  }
  if (valid.length === 0) {
    return suppress([invalidRuleIds.length ? 'invalid_rules' : 'no_rule_matched'], invalidRuleIds);
  }

  const shownCount = ctx.shownCount ?? 0;
  const sessionCap = Math.min(...valid.map((r) => r.maxPerSession ?? DEFAULT_MAX_PER_SESSION));
  if (shownCount >= sessionCap) return suppress(['session_cap'], invalidRuleIds);

  const now = ctx.now ?? Date.now();
  const matched = valid
    .filter((rule) => ruleMatches(rule, ctx))
    .sort((a, b) =>
      ((b.priority ?? DEFAULT_PRIORITY[b.trigger]) - (a.priority ?? DEFAULT_PRIORITY[a.trigger]))
      || a.id.localeCompare(b.id));
  if (matched.length === 0) return suppress(['no_rule_matched'], invalidRuleIds);

  const winner = matched[0];
  const cooldownMs = winner.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  if (ctx.lastShownAt != null && now - ctx.lastShownAt < cooldownMs) {
    return suppress(['cooldown'], invalidRuleIds);
  }

  const businessName = (ctx.businessName ?? '').trim().slice(0, 60);
  const render = (text: string) => text
    .replace(/\{businessName\}/g, businessName || 'us')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    action: 'show',
    trigger: winner.trigger,
    ruleId: winner.id,
    channel: 'web',
    prompt: {
      message: render(winner.message),
      options: (winner.options ?? []).map(render),
    },
    reasons: ['matched'],
    ...(invalidRuleIds.length ? { invalidRuleIds } : {}),
  };
}

/** Answerable starter questions per vertical (mirrors VERTICAL_STARTERS). */
const VERTICAL_OPTIONS: Record<ProactiveVertical, string[]> = {
  pet: ['Check a price', 'Size help', 'Shipping & delivery'],
  beauty: ['Check a price', 'Shade & skin help', 'Shipping & delivery'],
  home: ['Check a price', 'Delivery & assembly', 'Dimensions & materials'],
  saas: ['View Pricing', 'See Features', 'Book a Demo'],
  restaurant: ['View the menu', 'Make a reservation', 'Opening hours'],
  clinic: ['Book an appointment', 'View services', 'Check pricing'],
  'real-estate': ['View listings', 'Schedule a viewing', 'Rentals & prices'],
  education: ['View courses', 'Book counselling', 'Fees & admission'],
  services: ['Book an appointment', 'View services', 'Get a quote'],
  ecommerce: ['Check a price', 'Best sellers', 'Shipping & delivery'],
  generic: ['What do you offer?', 'Check Pricing', 'Opening Hours'],
};

/**
 * Default rule pack for a vertical. Ordering verticals get all three
 * triggers; booking/service verticals get exit-intent + time-on-page
 * with booking-appropriate copy and NO cart rule; generic gets neutral
 * copy only. Every pack validates clean against validateProactiveRule.
 */
export function defaultProactiveRules(vertical: ProactiveVertical): ProactiveRule[] {
  const options = VERTICAL_OPTIONS[vertical];
  const rules: ProactiveRule[] = [
    {
      id: `${vertical}-exit-intent`,
      trigger: 'exit_intent',
      verticals: [vertical],
      minDwellMs: 8_000,
      message: 'Before you go — can I answer anything quickly?',
      options,
    },
    {
      id: `${vertical}-time-on-page`,
      trigger: 'time_on_page',
      verticals: [vertical],
      minTimeOnPageMs: vertical === 'saas' ? 60_000 : 45_000,
      ...(vertical === 'saas' ? { pageTypes: ['pricing', 'home', 'other'] as ProactivePageType[] } : {}),
      message: 'Need a hand? Tell me what you are looking for and I will point you to the right option.',
      options,
    },
  ];
  if (ORDERING_VERTICALS.includes(vertical)) {
    rules.push({
      id: `${vertical}-cart-abandon`,
      trigger: 'cart_abandon',
      verticals: [vertical],
      cartIdleMs: 90_000,
      pageTypes: ['cart', 'checkout', 'product', 'other'],
      message: vertical === 'restaurant'
        ? 'Questions before you finish your order? I can help with delivery or opening hours.'
        : 'Questions before you finish? I can help with delivery, returns or payment.',
      options: vertical === 'restaurant'
        ? ['How long does delivery take?', 'Opening hours']
        : ['How long does delivery take?', 'What is the return policy?'],
    });
  }
  return rules;
}
