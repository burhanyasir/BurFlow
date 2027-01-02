// Typed-plan shadow wiring (Phase 2 shadow, spec §3 + §5.6).
//
// The typed path (candidate supply -> planner -> validate ->
// execute -> render -> canonical verify via runGuardedTypedTurn)
// runs BESIDE the legacy chat path and is only measured:
//
// - Mode comes from the ONE reader (resolveTypedPlanMode):
//   BURFLOW_TYPED_PLAN_MODE=off|shadow|live, default off, an
//   unrecognised value is off. off = this module is not invoked
//   at all by the caller (zero behaviour/latency change).
// - shadow = the legacy answer is returned unchanged by the
//   caller; this module never returns an answer, only a diff
//   log record. It never throws and is bounded by a timeout, so
//   a typed-path failure can never fail or stall the turn.
// - live is NOT cut over in this slice: mode=live is treated as
//   shadow with an explicit liveCutoverDeferred log flag
//   (fail-safe). Live cutover is the Phase 4 canary, gated on
//   shadow measurement + per-tenant override (see below).
// - Per-tenant override (Phase 4 prep): the caller may supply
//   tenantOverride (the `value` column, migration 031, on the
//   tenant_feature_flag_overrides row flag_key='typed_plan_mode',
//   read by readTypedPlanModeOverride[Async] in saas-core).
//   Precedence tenant > env > default(off); the log records
//   modeSource. Tenant mode=live fail-safes to shadow exactly
//   like env live — the override selects off/shadow effectively
//   until the canary gate lifts liveCutoverDeferred.
// - Planner: no LLM planner exists yet. Shadow uses the §3.6
//   deterministic code-only planner below (candidate binding by
//   title tokens, visitor-stated quantity only). It emits IDs,
//   never prices. An LLM planner can be injected later through
//   the same seam; its failure falls back to this planner.
// - Supply: real tenant records only (caller loads them, e.g.
//   getTypedRecords regrouping tenant_catalogue incl. legacy
//   product/service rows + typed plan/policy/booking rows),
//   capability-gated by buildCandidateSupply. No KB chunk text
//   is a fact source.
// - Logs carry amounts/classification/result kinds only — never
//   the visitor message, never the legacy text, never a visitor
//   span verbatim. Non-answer segments quoting a span that
//   contains money or a link have the quote stripped before
//   render (phase-3 known gap): the canonical verifier would
//   otherwise handoff the whole reply over the visitor's own
//   words. Phase 4 should move that rule into the renderer.

import {
  buildCandidateSupply,
  contentTokensOf,
  executePlan,
  renderExecution,
  resolveTypedPlanModeWithSource,
  runGuardedTypedTurn,
  uncoveredContentTokens,
  validateTypedPlan,
  type CapabilityResponseFacet,
  type ExecutorOutput,
  type PlanSpan,
  type PlanSubrequest,
  type PlanValidation,
  type RenderedReply,
  type TypedPlan,
  type TypedPlanMode,
  type TypedPlanModeSource,
  type TypedRecord,
  type VerifierIncident,
} from '@conversation-engine/saas-core';
import type { CapabilityConfig } from '@conversation-engine/core-types';

export const TYPED_SHADOW_TIMEOUT_MS = 1500;

export type TypedShadowClassification =
  | 'match' | 'legacy-wrong' | 'new-wrong' | 'both-wrong'
  | 'unclassified';

export interface MoneyAmount {
  cents: number;
  /** ISO 4217 when the symbol/code proves it, else null. */
  currency: string | null;
}

export interface TypedShadowResult {
  /** Mode the reader resolved (before live->shadow fail-safe). */
  requestedMode: TypedPlanMode;
  /** Which level supplied the mode: tenant override, env, default. */
  modeSource: TypedPlanModeSource;
  /** Mode actually executed. */
  effectiveMode: 'off' | 'shadow';
  liveCutoverDeferred: boolean;
  ran: boolean;
  classification: TypedShadowClassification | null;
  logRecord: Record<string, unknown> | null;
}

export interface TypedShadowInput {
  message: string;
  legacyAnswer: string;
  tenantId: string;
  capability: CapabilityConfig;
  /** Real tenant records, or a loader for them. */
  records: TypedRecord[] | (() => Promise<TypedRecord[]> | TypedRecord[]);
  env?: Record<string, string | undefined>;
  /** Per-tenant override value (migration 031); wins over env. */
  tenantOverride?: string | null;
  /** Test/override hook; defaults to the one mode reader. */
  mode?: TypedPlanMode;
  timeoutMs?: number;
  log?: (record: Record<string, unknown>) => void;
  /** Future LLM planner injection; failure falls back to the
   *  deterministic planner (§3.6). */
  planner?: () => Promise<unknown> | unknown;
  now?: string;
}

// ─── Deterministic code-only planner (§3.6 fallback) ─────────────

const TITLE_STOP = new Set([
  'the', 'a', 'an', 'for', 'with', 'and', 'of', 'pack', 'single',
  'default', 'variant', 'size',
]);

// Closed intent vocabulary for the deterministic planner. These
// words only choose an intent/topic to bind against records; no
// fact is ever stated from them (executor + ledger decide).
const POLICY_TOPIC_WORDS: Array<[string, PlanSubrequest['policyTopic']]> = [
  ['shipping', 'shipping'], ['delivery', 'shipping'],
  ['deliver', 'shipping'], ['dispatch', 'shipping'],
  ['returns', 'returns'], ['return', 'returns'],
  ['refund', 'refund'], ['exchange', 'exchange'],
  ['warranty', 'warranty'], ['contact', 'contact'],
  ['email', 'contact'], ['phone', 'contact'],
  ['hours', 'hours'], ['opening', 'hours'],
  ['payment', 'payment'], ['privacy', 'privacy'],
];
const PLAN_PRICING_WORDS = new Set([
  'pricing', 'plans', 'plan', 'subscription', 'trial',
]);
const ROMAN_URDU_WORDS = new Set([
  'kitna', 'kitne', 'kitni', 'chahiye', 'aur', 'hoga', 'hogi',
  'hai', 'hain', 'ka', 'ki', 'ke', 'mujhe', 'batao', 'konsi',
  'dete', 'dikhta', 'dein', 'bata',
]);
// Phase 4 listing/feature kind-binding vocabulary. These words
// only choose a kind set to bind; every fact still comes from
// records through executor + ledger.
//
// Feature asks split in two classes (Group A root cause,
// 2027-01-02): a GENERIC feature ask ("what features?") may be
// answered from plan features when no feature records exist
// yet, but a SPECIFIC visitor-signal facet (page journey,
// dwell, add-to-cart, bought) is only stated by feature
// records — substituting plan features presented a partial
// as the answer, and a facet phrasing without one of the old
// closed words ("kis page se kis page gaya aur kitni dair
// ruka") declined while the cart/bought phrasing passed.
// Signal facets are therefore concept groups: two distinct
// groups in one message are a feature ask whatever language
// carries them; one group alone ("buy a vest") is commerce.
const GENERIC_FEATURE_WORDS = new Set(['features', 'feature']);
const SIGNAL_FACET_GROUPS: Array<ReadonlySet<string>> = [
  // visitor / tracking subject
  new Set(['visitor', 'visitors', 'tracking', 'track', 'tracks',
    'analytics', 'dashboard', 'journey', 'journeys']),
  // page movement
  new Set(['page', 'pages']),
  // dwell / time on page (EN + Roman Urdu)
  new Set(['dwell', 'dair', 'ruka', 'rukta', 'rukti', 'thehra']),
  // cart action
  new Set(['cart', 'add-to-cart']),
  // purchase outcome
  new Set(['bought', 'buy', 'purchase', 'purchases', 'khareeda',
    'kharida']),
];
function signalFacetCount(wordSet: Set<string>): number {
  return SIGNAL_FACET_GROUPS.filter(
    (group) => [...group].some((w) => wordSet.has(w))).length;
}
// Words that name the signal facet on their own, with no second
// group needed ("visitor journey dikhta hai?").
const STRONG_SIGNAL_WORDS = new Set([
  'visitor', 'visitors', 'tracking', 'analytics', 'journey',
  'journeys', 'dwell', 'dashboard',
]);
// Superlative selection vocabulary (intent 'compare'): the
// executor selects over record prices, free included. Closed
// EN + Roman Urdu direction words only — no fact is stated
// from them.
const CHEAPEST_WORDS = new Set([
  'cheapest', 'lowest', 'sasta', 'sasti', 'saste',
]);
const MOST_EXPENSIVE_WORDS = new Set([
  'costliest', 'priciest', 'mehnga', 'mehngi', 'mehnge',
]);
const SERVICE_LISTING_WORDS = new Set([
  'services', 'service', 'treatments', 'treatment', 'courses',
  'course', 'menu', 'dishes',
]);
const PRODUCT_LISTING_WORDS = new Set([
  'products', 'product', 'listings', 'listing',
]);
const GENERIC_LISTING_WORDS = new Set([
  'offer', 'offers', 'offerings', 'list',
]);

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};

interface MsgToken { start: number; end: number; lower: string }

function messageTokens(message: string): MsgToken[] {
  const tokens: MsgToken[] = [];
  for (const m of message.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)) {
    tokens.push({
      start: m.index, end: m.index + m[0].length,
      lower: m[0].toLowerCase(),
    });
  }
  return tokens;
}

function stem(token: string): string {
  return token.length > 3 && token.endsWith('s')
    ? token.slice(0, -1) : token;
}

function titleTokens(title: string): string[] {
  return [...new Set(
    title.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter((t) => t.length >= 2 && !TITLE_STOP.has(t))
      .map(stem),
  )];
}

function quantityOf(token: MsgToken | undefined): number | null {
  if (!token) return null;
  if (/^\d+$/.test(token.lower)) {
    const n = Number(token.lower);
    return n >= 1 && n <= 1000 ? n : null;
  }
  return NUMBER_WORDS[token.lower] ?? null;
}

interface PlannedMatch {
  /** Strongest record first; tied records ride along (jan2). */
  record: TypedRecord;
  records: TypedRecord[];
  spanStart: number;
  spanEnd: number;
  quantity: number | null;
  hits: number;
}

// Closed commerce-intent vocabulary: these words choose/cover an
// intent, they state no fact. A buy/total/price ask must cover
// its intent words in the bound span, or the executor appends a
// handoff segment for the visitor's own "order kaise karoon".
const INTENT_COVER_WORDS = new Set([
  'buy', 'order', 'purchase', 'checkout', 'khareedna', 'kharidna',
  'khareed', 'kharid', 'mangwana', 'lena', 'want', 'chahiye',
  'chahiyein', 'total', 'price', 'kitna', 'kitne', 'kitni',
  'hoga', 'hogi', 'batao', 'bata', 'kya', 'how', 'much', 'what',
  'kaise', 'karoon', 'karun', 'karna', 'mujhe', 'please', 'pls',
]);
// Filler may sit between an intent word and the bound span
// ("mat ka total", "buy the vest") but is never absorbed alone,
// so a conjunction between basket lines stays outside both spans.
const COVER_FILLER_WORDS = new Set([
  'the', 'a', 'an', 'and', 'aur', 'ka', 'ki', 'ke', 'hai',
  'hain', 'to', 'for', 'i', 'me', 'do', 'is', 'it', 'of',
]);

/**
 * Bind candidate records named in the message. Binding rule is
 * the proven catalogue-live one (spec §3.4): head noun named, or
 * at least two distinctive title tokens — a lone modifier never
 * binds. Span covers the matched title tokens plus an adjacent
 * preceding visitor-stated quantity token.
 */
function matchRecords(
  message: string, tokens: MsgToken[], records: TypedRecord[],
): PlannedMatch[] {
  const byStem = new Map<string, MsgToken[]>();
  for (const t of tokens) {
    const key = stem(t.lower);
    byStem.set(key, [...(byStem.get(key) || []), t]);
  }
  const matches: PlannedMatch[] = [];
  for (const record of records) {
    const wanted = titleTokens(record.title);
    if (!wanted.length) continue;
    const head = wanted[wanted.length - 1];
    // Occurrence assignment anchored on each head occurrence:
    // a shared modifier ("2 cooling vest aur 2 cooling mat")
    // must bind its nearest occurrence per line, not the first
    // occurrence for both lines (which overlapped and dropped
    // a basket line whole).
    const headOccurrences = byStem.get(head) ?? [null];
    let best: PlannedMatch | null = null;
    for (const headToken of headOccurrences) {
      const hitTokens: MsgToken[] = [];
      let hits = 0;
      for (const w of wanted) {
        const found = byStem.get(w);
        if (!found?.length) continue;
        hits += 1;
        hitTokens.push(headToken
          ? [...found].sort((a, b) =>
            Math.abs(a.start - headToken.start)
            - Math.abs(b.start - headToken.start))[0]
          : found[0]);
      }
      if (!headToken && hits < 2) continue;
      if (hits === 0) continue;
      hitTokens.sort((a, b) => a.start - b.start);
      let spanStart = hitTokens[0].start;
      const spanEnd = hitTokens[hitTokens.length - 1].end;
      // Adjacent preceding quantity token ("2 vest", "do mat").
      const idx = tokens.findIndex((t) => t.start === spanStart);
      const quantity = quantityOf(tokens[idx - 1]);
      if (quantity !== null) spanStart = tokens[idx - 1].start;
      const candidate: PlannedMatch = {
        record, records: [record], spanStart, spanEnd, quantity, hits,
      };
      if (!best || candidate.hits > best.hits
        || (candidate.hits === best.hits
          && candidate.spanEnd - candidate.spanStart
            < best.spanEnd - best.spanStart)) {
        best = candidate;
      }
    }
    if (best) matches.push(best);
  }
  // Strongest first. Overlapping weaker matches drop; overlapping
  // TIED matches ride along as candidates (commerce binding
  // jan2): duplicates of one product merge in the executor, and
  // distinct products sharing a bare head noun ("mat") clarify
  // there — record order never silently picks a winner, a price
  // or a link. Cross-kind ties keep the strongest only, since
  // overlapping spans cannot both be planned.
  const kept: PlannedMatch[] = [];
  for (const m of matches.sort((a, b) =>
    b.hits - a.hits
    || (b.spanEnd - b.spanStart) - (a.spanEnd - a.spanStart))) {
    const overlap = kept.find(
      (k) => m.spanStart < k.spanEnd && k.spanStart < m.spanEnd);
    if (!overlap) {
      kept.push(m);
      continue;
    }
    const commerce = (r: TypedRecord) =>
      r.kind === 'product' || r.kind === 'service';
    if (m.hits === overlap.hits
      && commerce(m.record) && commerce(overlap.record)
      && !overlap.records.some((r) => r.id === m.record.id)) {
      overlap.records.push(m.record);
    }
  }
  const ordered = kept
    .sort((a, b) => a.spanStart - b.spanStart).slice(0, 6);
  // Cover adjacent intent/filler words in each span ("buy …",
  // "… total kitna hoga", "… order kaise karoon") without
  // swallowing a neighbouring bound span or facet word.
  const overlapsOther = (m: PlannedMatch, start: number, end: number) =>
    ordered.some((k) => k !== m && start < k.spanEnd && k.spanStart < end);
  for (const m of ordered) {
    let startIdx = tokens.findIndex((t) => t.start >= m.spanStart);
    if (startIdx < 0) startIdx = tokens.length;
    for (;;) {
      let j = startIdx - 1;
      while (j >= 0 && COVER_FILLER_WORDS.has(tokens[j].lower)) j -= 1;
      if (j < 0 || !INTENT_COVER_WORDS.has(tokens[j].lower)) break;
      if (overlapsOther(m, tokens[j].start, m.spanEnd)) break;
      m.spanStart = tokens[j].start;
      startIdx = j;
    }
    let endIdx = tokens.findIndex((t) => t.end > m.spanEnd);
    if (endIdx < 0) endIdx = tokens.length;
    for (;;) {
      let j = endIdx;
      while (j < tokens.length
        && (tokens[j].start < m.spanEnd
          || COVER_FILLER_WORDS.has(tokens[j].lower))) j += 1;
      if (j >= tokens.length
        || !INTENT_COVER_WORDS.has(tokens[j].lower)) break;
      if (overlapsOther(m, m.spanStart, tokens[j].end)) break;
      m.spanEnd = tokens[j].end;
      endIdx = j + 1;
    }
  }
  return ordered;
}

function spanOf(message: string, start: number, end: number): PlanSpan {
  return { start, end, text: message.slice(start, end) };
}

/** Merge adjacent uncovered tokens into unresolved spans. */
function unresolvedSpansFor(
  message: string, covered: PlanSpan[],
): PlanSpan[] {
  const spans: PlanSpan[] = [];
  for (const token of uncoveredContentTokens(message, covered)) {
    const last = spans[spans.length - 1];
    if (last && /^[\s\p{P}]*$/u.test(message.slice(last.end, token.start))) {
      last.end = token.end;
      last.text = message.slice(last.start, last.end);
    } else {
      spans.push(spanOf(message, token.start, token.end));
    }
  }
  return spans;
}

/**
 * Build a validator-shaped plan from candidate records only.
 * Exported for tests; the shadow runner is the production caller.
 */
export function buildDeterministicTypedPlan(input: {
  message: string;
  records: TypedRecord[];
}): TypedPlan {
  const { message, records } = input;
  const tokens = messageTokens(message);
  const language = tokens.some((t) => ROMAN_URDU_WORDS.has(t.lower))
    ? 'roman-urdu' : 'en';
  // Listing/feature ask (single facet): bind the whole kind set
  // over the whole message span. A list ask names no record
  // title, so title binding cannot see it (diagnosis-2153);
  // kind-binding is the deterministic analogue of the plan/
  // policy intent-word binding below. Compound guard: a policy
  // or plan-pricing facet in the same message disables the
  // shortcut so no facet is silently swallowed by the span.
  const wordSet = new Set(tokens.map((t) => t.lower));
  const hasPolicyFacet = POLICY_TOPIC_WORDS.some(([w]) => wordSet.has(w));
  const hasPricingFacet = [...PLAN_PRICING_WORDS].some((w) => wordSet.has(w))
    || wordSet.has('price');
  // Superlative direction, if any. "most expensive" and
  // "sab se kam" are two-token shapes; the rest are single
  // closed direction words.
  const selection: PlanSubrequest['selection'] =
    [...CHEAPEST_WORDS].some((w) => wordSet.has(w))
      || (wordSet.has('kam') && wordSet.has('sab'))
      ? 'cheapest'
      : [...MOST_EXPENSIVE_WORDS].some((w) => wordSet.has(w))
        || (wordSet.has('expensive') && wordSet.has('most'))
        || (wordSet.has('highest') && wordSet.has('price'))
        ? 'most-expensive'
        : null;
  if (!hasPolicyFacet) {
    const featureRecords = records.filter((r) => r.kind === 'feature');
    const serviceRecords = records.filter((r) => r.kind === 'service');
    const productRecords = records.filter((r) => r.kind === 'product');
    const planRecords = records.filter((r) => r.kind === 'plan');
    let bound: TypedRecord[] = [];
    let intent: PlanSubrequest['intent'] = 'general-info';
    const genericFeatureAsk = [...GENERIC_FEATURE_WORDS]
      .some((w) => wordSet.has(w));
    const signalFacetAsk = signalFacetCount(wordSet) >= 2
      || [...STRONG_SIGNAL_WORDS].some((w) => wordSet.has(w));
    if (selection) {
      // Superlative ask: bind the named kind set (or the only
      // priced kind present, or the named records) and let the
      // executor select. A pricing word here is part of the
      // ask ("cheapest plan", "lowest price"), not a compound
      // facet; a policy facet still disables the shortcut.
      intent = 'compare';
      if ([...SERVICE_LISTING_WORDS].some((w) => wordSet.has(w))
        && serviceRecords.length) {
        bound = serviceRecords;
      } else if ([...PRODUCT_LISTING_WORDS].some((w) => wordSet.has(w))
        && productRecords.length) {
        bound = productRecords;
      } else if ((wordSet.has('plan') || wordSet.has('plans'))
        && planRecords.length) {
        bound = planRecords;
      } else {
        const pricedKinds = [serviceRecords, productRecords, planRecords]
          .filter((set) => set.length);
        const named = matchRecords(message, tokens, records)
          .map((m) => m.record)
          .filter((r) => r.kind === 'service'
            || r.kind === 'product' || r.kind === 'plan');
        if (named.length) bound = named;
        else if (pricedKinds.length === 1) bound = pricedKinds[0];
      }
    } else if (!hasPricingFacet
      && (genericFeatureAsk || signalFacetAsk)
      && featureRecords.length) {
      bound = featureRecords;
      intent = 'features';
    } else if (!hasPricingFacet
      && [...SERVICE_LISTING_WORDS].some((w) => wordSet.has(w))
      && serviceRecords.length) {
      bound = serviceRecords;
    } else if (!hasPricingFacet
      && [...PRODUCT_LISTING_WORDS].some((w) => wordSet.has(w))
      && productRecords.length) {
      bound = productRecords;
    } else if (!hasPricingFacet && genericFeatureAsk
      && planRecords.length) {
      // Generic feature ask, no feature records yet: plan
      // features are the only typed feature home (executor
      // states features, never prices). A specific signal
      // facet never substitutes plan records — plan features
      // do not state page journeys/dwell/cart/bought, so the
      // honest typed outcome is a handoff until feature
      // records are entered, not a partial dressed as answer.
      // This branch precedes the generic listing branch:
      // "what features do you offer?" is a feature ask, not a
      // general-info listing of plans.
      bound = planRecords;
      intent = 'features';
    } else if (!hasPricingFacet
      && [...GENERIC_LISTING_WORDS].some((w) => wordSet.has(w))) {
      bound = serviceRecords.length ? serviceRecords
        : productRecords.length ? productRecords
          : featureRecords.length ? featureRecords : planRecords;
      intent = featureRecords.length && bound === featureRecords
        ? 'features' : 'general-info';
    }
    if (bound.length) {
      const content = contentTokensOf(message);
      const span = content.length
        ? spanOf(message, content[0].start,
          content[content.length - 1].end)
        : spanOf(message, 0, Math.max(1, message.length));
      return {
        version: 1, language,
        subrequests: [{
          id: 's1', span, intent,
          candidateIds: bound.slice(0, 40).map((r) => r.id),
          quantity: null, variant: null, policyTopic: null,
          bookingKind: null, negated: false,
          selection: intent === 'compare' ? selection : null,
          confidence: 0.8,
        }],
        unresolvedSpans: [],
      };
    }
  }

  const matches = matchRecords(message, tokens, records);
  const subrequests: PlanSubrequest[] = [];
  const covered: PlanSpan[] = [];

  const push = (
    span: PlanSpan,
    intent: PlanSubrequest['intent'],
    extra: Partial<PlanSubrequest>,
  ) => {
    if (subrequests.length >= 6) return;
    if (covered.some((c) => span.start < c.end && c.start < span.end)) return;
    subrequests.push({
      id: `s${subrequests.length + 1}`, span, intent,
      candidateIds: [], quantity: null, variant: null,
      policyTopic: null, bookingKind: null, negated: false,
      confidence: 0.8, ...extra,
    });
    covered.push(span);
  };

  for (const m of matches) {
    const span = spanOf(message, m.spanStart, m.spanEnd);
    if (m.record.kind === 'policy') {
      push(span, 'policy', {
        candidateIds: [m.record.id], policyTopic: m.record.topic,
      });
    } else if (m.record.kind === 'plan') {
      push(span, 'plan-pricing', { candidateIds: [m.record.id] });
    } else if (m.record.kind === 'feature') {
      push(span, 'features', { candidateIds: [m.record.id] });
    } else if (m.record.kind === 'booking-option') {
      push(span, 'booking', {
        candidateIds: [m.record.id], bookingKind: m.record.bookingKind,
      });
    } else if (m.quantity !== null) {
      push(span, 'quantity-total', {
        candidateIds: m.records.slice(0, 5).map((r) => r.id),
        quantity: m.quantity,
      });
    } else {
      push(span, 'price', {
        candidateIds: m.records.slice(0, 5).map((r) => r.id),
      });
    }
  }

  // Intent words with no title match: bind to records of that
  // kind/topic when the tenant actually lists them. The span is
  // the intent word itself; the executor decides from records.
  const tokenAt = (word: string) => tokens.find((t) => t.lower === word);
  if (!subrequests.some((s) => s.intent === 'plan-pricing')) {
    const planRecords = records.filter((r) => r.kind === 'plan');
    const word = [...PLAN_PRICING_WORDS].map(tokenAt).find(Boolean);
    if (planRecords.length && word) {
      push(spanOf(message, word.start, word.end), 'plan-pricing', {
        candidateIds: planRecords.slice(0, 5).map((r) => r.id),
      });
    }
  }
  for (const [word, topic] of POLICY_TOPIC_WORDS) {
    if (subrequests.some((s) => s.policyTopic === topic)) continue;
    const policyRecords = records.filter(
      (r) => r.kind === 'policy' && r.topic === topic);
    const token = tokenAt(word);
    if (policyRecords.length && token) {
      push(spanOf(message, token.start, token.end), 'policy', {
        candidateIds: policyRecords.slice(0, 5).map((r) => r.id),
        policyTopic: topic,
      });
    }
  }

  subrequests.sort((a, b) => a.span.start - b.span.start);
  subrequests.forEach((s, i) => { s.id = `s${i + 1}`; });

  if (!subrequests.length) {
    // Nothing bindable: one honest general-info subrequest over
    // the whole message (executor hands off; never a decline
    // invented here). Span trimmed to content tokens.
    const content = contentTokensOf(message);
    const span = content.length
      ? spanOf(message, content[0].start, content[content.length - 1].end)
      : spanOf(message, 0, Math.max(1, message.length));
    return {
      version: 1, language,
      subrequests: [{
        id: 's1', span, intent: 'general-info', candidateIds: [],
        quantity: null, variant: null, policyTopic: null,
        bookingKind: null, negated: false, confidence: 0.5,
      }],
      unresolvedSpans: [],
    };
  }

  return {
    version: 1, language, subrequests,
    unresolvedSpans: unresolvedSpansFor(
      message, subrequests.map((s) => s.span)),
  };
}

// ─── Diff classification ─────────────────────────────────────────

const SYMBOL_CURRENCY: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD',
  'HK$': 'HKD', 'S$': 'SGD', '€': 'EUR', '£': 'GBP', '₹': 'INR',
};

/** Money amounts stated in a text (legacy answer). Cents-exact. */
export function extractMoneyAmounts(text: string): MoneyAmount[] {
  const amounts: MoneyAmount[] = [];
  const re = /(A\$|US\$|NZ\$|CA\$|HK\$|S\$|\$|€|£|₹)\s?(\d[\d,]*(?:\.\d{1,2})?)|\b(AUD|USD|NZD|CAD|EUR|GBP|INR|PKR|AED)\s?(\d[\d,]*(?:\.\d{1,2})?)\b/g;
  for (const m of text.matchAll(re)) {
    const raw = (m[2] ?? m[4]).replace(/,/g, '');
    const cents = Math.round(Number(raw) * 100);
    if (!Number.isFinite(cents)) continue;
    const currency = m[3] ?? SYMBOL_CURRENCY[m[1]] ?? null;
    amounts.push({ cents, currency });
  }
  return amounts;
}

// Measurement-only decline shape in the legacy answer (never
// logged verbatim): a verified typed listing beside a legacy
// decline is legacy-wrong, not both-money-free match.
const LEGACY_DECLINE_RE =
  /not listed|listed nahi|cannot confirm|confirm nahi|wada nahi|not something (?:this business )?offers/i;

function classify(input: {
  typedStatus: 'verified' | 'handoff';
  typedTotal: MoneyAmount | null;
  legacyAmounts: MoneyAmount[];
  typedHasMoney: boolean;
  typedHasListing?: boolean;
  typedAmounts?: MoneyAmount[];
  legacyIsDecline?: boolean;
  /** Legacy states a listed item is free/muft — that IS the
   *  0-cent amount, stated in words; it must not read as a
   *  missing amount beside a typed free winner. */
  legacyStatesFree?: boolean;
}): { classification: TypedShadowClassification; basis: string } {
  const { typedStatus, typedTotal, legacyAmounts, typedHasMoney } = input;
  if (typedStatus === 'verified' && input.typedHasListing) {
    if (input.legacyIsDecline) {
      return {
        classification: 'legacy-wrong',
        basis: 'typed-listing-legacy-decline',
      };
    }
    const typedAmounts = input.typedAmounts ?? [];
    if (typedAmounts.length) {
      const legacyHasAll = typedAmounts.every((t) =>
        (t.cents === 0 && input.legacyStatesFree)
        || legacyAmounts.some((a) => a.cents === t.cents
          && (a.currency === null || a.currency === t.currency)));
      return legacyHasAll
        ? { classification: 'match', basis: 'legacy-states-listing-amounts' }
        : {
            classification: 'legacy-wrong',
            basis: 'typed-listing-amounts-missing-in-legacy',
          };
    }
  }
  if (typedStatus === 'verified' && typedTotal) {
    const legacyHasTotal = legacyAmounts.some((a) =>
      a.cents === typedTotal.cents
      && (a.currency === null || a.currency === typedTotal.currency));
    if (legacyHasTotal) {
      return { classification: 'match', basis: 'legacy-states-typed-total' };
    }
    return {
      classification: 'legacy-wrong',
      basis: legacyAmounts.length
        ? 'legacy-total-differs-from-record-total'
        : 'legacy-states-no-total-typed-quotes',
    };
  }
  if (typedStatus === 'verified' && !typedHasMoney
    && legacyAmounts.length === 0) {
    return { classification: 'match', basis: 'both-money-free' };
  }
  if (typedStatus === 'handoff' && legacyAmounts.length === 0) {
    return {
      classification: 'new-wrong',
      basis: 'typed-handoff-legacy-answered-money-free',
    };
  }
  // Typed could not ground a total but legacy stated money (or
  // vice versa): which side is wrong is not determinable from
  // amounts alone — log the amounts, do not guess a label.
  return { classification: 'unclassified', basis: 'amounts-diff-only' };
}

// ─── Shadow runner ───────────────────────────────────────────────

const SPAN_MONEY_OR_LINK_RE =
  /[$€£¥₹]|\b(?:AUD|USD|EUR|GBP)\s?\d|https?:\/\/|www\./i;

/** Strip visitor-span quotes carrying money/a link (see header). */
function sanitizeExecutionSpans(output: ExecutorOutput): ExecutorOutput {
  return {
    ...output,
    results: output.results.map((r) =>
      'spanText' in r && r.spanText && SPAN_MONEY_OR_LINK_RE.test(r.spanText)
        ? { ...r, spanText: null }
        : r),
  };
}

function sanitizeIncident(
  incident: VerifierIncident | null,
): Record<string, unknown> | null {
  if (!incident) return null;
  return {
    stage: incident.stage,
    reasons: incident.reasons,
    // Offending claim text can quote the visitor span; kinds and
    // cents only, never the text.
    offending: incident.offending.map((o) => ({
      kind: o.kind, reason: o.reason,
      ...(o.cents !== undefined ? { cents: o.cents } : {}),
      ...(o.currency ? { currency: o.currency } : {}),
    })),
    ...(incident.errorName ? { errorName: incident.errorName } : {}),
  };
}

async function withBound<T>(
  fn: () => Promise<T> | T, timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('typed-shadow-timeout');
          err.name = 'TypedShadowTimeoutError';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run the typed path in shadow. NEVER throws, NEVER returns an
 * answer: the caller sends the legacy reply byte-identical
 * whatever this returns. off = not run (caller should also skip
 * invoking this entirely so off costs one env read).
 */
export async function runTypedShadowTurn(
  input: TypedShadowInput,
): Promise<TypedShadowResult> {
  const resolved = resolveTypedPlanModeWithSource({
    env: input.env, tenantOverride: input.tenantOverride,
  });
  const requestedMode = input.mode ?? resolved.mode;
  // input.mode is a test hook; source still reports the reader.
  const modeSource: TypedPlanModeSource = resolved.source;
  const liveCutoverDeferred = requestedMode === 'live';
  const effectiveMode = requestedMode === 'off' ? 'off' : 'shadow';
  const base: TypedShadowResult = {
    requestedMode, modeSource, effectiveMode, liveCutoverDeferred,
    ran: false, classification: null, logRecord: null,
  };
  if (effectiveMode === 'off') return base;

  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? TYPED_SHADOW_TIMEOUT_MS;
  const emit = (record: Record<string, unknown>): TypedShadowResult => {
    const logRecord = {
      event: 'typed-shadow',
      requestedMode, modeSource, effectiveMode, liveCutoverDeferred,
      tenantId: input.tenantId,
      latencyMs: Date.now() - started,
      ...record,
    };
    try { input.log?.(logRecord); } catch { /* log never fails a turn */ }
    return {
      ...base, ran: true,
      classification: (record.classification as
        TypedShadowClassification | undefined) ?? null,
      logRecord,
    };
  };

  try {
    const records = await withBound(
      () => (typeof input.records === 'function'
        ? input.records() : input.records),
      timeoutMs,
    );
    // Tenant isolation at the wiring boundary too.
    const tenantRecords = (records || []).filter(
      (r) => r.tenantId === input.tenantId);
    const supply = buildCandidateSupply({
      tenantId: input.tenantId,
      records: tenantRecords,
      capability: input.capability,
      now: input.now,
    });
    const suppliedIds = new Set(supply.candidateIds);
    const suppliedRecords = tenantRecords.filter(
      (r) => suppliedIds.has(r.id));

    // Holder object: closure assignment must not narrow to never.
    const captured: {
      validation: PlanValidation | null;
      execution: ExecutorOutput | null;
      rendered: RenderedReply | null;
    } = { validation: null, execution: null, rendered: null };
    const deterministic = () => buildDeterministicTypedPlan({
      message: input.message, records: suppliedRecords,
    });

    const guarded = await withBound(() => runGuardedTypedTurn({
      planner: input.planner ?? deterministic,
      // Injected-planner failure falls back to deterministic;
      // deterministic failure hands off (never re-run itself).
      fallbackPlan: input.planner ? deterministic : undefined,
      plannerTimeoutMs: timeoutMs,
      locale: undefined,
      now: input.now,
      validate: (raw) => {
        captured.validation = validateTypedPlan(raw, {
          message: input.message,
          candidates: supply.candidates,
          capability: input.capability,
        });
        return captured.validation;
      },
      execute: (plan) => {
        captured.execution = executePlan(plan, tenantRecords, {
          tenantId: input.tenantId,
          now: input.now,
          capabilities: {
            // 'price' covers service/menu fees too (validator
            // §3.3.4); quantity-total stays productQuote-gated
            // by intent capability upstream.
            productQuote: input.capability.tools.productQuote
              || input.capability.tools.menu
              || input.capability.recordKinds.includes('service'),
            planPricing: input.capability.tools.planPricing,
            policy: input.capability.recordKinds.includes('policy'),
          },
        });
        return captured.execution;
      },
      render: (exec, plan) => {
        captured.rendered = renderExecution(sanitizeExecutionSpans(exec), {
          language: plan.language,
          capabilityResponses:
            (captured.validation?.status !== 'invalid'
              ? captured.validation?.capabilityResponses : []) as
              CapabilityResponseFacet[] | undefined,
        });
        return captured.rendered.segments;
      },
    }), timeoutMs + 250);

    const legacyAmounts = extractMoneyAmounts(input.legacyAnswer);
    const ledger = captured.execution?.ledger ?? [];
    const typedAmounts: MoneyAmount[] = ledger
      .filter((c) => c.priceCents !== undefined && c.currency)
      .map((c) => ({ cents: c.priceCents as number, currency: c.currency as string }));
    const basket = captured.execution?.basket;
    const quoteTotals = (captured.execution?.results ?? [])
      .filter((r) => r.kind === 'quote')
      .map((r) => ({
        cents: (r as { totalCents: number }).totalCents,
        currency: (r as { currency: string }).currency,
      }));
    const typedTotal: MoneyAmount | null = basket?.kind === 'basket-total'
      ? { cents: basket.totalCents, currency: basket.currency }
      : quoteTotals.length === 1 ? quoteTotals[0] : null;
    const { classification, basis } = classify({
      typedStatus: guarded.status,
      typedTotal,
      legacyAmounts,
      typedHasMoney: typedAmounts.length > 0,
      typedHasListing: (captured.execution?.results ?? [])
        .some((r) => r.kind === 'listing'),
      typedAmounts,
      legacyIsDecline: LEGACY_DECLINE_RE.test(input.legacyAnswer),
      legacyStatesFree: /\bfree\b|\bmuft\b/i.test(input.legacyAnswer),
    });

    return emit({
      classification,
      basis,
      typedStatus: guarded.status,
      usedFallbackPlan: guarded.usedFallbackPlan,
      validationStatus: guarded.validationStatus,
      supply: supply.counts,
      resultKinds: (captured.execution?.results ?? []).map((r) => r.kind),
      declineReasons: (captured.execution?.declineEvents ?? [])
        .map((d) => `${d.intent}:${d.reason}`),
      basketKind: basket?.kind ?? null,
      typedTotal,
      typedAmounts,
      legacyAmounts,
      renderedVerificationOk: captured.rendered?.verification.ok ?? null,
      incident: sanitizeIncident(guarded.incident),
    });
  } catch (err) {
    // Failure is measurement, not a turn failure: log the
    // incident class only (no message/span/PII), legacy stands.
    return emit({
      classification: 'unclassified',
      basis: 'typed-shadow-error',
      typedStatus: 'error',
      errorName: err instanceof Error ? err.name : typeof err,
      legacyAmounts: extractMoneyAmounts(input.legacyAnswer),
    });
  }
}
