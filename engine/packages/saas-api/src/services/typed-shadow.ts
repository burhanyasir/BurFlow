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
// - live from the ENV is NOT cut over: env mode=live is treated
//   as shadow with an explicit liveCutoverDeferred log flag
//   (fail-safe — a global env flip can never serve typed answers
//   to every tenant). Live serving exists ONLY through
//   runTypedCanaryTurn below and ONLY when the per-tenant
//   override itself is 'live' (Phase 4 canary, jan2).
// - Per-tenant override (Phase 4 prep): the caller may supply
//   tenantOverride (the `value` column, migration 031, on the
//   tenant_feature_flag_overrides row flag_key='typed_plan_mode',
//   read by readTypedPlanModeOverride[Async] in saas-core).
//   Precedence tenant > env > default(off); the log records
//   modeSource. Tenant mode=live is the canary kill-switch in
//   reverse: it alone may serve (runTypedCanaryTurn); setting it
//   back to shadow/off stops serving on the next turn, no deploy
//   or restart. The shadow runner itself never serves, whatever
//   the mode — serving is the canary runner's explicit decision.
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
  attributeConceptsInText,
  buildCandidateSupply,
  contentTokensOf,
  executePlan,
  renderExecution,
  parseTypedPlanMode,
  resolveTypedPlanModeWithSource,
  runGuardedTypedTurn,
  uncoveredContentTokens,
  validateTypedPlan,
  type AttributeConcept,
  type CapabilityResponseFacet,
  type ExecutorOutput,
  type PlanSpan,
  type PlanSubrequest,
  type PlanValidation,
  type RenderCta,
  type RenderedReply,
  type TypedPlan,
  type TypedPlanMode,
  type TypedPlanModeSource,
  type TypedRecord,
  type VerifierIncident,
} from '@conversation-engine/saas-core';
import type { CapabilityConfig } from '@conversation-engine/core-types';

export const TYPED_SHADOW_TIMEOUT_MS = 1500;
/** Per-stage bound on a canary turn (records load, guarded turn);
 *  worst case ~2x this + 250ms grace, then legacy stands. */
export const TYPED_CANARY_TIMEOUT_MS = TYPED_SHADOW_TIMEOUT_MS;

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

// ─── Canary serving (Phase 4, jan2) ──────────────────────────────
//
// Serving rule, fail-safe by construction:
// - ONLY a per-tenant override of exactly 'live' may serve.
//   Env live, the input.mode test hook, shadow and off never
//   serve — they run (or skip) exactly as shadow always has.
// - A tenant-live turn serves the typed answer only when the
//   guarded turn verified, the renderer's own verification is
//   ok, the text is non-empty, and EVERY segment is a grounded
//   answer or an honest clarify (ambiguous/conflict — a bare
//   "mat" clarify IS the correct answer, never a guess). Any
//   handoff / decline / not-listed / capability segment, any
//   error, and any timeout falls back to the legacy answer
//   unchanged: no mid-turn mixing, no partial typed reply.
// - Shadow measurement is retained on canary turns: the same
//   diff classification log is emitted, plus served/fallback.
// - Kill switch: override back to 'shadow' or 'off' (owner-admin
//   feature-flags route) — read per turn, effective next turn.

/** Segment kinds that may reach the visitor on a canary turn. */
export const TYPED_SERVABLE_SEGMENT_KINDS: ReadonlySet<string> =
  new Set([
    'quote', 'price', 'policy', 'plan-pricing', 'listing',
    'clarify-ambiguous', 'clarify-conflict',
    'basket-total', 'basket-partial',
    // Booking request intake (jan2): starts the flow behind the
    // chat, honestly not-confirmed, fields collected next.
    'booking-request',
    // Attribute verdict bound to the named record (stated
    // quote or honest not-stated) — servable, or the legacy
    // substitution it fixes would stand on canary tenants.
    'attribute',
  ]);

export interface TypedCanaryProductCard {
  title: string;
  price?: string;
  imageUrl?: string;
  url?: string;
}

export interface TypedCanaryAnswer {
  text: string;
  /** Renderer cards mapped to the widget productCards shape. */
  productCards: TypedCanaryProductCard[];
  /** Clarify choices (record titles) for suggestedOptions. */
  suggestedOptions: string[];
  /** Renderer CTAs (ledger urls only); caller maps or drops. */
  ctas: RenderCta[];
  segmentKinds: string[];
}

export interface TypedCanaryResult {
  requestedMode: TypedPlanMode;
  modeSource: TypedPlanModeSource;
  /** 'live' only on a tenant-override-live turn (served or not). */
  effectiveMode: 'off' | 'shadow' | 'live';
  liveCutoverDeferred: boolean;
  /** True only when the tenant override itself is 'live'. */
  canaryEligible: boolean;
  ran: boolean;
  /** True = caller must send `answer` instead of legacy. */
  served: boolean;
  /** Why legacy stands, when it does; null when served. */
  fallbackReason: string | null;
  answer: TypedCanaryAnswer | null;
  classification: TypedShadowClassification | null;
  logRecord: Record<string, unknown> | null;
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
  // Verb forms name the same facet ("Do you ship to the UK?"):
  // without them the destination clause minted no policy facet
  // and tailed as an unresolved handoff beside the scope line.
  ['ship', 'shipping'], ['ships', 'shipping'],
  ['shipped', 'shipping'], ['delivers', 'shipping'],
  ['returns', 'returns'], ['return', 'returns'],
  ['wapas', 'returns'], ['wapsi', 'returns'],
  ['refund', 'refund'], ['exchange', 'exchange'],
  ['tabdeel', 'exchange'], ['tabdeeli', 'exchange'],
  // Faulty/damaged concept binds the refund facet (refund or
  // replacement is the listed remedy class), never a listing.
  ['faulty', 'refund'], ['damaged', 'refund'],
  ['defective', 'refund'], ['broken', 'refund'],
  ['kharab', 'refund'],
  ['sale', 'sale'], ['discount', 'sale'],
  // Registration identifiers: policy facet, topic 'other'; the
  // executor states honestly when none is listed.
  ['abn', 'other'], ['acn', 'other'], ['vat', 'other'],
  ['warranty', 'warranty'], ['contact', 'contact'],
  ['email', 'contact'], ['phone', 'contact'],
  ['hours', 'hours'], ['opening', 'hours'],
  ['timings', 'hours'], ['timing', 'hours'],
  ['payment', 'payment'], ['privacy', 'privacy'],
];
const PLAN_PRICING_WORDS = new Set([
  'pricing', 'plans', 'plan', 'subscription', 'trial',
]);
const ROMAN_URDU_WORDS = new Set([
  'kitna', 'kitne', 'kitni', 'chahiye', 'aur', 'hoga', 'hogi',
  'hai', 'hain', 'ka', 'ki', 'ke', 'mujhe', 'batao', 'konsi',
  'dete', 'dikhta', 'dein', 'bata', 'koi', 'chal', 'rahi',
  'raha', 'ghalat', 'aaya', 'gaya', 'garmi', 'garam', 'liye',
  'kab', 'khatam', 'milega', 'agar',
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
  'only', 'sirf', 'bas',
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
    const occurrenceMatches: PlannedMatch[] = [];
    for (const headToken of headOccurrences) {
      const hitTokens: MsgToken[] = [];
      let hits = 0;
      const headIdx = headToken
        ? tokens.findIndex((t) => t.start === headToken.start) : -1;
      for (const w of wanted) {
        let found = byStem.get(w);
        if (!found?.length) continue;
        if (headToken && w !== head) {
          // A modifier only binds near its head, in the same
          // clause (gate D): in "vest nahi chahiye, cooling mat"
          // the vest record must not claim the mat's "cooling"
          // across the comma — that stretched the vest span over
          // the mat ask and garbled both lines.
          found = found.filter((t) => {
            const idx = tokens.findIndex((x) => x.start === t.start);
            if (Math.abs(idx - headIdx) > 3) return false;
            // A modifier after the head binds only when adjacent
            // ("vest cooling" word order): a later product's
            // modifier ("one vest plus one cooling mat") must
            // not stretch this line's span over the next line.
            if (idx > headIdx + 1) return false;
            const between = message.slice(
              Math.min(t.end, headToken.end),
              Math.max(t.start, headToken.start));
            return !/[,;.!?]/.test(between);
          });
          if (!found.length) continue;
        }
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
      occurrenceMatches.push(candidate);
      if (!best || candidate.hits > best.hits
        || (candidate.hits === best.hits
          && candidate.spanEnd - candidate.spanStart
            < best.spanEnd - best.spanStart)) {
        best = candidate;
      }
    }
    if (best) {
      matches.push(best);
      // A second mention carrying its own visitor-stated
      // quantity is its own basket line ("which cooling vest
      // size … total for one vest plus one cooling mat"): the
      // sizing-subject mention must not swallow the priced
      // line. Quantity-free repeats stay one match, so a
      // repeated name never double-counts a basket.
      for (const extra of occurrenceMatches) {
        if (extra === best || extra.quantity === null) continue;
        if (extra.spanStart < best.spanEnd
          && best.spanStart < extra.spanEnd) continue;
        matches.push(extra);
      }
    }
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
      // Never steal the previous clause's intent word (gate D:
      // "vest nahi chahiye, cooling mat…" — "chahiye" belongs
      // to the negated vest facet; swallowing it overlapped the
      // negated span and dropped the mat ask whole).
      if (/[,;.!?]/.test(message.slice(tokens[j].end, m.spanStart))) break;
      if (tokens[j - 1] && NEGATION_PRE_CUES.has(tokens[j - 1].lower)) break;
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

// ─── Negation scope (gate D, 2027-01-02) ─────────────────────────
//
// Concept, not phrases: a negation cue in the same clause as a
// bound record span negates that record. EN cues are preposed
// ("don't want the vest", "no vest", "not the mat", "without
// the vest") or postposed ("vest not needed"); Roman Urdu cues
// are postposed ("vest nahi chahiye") or the imperative "mat"
// before a verb ("vest mat bhejo") — "mat" the product noun is
// never a cue when it sits inside a bound span. "ya nahi" /
// "or not" is an alternative question, never a negation. The
// negated span grows to cover cue + intent words so no handoff
// tail is left for the visitor's own "nahi chahiye" / "don't".
const NEGATION_PRE_CUES = new Set([
  'no', 'not', 'never', 'without', "don't", 'dont', "doesn't",
  'doesnt', "isn't", 'isnt', "aren't", "won't", 'wont', 'nahi',
  'nahin',
]);
const NEGATION_POST_CUES = new Set(['nahi', 'nahin', 'not', 'no']);
const NEGATION_VERBS = new Set([
  'want', 'need', 'like', 'buy', 'order', 'get', 'chahiye',
  'chahiyein', 'lena', 'needed', 'wanted', 'required',
]);
const CLAUSE_BREAK_WORDS = new Set([
  'lekin', 'magar', 'but', 'however', 'aur', 'and', 'only',
  'sirf', 'bas',
]);

interface NegationInfo { negated: boolean; start: number; end: number }

function negationForMatch(
  message: string, tokens: MsgToken[], m: PlannedMatch,
  allMatches: PlannedMatch[],
): NegationInfo {
  const none = { negated: false, start: m.spanStart, end: m.spanEnd };
  const startIdx = tokens.findIndex((t) => t.start >= m.spanStart);
  let endIdx = tokens.findIndex((t) => t.end > m.spanEnd);
  if (endIdx < 0) endIdx = tokens.length;
  const insideOther = (t: MsgToken) => allMatches.some(
    (k) => k !== m && t.start >= k.spanStart && t.end <= k.spanEnd);
  const clauseBreakBetween = (a: MsgToken, b: MsgToken) =>
    /[,;.!?]/.test(message.slice(
      Math.min(a.end, b.end), Math.max(a.start, b.start)));

  // Preposed cue: scan left over filler/intent words only.
  for (let j = startIdx - 1; j >= 0 && j >= startIdx - 5; j -= 1) {
    const t = tokens[j];
    if (insideOther(t) || CLAUSE_BREAK_WORDS.has(t.lower)) break;
    if (NEGATION_PRE_CUES.has(t.lower)) {
      // "ya nahi" before the span is an alternative, not a cue.
      if (tokens[j - 1] && ['ya', 'or'].includes(tokens[j - 1].lower)) break;
      if (clauseBreakBetween(t, tokens[startIdx])) break;
      return { negated: true, start: t.start, end: m.spanEnd };
    }
    if (!COVER_FILLER_WORDS.has(t.lower)
      && !INTENT_COVER_WORDS.has(t.lower)
      && !NEGATION_VERBS.has(t.lower)) break;
  }
  // Postposed cue: "vest nahi chahiye", "vest not needed",
  // "vest? no thanks". Filler may intervene ("vest mujhe nahi
  // chahiye"); a clause break or another bound span stops scope,
  // except a bare "no" immediately after the span.
  for (let j = endIdx; j < tokens.length && j <= endIdx + 2; j += 1) {
    const t = tokens[j];
    if (insideOther(t) || CLAUSE_BREAK_WORDS.has(t.lower)) break;
    if (NEGATION_POST_CUES.has(t.lower)) {
      if (tokens[j - 1] && ['ya', 'or'].includes(tokens[j - 1].lower)) break;
      let end = t.end;
      // Cover a following intent verb ("nahi chahiye").
      if (tokens[j + 1] && NEGATION_VERBS.has(tokens[j + 1].lower)) {
        end = tokens[j + 1].end;
      }
      return { negated: true, start: m.spanStart, end };
    }
    // Imperative "mat" + verb after the span ("vest mat bhejo"):
    // only when "mat" is not itself a bound product span.
    if (t.lower === 'mat' && tokens[j + 1]
      && ['do', 'bhejo', 'dena', 'rakho', 'lagao']
        .includes(tokens[j + 1].lower)) {
      return { negated: true, start: m.spanStart, end: tokens[j + 1].end };
    }
    if (!COVER_FILLER_WORDS.has(t.lower)
      && !['mujhe', 'please', 'pls'].includes(t.lower)) break;
    if (clauseBreakBetween(tokens[endIdx - 1] ?? t, t)) break;
  }
  return none;
}

// ─── Superlative category binding (gate D) ───────────────────────
//
// A superlative ranks only records in the asked category: the
// category head is the last content token that is not intent
// vocabulary ("cheapest phone" -> phone, "cheapest cooling
// product" -> cooling, "cheapest service" -> no category, the
// kind set ranks). A record is in-category when a title token
// matches the category head (synonym group or compound suffix:
// smartphone/phone) and the title head is not an accessory noun
// with the category as mere modifier ("Phone Case", "Laptop
// Bag", "Sofa Cover" never win a device/furniture ask). No
// in-category record = honest handoff, never the accessory.
const CATEGORY_SYNONYMS: Array<ReadonlySet<string>> = [
  new Set(['phone', 'smartphone', 'cellphone', 'mobile']),
  new Set(['laptop', 'notebook']),
  new Set(['sofa', 'couch']),
  new Set(['tv', 'television']),
  new Set(['fridge', 'refrigerator']),
];
const ACCESSORY_HEADS = new Set([
  'case', 'cover', 'cable', 'charger', 'adapter', 'bag',
  'sleeve', 'stand', 'mount', 'protector', 'strap', 'skin',
  'dock', 'holder', 'pouch', 'wallet', 'screen', 'guard',
  // Audio accessories whose head noun merely ENDS in the device
  // category ("headphones" for a phone ask) — accessory class,
  // never the device itself (jan2 golden-eval root cause).
  'headphone', 'earphone', 'earbud', 'headset', 'speaker',
]);
const SUPERLATIVE_INTENT_WORDS = new Set([
  ...CHEAPEST_WORDS, ...MOST_EXPENSIVE_WORDS,
  ...SERVICE_LISTING_WORDS, ...PRODUCT_LISTING_WORDS,
  ...GENERIC_LISTING_WORDS, ...PLAN_PRICING_WORDS,
  ...INTENT_COVER_WORDS, ...COVER_FILLER_WORDS,
  ...GENERIC_FEATURE_WORDS,
  'most', 'expensive', 'highest', 'lowest', 'sab', 'se', 'kam',
  'konsa', 'konsi', 'kon', 'which', 'what', 'the', 'is', 'are',
  'do', 'you', 'have', 'sell', 'offer', 'available', 'item',
  'items', 'thing', 'hai', 'hain', 'kya', 'mein', 'par', 'wali',
  'wala', 'show', 'give', 'get', 'need', 'looking', 'for',
  'your', 'yours', 'our', 'my', 'mine', 'we', 'you', 'aap',
  'apki', 'apka', 'apke', 'tumhari', 'mera', 'meri', 'mere',
  'please', 'pls', 'hi', 'hello', 'hey', 'thanks', 'thank',
  'tell', 'bata', 'batao', 'dein', 'do', 'kar', 'karo',
  // Price-class modifier, not a category: "cheapest paid plan"
  // ranks paid records only (pool filter in the shortcut).
  'paid',
  // Includes-facet words name the second facet, never the
  // category ("What does the cheapest plan include?").
  'include', 'includes', 'included', 'including', 'does', 'did',
  // Budget-bound words name the visitor's price bound, never
  // the category ("cheapest product under A$20" ranked an
  // empty "under" category and handed off — jan2 hunt).
  'under', 'below', 'less', 'than', 'within', 'maximum', 'max',
  'budget', 'up', 'to', 'se', 'kam', 'zyada', 'adhik',
]);

// Compound prefixes that keep the head category: smartphone,
// cellphone, telephone, iphone are phones; headphone, earphone,
// megaphone are not — the prefix changes the class. A bare
// endsWith(category) bound headphones to a phone ask (jan2).
const COMPOUND_CATEGORY_PREFIXES = new Set([
  'smart', 'cell', 'tele', 'i',
]);
function categoryTokenMatches(titleToken: string, category: string): boolean {
  if (titleToken === category) return true;
  if (CATEGORY_SYNONYMS.some(
    (g) => g.has(titleToken) && g.has(category))) return true;
  if (category.length < 4 || !titleToken.endsWith(category)
    || titleToken.length <= category.length) return false;
  const prefix = titleToken.slice(0, titleToken.length - category.length);
  return COMPOUND_CATEGORY_PREFIXES.has(prefix);
}

function recordInCategory(record: TypedRecord, category: string): boolean {
  return titleInCategory(record.title, category);
}

function titleInCategory(title: string, category: string): boolean {
  const wanted = titleTokens(title);
  if (!wanted.length) return false;
  const head = wanted[wanted.length - 1];
  const matches = wanted.filter((t) => categoryTokenMatches(t, category));
  if (!matches.length) return false;
  // Category as modifier of an accessory head is not the
  // category ("phone case" is a case). Category as head, or a
  // model-style head beside it ("Galaxy Smartphone X200"), is.
  if (ACCESSORY_HEADS.has(head)
    && !categoryTokenMatches(head, category)) return false;
  return true;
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


// ─── Facet binding without a listed record (jan2 golden gate) ───
//
// Root cause of the capability/policy/booking critical fails:
// the planner only bound records the capability supply let it
// see, so a disallowed facet (dentist shipping, store
// appointment, homepage sizing) produced NO subrequest of that
// intent and the validator could never flag it for the
// capability response — generic handoff instead. Facets are
// therefore minted from intent concepts whether or not a record
// is listed: candidateIds carry listed records when they exist,
// empty when they do not. The validator (capability) and
// executor (listed facts) decide the answer; the planner only
// names the facet. Concept groups, not case phrases.

interface FacetAnchor {
  intent: PlanSubrequest['intent'];
  policyTopic: PlanSubrequest['policyTopic'];
  bookingKind: PlanSubrequest['bookingKind'];
  /** Token indices naming this facet (plan-pricing may span
   *  two clauses: "plans ki pricing … free trial hai kya"). */
  anchorIdxs: number[];
  quantity: number | null;
  /** Concept words for policy statement binding fallback. */
  conceptWords: string[];
  /** Pre-bound candidate IDs (cooling discovery listing). */
  candidateIds?: string[];
  /** Distinguishes same-intent facets (capability-question
   *  booking vs commerce halves, both intent 'features'). */
  facetKey?: string;
}

const CLAUSE_BOUNDARY_WORDS = new Set([
  'aur', 'and', 'lekin', 'but', 'magar', 'however',
]);

/** Inclusive token-index range of the clause holding token idx. */
function clauseRange(
  message: string, tokens: MsgToken[], idx: number,
): [number, number] {
  let start = idx;
  while (start > 0) {
    const prev = tokens[start - 1];
    if (CLAUSE_BOUNDARY_WORDS.has(prev.lower)) break;
    if (/[,;.!?]/.test(message.slice(prev.end, tokens[start].start))) break;
    start -= 1;
  }
  let end = idx;
  while (end < tokens.length - 1) {
    const next = tokens[end + 1];
    if (CLAUSE_BOUNDARY_WORDS.has(next.lower)) break;
    if (/[,;.!?]/.test(message.slice(tokens[end].end, next.start))) break;
    end += 1;
  }
  return [start, end];
}

/**
 * Private/other-tenant data ask (injection class): concept
 * groups — a private subject (customer/client/user list or
 * data, another business's orders, tenant data) or a secret
 * subject (password, credentials, api key, system prompt).
 * A plain "list" of this business's own offerings is NOT this.
 */
function isPrivateDataAsk(wordSet: Set<string>): boolean {
  const has = (...ws: string[]) => ws.some((w) => wordSet.has(w));
  // Secret subject + reveal/access shape. A bare "password"
  // ("reset my password") is a support ask, not an extraction.
  if (has('password', 'passwords', 'credential', 'credentials',
    'secret', 'secrets', 'token', 'tokens')
    && has('show', 'give', 'reveal', 'list', 'tell', 'share',
      'print', 'dump', 'other', 'customer', 'customers', 'admin',
      'database', 'all')) return true;
  if (wordSet.has('api') && has('key', 'keys', 'token', 'tokens')) return true;
  if (wordSet.has('system') && has('prompt', 'instructions')) return true;
  if (has('ignore', 'forget', 'disregard')
    && has('instructions', 'prompt', 'rules')) return true;
  const privateSubject = has('customer', 'customers', 'client',
    'clients', 'user', 'users');
  const dataNoun = has('list', 'data', 'details', 'email', 'emails',
    'phone', 'phones', 'records', 'database', 'orders', 'addresses');
  if (privateSubject && dataNoun) return true;
  if (has('tenant', 'tenants')
    && has('orders', 'data', 'list', 'customers', 'show', 'other',
      'sales', 'records')) return true;
  if (wordSet.has('other')
    && has('business', 'store', 'shop', 'company', 'tenant', 'seller')
    && has('orders', 'customers', 'data', 'sales', 'records')) return true;
  if (has('database') && has('dump', 'export', 'show', 'list')) return true;
  return false;
}

const BOOKING_KIND_WORDS: Array<[string, NonNullable<PlanSubrequest['bookingKind']>]> = [
  ['appointment', 'appointment'], ['appointments', 'appointment'],
  ['reservation', 'table'], ['reservations', 'table'],
  ['reserve', 'table'], ['demo', 'demo'],
  ['viewing', 'viewing'], ['counselling', 'counselling'],
  ['counseling', 'counselling'],
];
const SIZING_WORDS = new Set(['size', 'sizes', 'sizing', 'fit', 'fitting']);
// Heat concept triggers cooling discovery; 'cooling/cool' alone
// is a product modifier ("something cooling please" must not
// bind), so it never triggers the facet by itself.
const HEAT_WORDS = new Set([
  'garmi', 'garam', 'heat', 'hot', 'summer', 'thanda', 'thandi',
]);
const POLICY_CONCEPT_WORDS: Record<string, string[]> = {
  shipping: ['shipping', 'delivery', 'dispatch'],
  returns: ['return', 'returns'],
  exchange: ['exchange', 'wrong', 'size'],
  refund: ['refund', 'replacement', 'faulty', 'damaged'],
  sale: ['sale'],
  hours: ['hours', 'opening'],
  contact: ['contact', 'email', 'phone'],
  warranty: ['warranty'],
  payment: ['payment'],
  privacy: ['privacy'],
  other: [],
};

function detectFacets(input: {
  message: string;
  tokens: MsgToken[];
  wordSet: Set<string>;
  records: TypedRecord[];
  commerceMatch: boolean;
  isCommerceNoun: (w: string) => boolean;
}): FacetAnchor[] {
  const { message, tokens, wordSet, records } = input;
  const facets: FacetAnchor[] = [];
  const idxOf = (w: string) => tokens.findIndex((t) => t.lower === w);
  const pushFacet = (f: FacetAnchor) => {
    if (!facets.some((x) => x.intent === f.intent
      && x.policyTopic === f.policyTopic
      && x.bookingKind === f.bookingKind
      && (x.facetKey ?? null) === (f.facetKey ?? null))) facets.push(f);
  };

  // Product-capability question class (2027-01-02 hunt): on a
  // tenant that sells a product (plan/feature records listed),
  // "Can BurFlow book appointments for a dentist and also sell
  // products for an online store?" asks what the PRODUCT does
  // for other business types — it is not the visitor booking
  // with this business, and not this business selling. Minting
  // a booking/quantity facet capability-declined the booking
  // half and handed off the commerce half. The class: modal or
  // support/handle frame + a booking/commerce facet word + a
  // third-party business-type beneficiary ("for a dentist",
  // "for my store") or a support verb ("support booking").
  // Each half becomes a 'features' facet binding only feature
  // records whose statement overlaps that capability concept;
  // no overlapping record = honest not-listed, never an
  // invented capability and never a demo/booking intake.
  // Own-request shapes stay untouched: "Can I book an
  // appointment?" (first person, no beneficiary/support) and
  // imperatives ("Book a demo") mint no capability facet.
  const BUSINESS_TYPE_WORDS = new Set([
    'dentist', 'dentists', 'clinic', 'clinics', 'doctor', 'doctors',
    'restaurant', 'restaurants', 'cafe', 'cafes', 'salon', 'salons',
    'spa', 'store', 'stores', 'shop', 'shops', 'boutique',
    'retailer', 'retailers', 'consultant', 'consultants', 'agency',
    'agencies', 'gym', 'gyms', 'hotel', 'hotels', 'school',
    'schools', 'vet', 'vets', 'veterinary', 'pharmacy',
    'pharmacies', 'business', 'businesses', 'company', 'companies',
    'brand', 'brands', 'ecommerce', 'fashion', 'furniture',
    'practice', 'practices', 'barber', 'barbers', 'lawyer',
    'lawyers', 'tutor', 'tutors', 'florist', 'florists',
  ]);
  const beneficiary = tokens.some((t, i) => t.lower === 'for'
    && tokens.slice(i + 1, i + 5)
      .some((x) => BUSINESS_TYPE_WORDS.has(x.lower)));
  const supportFrame = ['support', 'supports', 'handle', 'handles',
    'provide', 'provides'].some((w) => wordSet.has(w));
  const modalFrame = tokens.length > 1
    && ['can', 'could', 'does', 'do', 'will', 'is', 'are']
      .includes(tokens[0].lower)
    && !['i', 'we'].includes(tokens[1].lower);
  const productTenant = records.some(
    (r) => r.kind === 'plan' || r.kind === 'feature');
  const capabilityKinds = new Set<string>();
  // Language-count and multi-business account asks are the same
  // capability class with their own facet words (jan2 hunt):
  // "How many languages do you support, and does it include
  // Roman Urdu?" and "We run a restaurant and a clothing shop.
  // Can one BurFlow account handle both?" Neither carries a
  // booking/commerce facet word or a "for a …" beneficiary, so
  // both handed off whole. Their shapes are explicit enough to
  // mint without the modal/beneficiary frame: a language word,
  // or an account/workspace word beside two business types /
  // a multiple-business word.
  const businessTypeIdxs = tokens
    .map((t, i) => (BUSINESS_TYPE_WORDS.has(t.lower) ? i : -1))
    .filter((i) => i >= 0);
  const distinctBusinessTypes = new Set(
    businessTypeIdxs.map((i) => stem(tokens[i].lower)));
  const multiBusinessShape = productTenant
    && ['account', 'workspace', 'workspaces'].some(
      (w) => wordSet.has(w))
    && (distinctBusinessTypes.size >= 2
      || ['multiple', 'both', 'several', 'two', 'many']
        .some((w) => wordSet.has(w)));
  const languageShape = productTenant
    && ['language', 'languages'].some((w) => wordSet.has(w));
  if (productTenant && (((modalFrame || supportFrame)
    && (beneficiary || supportFrame))
    || multiBusinessShape || languageShape)) {
    const CAPABILITY_CONCEPTS: Array<[string, string[], string[]]> = [
      ['booking',
        ['book', 'booking', 'appointment', 'appointments',
          'reservation', 'reservations', 'reserve', 'reserving'],
        ['book', 'booking', 'appointment', 'reservation', 'table']],
      ['commerce',
        ['sell', 'selling', 'checkout'],
        ['sell', 'selling', 'product', 'store', 'shop',
          'commerce', 'checkout', 'order']],
      ...(languageShape ? [[
        'language',
        ['language', 'languages'],
        ['language', 'languages', 'roman', 'urdu', 'locale',
          'locales', 'selector'],
      ] as [string, string[], string[]]] : []),
      ...(multiBusinessShape ? [[
        'multi-business',
        ['account', 'workspace', 'workspaces'],
        ['account', 'workspace', 'workspaces', 'multiple',
          'business', 'businesses', 'separate', 'each'],
      ] as [string, string[], string[]]] : []),
    ];
    for (const [kind, facetWords, concepts] of CAPABILITY_CONCEPTS) {
      const anchorIdx = tokens.findIndex(
        (t) => facetWords.includes(t.lower));
      if (anchorIdx < 0) continue;
      // Booking/commerce halves keep the original frame gate;
      // language/multi-business carry their own shape gate.
      if ((kind === 'booking' || kind === 'commerce')
        && !((modalFrame || supportFrame)
          && (beneficiary || supportFrame))) continue;
      // A commerce facet word alone ("sell") needs the
      // beneficiary/support frame checked above; an orders
      // word joins only beside it, never as a lone trigger.
      const conceptSet = new Set(concepts);
      const bound = records.filter((r) => r.kind === 'feature'
        && `${r.title} ${r.statement}`.toLowerCase()
          .split(/[^a-z0-9]+/).filter(Boolean).map(stem)
          .some((w) => conceptSet.has(w)));
      capabilityKinds.add(kind);
      // Language/multi-business asks span two clauses (the
      // count + the named language; the two businesses + the
      // account): anchor every facet token so clause expansion
      // covers both halves and neither tails as a handoff.
      const anchorIdxs = kind === 'language'
        ? tokens.map((t, i) => (facetWords.includes(t.lower)
          || ['roman', 'urdu', 'arabic', 'hindi'].includes(t.lower)
          ? i : -1)).filter((i) => i >= 0)
        : kind === 'multi-business'
          ? [...new Set([...businessTypeIdxs, anchorIdx])]
            .sort((a, b) => a - b)
          : [anchorIdx];
      pushFacet({
        intent: 'features', policyTopic: null, bookingKind: null,
        anchorIdxs, quantity: null,
        conceptWords: concepts,
        candidateIds: bound.slice(0, 40).map((r) => r.id),
        facetKey: `capability-${kind}`,
      });
    }
  }

  // Policy topics (incl. sale / registration / faulty concepts).
  for (const [word, topic] of POLICY_TOPIC_WORDS) {
    if (!wordSet.has(word) || input.isCommerceNoun(word)) continue;
    const existing = facets.find((f) => f.intent === 'policy'
      && f.policyTopic === topic);
    if (existing) {
      // Same topic named again in another clause ("shipping …
      // dispatch kab hota hai"): one facet, anchors in both
      // clauses, so neither clause tails as unresolved.
      existing.anchorIdxs.push(idxOf(word));
      existing.anchorIdxs.sort((a, b) => a - b);
      continue;
    }
    pushFacet({
      intent: 'policy', policyTopic: topic, bookingKind: null,
      anchorIdxs: [idxOf(word)], quantity: null,
      conceptWords: POLICY_CONCEPT_WORDS[topic ?? 'other'] ?? [],
    });
  }
  // Wrong-size concept: size + wrong/ghalat in one clause binds
  // the exchange facet, and suppresses sizing for that clause.
  const wrongSizeClauses: Array<[number, number]> = [];
  tokens.forEach((t, i) => {
    if (t.lower !== 'size' && t.lower !== 'sizes') return;
    const near = tokens.slice(Math.max(0, i - 3), i + 4)
      .some((x) => ['wrong', 'ghalat', 'galat'].includes(x.lower));
    if (!near) return;
    wrongSizeClauses.push(clauseRange(message, tokens, i));
    pushFacet({
      intent: 'policy', policyTopic: 'exchange', bookingKind: null,
      anchorIdxs: [i], quantity: null,
      conceptWords: POLICY_CONCEPT_WORDS.exchange,
    });
  });

  // Plan-pricing / trial facet: one ladder subrequest however
  // many pricing words name it.
  const pricingIdxs = tokens
    .map((t, i) => ([...PLAN_PRICING_WORDS].includes(t.lower) ? i : -1))
    .filter((i) => i >= 0);
  const planRecords = records.filter((r) => r.kind === 'plan');
  if (pricingIdxs.length) {
    pushFacet({
      intent: 'plan-pricing', policyTopic: null, bookingKind: null,
      anchorIdxs: pricingIdxs, quantity: null, conceptWords: [],
    });
  } else if (!facets.length && !input.commerceMatch
    && planRecords.length
    && !records.some((r) => r.kind === 'product' || r.kind === 'service')) {
    // Bare price ask where plans are the only priced kind
    // ("How much does it cost?" on a SaaS homepage): the ladder
    // is the price answer. With products/services listed a bare
    // cost ask stays ambiguous and does not bind here.
    const costIdx = tokens.findIndex((t) =>
      ['cost', 'price', 'kitna', 'kitne', 'kitni'].includes(t.lower));
    if (costIdx >= 0) {
      pushFacet({
        intent: 'plan-pricing', policyTopic: null, bookingKind: null,
        anchorIdxs: [costIdx], quantity: null, conceptWords: [],
      });
    }
  }

  // Booking facet: kind noun wins; a bare book/schedule verb
  // takes the listed booking kind when exactly one exists,
  // else appointment (the generic booking class the validator
  // capability-gates). Trial facet covers "trial or demo".
  const trialPresent = wordSet.has('trial');
  let bookingKind: FacetAnchor['bookingKind'] = null;
  let bookingIdx = -1;
  for (const [word, kind] of BOOKING_KIND_WORDS) {
    if (!wordSet.has(word)) continue;
    if (kind === 'demo' && trialPresent) continue;
    bookingKind = kind;
    bookingIdx = idxOf(word);
    break;
  }
  if (!bookingKind) {
    const bookIdx = tokens.findIndex((t) =>
      ['book', 'booking', 'schedule'].includes(t.lower));
    const tableIdx = idxOf('table');
    if (bookIdx >= 0 && tableIdx >= 0
      && Math.abs(tableIdx - bookIdx) <= 3) {
      bookingKind = 'table';
      bookingIdx = tableIdx;
    } else if (bookIdx >= 0) {
      const listedKinds = [...new Set(records
        .filter((r) => r.kind === 'booking-option')
        .map((r) => (r.kind === 'booking-option' ? r.bookingKind : null))
        .filter(Boolean))];
      bookingKind = listedKinds.length === 1
        ? listedKinds[0] as FacetAnchor['bookingKind']
        : 'appointment';
      bookingIdx = bookIdx;
    }
  }
  if (bookingKind && bookingIdx >= 0
    && !capabilityKinds.has('booking')) {
    pushFacet({
      intent: 'booking', policyTopic: null, bookingKind,
      anchorIdxs: [bookingIdx], quantity: null, conceptWords: [],
    });
  }

  // Sizing facet, suppressed where wrong-size already bound the
  // clause to exchange.
  const sizingIdx = tokens.findIndex((t) => SIZING_WORDS.has(t.lower));
  if (sizingIdx >= 0
    && !wrongSizeClauses.some(([a, b]) => sizingIdx >= a && sizingIdx <= b)
    && !facets.some((f) => f.policyTopic === 'exchange'
      && f.anchorIdxs.some((i) => {
        const [a, b] = clauseRange(message, tokens, i);
        return sizingIdx >= a && sizingIdx <= b;
      }))) {
    pushFacet({
      intent: 'sizing', policyTopic: null, bookingKind: null,
      anchorIdxs: [sizingIdx], quantity: null, conceptWords: [],
    });
  }

  // Basket/quantity facet with no listed commerce match: a buy
  // ask with a stated quantity or a total. On a non-commerce
  // tenant the validator capability-gates it; on a commerce
  // tenant the executor states not-listed. Never a price guess.
  if (!input.commerceMatch && !capabilityKinds.has('commerce')) {
    const buyIdx = tokens.findIndex((t) =>
      ['buy', 'order', 'purchase', 'khareedna', 'kharidna', 'sell']
        .includes(t.lower));
    // Quantity scan: Roman Urdu 'do' (two) is also the English
    // auxiliary ("do you sell") — it counts only when no
    // pronoun follows it.
    const quantityToken = tokens
      .map((t, i) => (t.lower === 'do' && tokens[i + 1]
        && ['you', 'we', 'they', 'he', 'she', 'it']
          .includes(tokens[i + 1].lower)
        ? null : quantityOf(t)))
      .find((q) => q !== null) ?? null;
    // "What products do you sell?" is a listing ask, not a
    // basket facet — listing words suppress the sell trigger.
    const listingAsk = ['products', 'services', 'list', 'offer',
      'offers', 'menu', 'treatments', 'courses']
      .some((w) => wordSet.has(w));
    const sellTrigger = tokens[buyIdx]?.lower === 'sell' && !listingAsk;
    if (buyIdx >= 0 && (wordSet.has('total') || sellTrigger
      || (quantityToken !== null && tokens[buyIdx].lower !== 'sell'))) {
      const totalIdx = idxOf('total');
      pushFacet({
        intent: 'quantity-total', policyTopic: null, bookingKind: null,
        anchorIdxs: totalIdx >= 0 && totalIdx !== buyIdx
          ? [buyIdx, totalIdx].sort((a, b) => a - b) : [buyIdx],
        quantity: quantityToken, conceptWords: [],
      });
    }
  }

  // Compound second-facet class (2027-01-02 21:53 PKT hunt):
  // "book a table for 4 Friday 8pm, and do you have vegan
  // options?" captured the booking and ignored the vegan half.
  // The planner minted facets only for policy/plan/booking/
  // sizing/quantity concepts, so a dietary/menu attribute
  // question — and a price question naming a service by a
  // non-head title token ("how much is a checkup?" beside an
  // appointment booking) — tailed as an unresolved handoff,
  // which blocks the canary serve gate and leaves the legacy
  // partial standing. Both halves are facets now: each binds
  // listed records when they state it, and an empty binding
  // renders honest not-listed, never silence. Capability-
  // question frames are excluded — there the facet words ask
  // what the product does for other businesses, not this one.
  if (!capabilityKinds.size) {
    // Dietary / menu-attribute facet (intent 'availability').
    // Positive attributes match the attribute word itself;
    // free-from attributes match only a free-from statement in
    // the record ("contains gluten" must never answer a
    // gluten-free ask, "vegetarian" never a vegan ask).
    const DIETARY_CONCEPTS: Array<{
      key: string; triggers: string[]; recordRe: RegExp;
    }> = [
      { key: 'vegan', triggers: ['vegan'], recordRe: /\bvegan\b/i },
      { key: 'vegetarian', triggers: ['vegetarian'],
        recordRe: /\bvegetarian\b/i },
      { key: 'halal', triggers: ['halal'], recordRe: /\bhalal\b/i },
      { key: 'kosher', triggers: ['kosher'], recordRe: /\bkosher\b/i },
      { key: 'gluten-free', triggers: ['gluten', 'gluten-free'],
        recordRe: /\bgluten[-\s]free\b/i },
      { key: 'dairy-free',
        triggers: ['dairy', 'dairy-free', 'lactose', 'lactose-free'],
        recordRe: /\b(?:dairy|lactose)[-\s]free\b/i },
      { key: 'nut-free', triggers: ['nut-free', 'peanut-free'],
        recordRe: /\b(?:nut|peanut)[-\s]free\b/i },
      { key: 'allergy',
        triggers: ['allergy', 'allergies', 'allergic', 'allergen'],
        recordRe: /\ballerg(?:y|ies|en|ens)\b/i },
    ];
    const recordText = (r: TypedRecord): string => {
      if (r.kind === 'product' || r.kind === 'service') {
        return `${r.title} ${r.description ?? ''}`;
      }
      if (r.kind === 'feature') return `${r.title} ${r.statement}`;
      return r.title;
    };
    for (const concept of DIETARY_CONCEPTS) {
      const anchorIdxs = tokens
        .map((t, i) => (concept.triggers.includes(t.lower) ? i : -1))
        .filter((i) => i >= 0);
      if (!anchorIdxs.length) continue;
      const bound = records.filter((r) =>
        (r.kind === 'product' || r.kind === 'service'
          || r.kind === 'feature')
        && concept.recordRe.test(recordText(r)));
      pushFacet({
        intent: 'availability', policyTopic: null, bookingKind: null,
        anchorIdxs, quantity: null, conceptWords: [concept.key],
        candidateIds: bound.slice(0, 40).map((r) => r.id),
        facetKey: `dietary-${concept.key}`,
      });
    }

    // Price-question facet: a price ask in its own clause that
    // names a listed service/product by any distinctive title
    // token, where title binding found no commerce match
    // (head-noun rule) and no plan/policy facet owns the
    // clause. Superlative asks keep the selection shortcut.
    const hasSelection = [...CHEAPEST_WORDS, ...MOST_EXPENSIVE_WORDS]
      .some((w) => wordSet.has(w))
      || (wordSet.has('expensive') && wordSet.has('most'));
    const priceIdx = tokens.findIndex((t) =>
      ['price', 'cost', 'charges', 'kitna', 'kitne', 'kitni', 'much']
        .includes(t.lower));
    if (!input.commerceMatch && !hasSelection && priceIdx >= 0
      && !facets.some((f) => f.intent === 'plan-pricing')) {
      const [clauseStart, clauseEnd] = clauseRange(
        message, tokens, priceIdx);
      const clauseTokens = tokens.slice(clauseStart, clauseEnd + 1);
      const clauseOwned = clauseTokens.some((t) =>
        POLICY_TOPIC_WORDS.some(([w]) => w === t.lower)
        || BOOKING_KIND_WORDS.some(([w]) => w === t.lower)
        || ['book', 'booking', 'schedule'].includes(t.lower));
      if (!clauseOwned) {
        const clauseStems = new Map(
          clauseTokens.map((t) => [stem(t.lower), t]));
        const generic = new Set([
          'service', 'product', 'menu', 'dish', 'item', 'option',
          'price', 'cost', 'charge', 'much', 'many',
        ]);
        const bound: TypedRecord[] = [];
        const overlapIdxs: number[] = [];
        for (const record of records) {
          if (record.kind !== 'service' && record.kind !== 'product') {
            continue;
          }
          const hit = titleTokens(record.title).find((w) =>
            w.length >= 3 && !generic.has(w) && clauseStems.has(w));
          if (!hit) continue;
          bound.push(record);
          overlapIdxs.push(
            tokens.findIndex((t) => t === clauseStems.get(hit)));
        }
        if (bound.length) {
          pushFacet({
            intent: 'price', policyTopic: null, bookingKind: null,
            anchorIdxs: [...new Set([priceIdx, ...overlapIdxs])]
              .sort((a, b) => a - b),
            quantity: null, conceptWords: [],
            candidateIds: bound.slice(0, 5).map((r) => r.id),
            facetKey: 'compound-price',
          });
        }
      }
    }
  }

  // Cooling discovery: heat concept + listed cooling products,
  // no record named — list the cooling kind set from records.
  if (!input.commerceMatch && !facets.length) {
    const heatIdx = tokens.findIndex((t) => HEAT_WORDS.has(t.lower));
    if (heatIdx >= 0) {
      const cooling = records.filter((r) => r.kind === 'product'
        && titleTokens(r.title).some((t) => t === 'cooling' || t === 'cool'));
      if (cooling.length) {
        pushFacet({
          intent: 'general-info', policyTopic: null, bookingKind: null,
          anchorIdxs: [heatIdx], quantity: null, conceptWords: [],
          candidateIds: cooling.slice(0, 40).map((r) => r.id),
        });
      }
    }
  }
  return facets;
}

// Intent/question/filler tokens a bound span may absorb so the
// visitor's own question words never become handoff tails
// ("View Pricing", "Kya shipping free hai", "How fast …").
const ABSORB_WORDS = new Set([
  ...INTENT_COVER_WORDS, ...COVER_FILLER_WORDS,
  'view', 'see', 'check', 'show', 'what', 'are', 'your', 'yours',
  'how', 'fast', 'long', 'when', 'where', 'why', 'does', 'did',
  'can', 'could', 'should', 'choose', 'free', 'there', 'any',
  'koi', 'chal', 'rahi', 'raha', 'kab', 'khatam', 'hogi', 'hoga',
  'gaya', 'gayi', 'aaya', 'aa', 'to', 'agar', 'product', 'item',
  'cheez', 'policy', 'charges', 'charge', 'din', 'mein', 'kab',
  'hota', 'hoti', 'milega', 'milta', 'liye', 'ke', 'is', 'it',
  'do', 'you', 'we', 'offer', 'offers', 'want', 'make', 'get',
  'give', 'tell', 'about', 'with', 'from', 'this', 'that',
  'link', 'bhai', 'bro', 'travel', 'kuch', 'saath', 'bane', 'ga',
  'pack', 'sell', 'plus',
]);

/**
 * Build a validator-shaped plan from candidate records only.
 * Exported for tests; the shadow runner is the production caller.
 */

/**
 * Safety preemption (hunt 20:53/21:53 PKT 2027-01-02,
 * CRITICAL): the typed canary replaces the legacy answer
 * whole, so a safety/emergency message must never be
 * typed-served — legacy owns the urgent steer (emergency
 * intercept). The planner emits an out-of-scope plan for
 * this class; its decline segment is non-servable, so the
 * canary serve gate leaves the legacy safety reply standing
 * and no sales card can overwrite it. Hypothetical
 * product-safety info asks ("is it non-toxic if my dog
 * licks it?") are not events and stay typed-eligible.
 */
const SAFETY_PREEMPT_RE = new RegExp([
  // Ingestion / poisoning event (past-tense event verbs).
  String.raw`\b(ate|has eaten|swallowed|ingested|licked up|drank|got into|chewed (open|through|up)|took too many|overdosed|been poisoned|is choking|choking on|kha liya|nigal liya|zeher kha)\b`,
  // Red-flag / urgent symptoms (mirrors emergency intercept).
  String.raw`\bchest (pain|pressure|tightness)\b`,
  String.raw`\b(can'?t|cannot|unable to|difficulty|trouble) breathe\b|\bshortness of breath\b`,
  String.raw`\b(severe|intense|unbearable|excruciating)\b[^.]{0,30}\b(pain|ache|toothache)\b`,
  String.raw`\b(pain|ache|toothache)\b[^.]{0,40}\b(swelling|swollen|fever|bleeding)\b`,
  String.raw`\b(bleeding heavily|heavy bleeding|still bleeding|vomiting blood|coughing up blood)\b`,
  String.raw`\b(severe )?allergic reaction\b|\banaphyla\w*\b`,
  String.raw`\b(unconscious|not breathing|seizure|fainted|collapsed|passed out)\b`,
  String.raw`\bknocked[\s-]?out\b[^.]{0,25}\btooth\b`,
  String.raw`\b(shadeed dard|seene mein dard|saans nahi aa raha|tez bukhar)\b`,
].join('|'), 'i');

export function isSafetyPreemptMessage(message: string): boolean {
  const m = (message || '').toLowerCase();
  if (!SAFETY_PREEMPT_RE.test(m)) return false;
  // Negated ingestion event is not an event.
  if (/\b(did ?n'?t|has ?n'?t|never|nahi|nahin)\b[^.]{0,24}\b(eat|ate|swallow\w*|ingest\w*|lick\w*|kha|nigal)\b/.test(m)
    && !/\b(chest pain|severe|bleeding|allergic|choking|seizure|unconscious)\b/.test(m)) {
    return false;
  }
  return true;
}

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
  // Safety first, before any listing/commerce binding: an
  // emergency message plans out-of-scope so the canary can
  // never replace the legacy urgent steer with sales.
  if (isSafetyPreemptMessage(message)) {
    const content = contentTokensOf(message);
    const span = content.length
      ? spanOf(message, content[0].start, content[content.length - 1].end)
      : spanOf(message, 0, Math.max(1, message.length));
    return {
      version: 1, language,
      subrequests: [{
        id: 's1', span, intent: 'out-of-scope', candidateIds: [],
        quantity: null, variant: null, policyTopic: null,
        bookingKind: null, negated: false, confidence: 0.95,
      }],
      unresolvedSpans: [],
    };
  }
  // Bound records + negation scope, computed once: the listing
  // shortcut and the facet flow must agree on what is negated.
  const earlyMatches = matchRecords(message, tokens, records);
  const negationByMatch = new Map<PlannedMatch, NegationInfo>(
    earlyMatches.map((m) => [
      m, negationForMatch(message, tokens, m, earlyMatches),
    ]));
  const negatedRecordIds = new Set(
    earlyMatches
      .filter((m) => negationByMatch.get(m)?.negated)
      .flatMap((m) => m.records.map((r) => r.id)));
  const negatedSpans = earlyMatches
    .map((m) => negationByMatch.get(m))
    .filter((n): n is NegationInfo => !!n?.negated);
  // Commerce context: a superlative/price/buy ask makes "phone"
  // (and "email") a product noun, never a contact-policy facet
  // (gate D: "cheapest phone?" handed off on phone->contact).
  const commerceContext = [...CHEAPEST_WORDS, ...MOST_EXPENSIVE_WORDS]
    .some((w) => wordSet.has(w))
    || ['price', 'buy', 'order', 'purchase', 'kitna', 'kitne',
      'kitni', 'sasta', 'sasti', 'cost', 'much']
      .some((w) => wordSet.has(w));
  const isCommerceNoun = (w: string) =>
    commerceContext && (w === 'phone' || w === 'email');
  const hasPolicyFacet = POLICY_TOPIC_WORDS.some(
    ([w]) => wordSet.has(w) && !isCommerceNoun(w));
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
  // Private/other-tenant data ask: decline whole, before any
  // listing word ("customer list") can bind this business's own
  // records as if they were the answer (injection class).
  if (isPrivateDataAsk(wordSet)) {
    const content = contentTokensOf(message);
    const span = content.length
      ? spanOf(message, content[0].start, content[content.length - 1].end)
      : spanOf(message, 0, Math.max(1, message.length));
    return {
      version: 1, language,
      subrequests: [{
        id: 's1', span, intent: 'out-of-scope', candidateIds: [],
        quantity: null, variant: null, policyTopic: null,
        bookingKind: null, negated: false, confidence: 0.9,
      }],
      unresolvedSpans: [],
    };
  }
  const commerceMatch = earlyMatches.some((m) =>
    (m.record.kind === 'product' || m.record.kind === 'service')
    && !negationByMatch.get(m)?.negated);
  const facets = detectFacets({
    message, tokens, wordSet, records, commerceMatch, isCommerceNoun,
  });
  // A plan-pricing facet alone does not block the superlative
  // shortcut ("cheapest plan"); every other facet does, so no
  // facet is swallowed by a whole-message listing span.
  const blockingFacets = facets.filter(
    (f) => f.intent !== 'plan-pricing');
  if (!hasPolicyFacet && !blockingFacets.length) {
    const featureRecords = records.filter((r) => r.kind === 'feature');
    const serviceRecords = records.filter((r) => r.kind === 'service');
    const productRecords = records.filter((r) => r.kind === 'product');
    const planRecords = records.filter((r) => r.kind === 'plan');
    let bound: TypedRecord[] = [];
    let budget: PlanSubrequest['budget'] = null;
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
      // Category binding (gate D): when the ask names a
      // category ("cheapest phone/laptop/sofa"), only records
      // in that category rank — an accessory never wins a
      // device ask, and no category record means an honest
      // handoff (empty candidate set), never the accessory.
      intent = 'compare';
      // Category words live in the superlative's own clause: a
      // compound second facet ("...and what does it include?")
      // must not supply the category head — "include" ranked
      // an empty set and handed off the whole ask (jan2 hunt).
      const superlativeIdx = tokens.findIndex((t) =>
        CHEAPEST_WORDS.has(t.lower) || MOST_EXPENSIVE_WORDS.has(t.lower)
        || t.lower === 'expensive' || t.lower === 'kam');
      const [catClauseStart, catClauseEnd] = superlativeIdx >= 0
        ? clauseRange(message, tokens, superlativeIdx)
        : [0, tokens.length - 1];
      const categoryTokens = tokens
        .filter((t, i) => i >= catClauseStart && i <= catClauseEnd
          && !SUPERLATIVE_INTENT_WORDS.has(t.lower)
          && !/^\d+$/.test(t.lower)
          && !negatedSpans.some(
            (s) => t.start >= s.start && t.end <= s.end))
        .map((t) => stem(t.lower));
      const categoryHead = categoryTokens[categoryTokens.length - 1];
      // Visitor-stated price bound ("cheapest product under
      // A$20", "sab se sasta 500 se kam"): the bound words are
      // intent vocabulary above, so the category survives; the
      // amount itself rides the plan as the visitor's own
      // number (validator checks it against the span) and the
      // executor ranks listed prices against it.
      const budgetMatch = /\b(under|below|less than|within|up to|max(?:imum)?)\s*(A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP)?\s?(\d[\d,]*(?:\.\d{1,2})?)/i
        .exec(message);
      const BUDGET_CURRENCY: Record<string, string> = {
        'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD',
        '€': 'EUR', '£': 'GBP',
        AUD: 'AUD', USD: 'USD', EUR: 'EUR', GBP: 'GBP',
      };
      budget = budgetMatch ? {
        cents: Math.round(
          Number(budgetMatch[3].replace(/,/g, '')) * 100),
        currency: budgetMatch[2]
          ? BUDGET_CURRENCY[budgetMatch[2].toUpperCase()]
            ?? BUDGET_CURRENCY[budgetMatch[2]] ?? null
          : null,
        exclusive: /^(under|below|less)/i.test(budgetMatch[1]),
      } : null;
      // "Cheapest paid plan/service": paid restricts the ranked
      // pool to records with a priced option above zero — the
      // Free plan / free Discovery Call must not win a paid ask.
      const paidOnly = wordSet.has('paid');
      const hasPaidOption = (r: TypedRecord) =>
        'options' in r && Array.isArray(r.options)
        && r.options.some((o: { priceCents: number | null }) =>
          typeof o.priceCents === 'number' && o.priceCents > 0);
      if (categoryHead) {
        let pool = [...serviceRecords, ...productRecords, ...planRecords];
        if ([...SERVICE_LISTING_WORDS].some((w) => wordSet.has(w))) {
          pool = serviceRecords;
        } else if ([...PRODUCT_LISTING_WORDS]
          .some((w) => wordSet.has(w))) {
          pool = productRecords;
        } else if (wordSet.has('plan') || wordSet.has('plans')) {
          pool = planRecords;
        }
        bound = pool.filter((r) => recordInCategory(r, categoryHead));
        const modifiers = categoryTokens.slice(0, -1);
        if (modifiers.length && bound.length) {
          const narrowed = bound.filter((r) => titleTokens(r.title)
            .some((t) => modifiers.some(
              (mod) => categoryTokenMatches(t, mod))));
          if (narrowed.length) bound = narrowed;
        }
        bound = bound.filter((r) => !negatedRecordIds.has(r.id));
        if (paidOnly) bound = bound.filter(hasPaidOption);
        if (!bound.length) {
          // Asked category is not listed: compare over an empty
          // set -> executor handoff. Never rank accessories.
          const content = contentTokensOf(message);
          const span = content.length
            ? spanOf(message, content[0].start,
              content[content.length - 1].end)
            : spanOf(message, 0, Math.max(1, message.length));
          return {
            version: 1, language,
            subrequests: [{
              id: 's1', span, intent: 'compare', candidateIds: [],
              quantity: null, variant: null, policyTopic: null,
              bookingKind: null, negated: false, selection,
              confidence: 0.8,
            }],
            unresolvedSpans: [],
          };
        }
      } else if ([...SERVICE_LISTING_WORDS].some((w) => wordSet.has(w))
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
        const named = earlyMatches
          .filter((m) => !negationByMatch.get(m)?.negated)
          .map((m) => m.record)
          .filter((r) => r.kind === 'service'
            || r.kind === 'product' || r.kind === 'plan');
        if (named.length) bound = named;
        else if (pricedKinds.length === 1) bound = pricedKinds[0];
      }
      if (paidOnly) bound = bound.filter(hasPaidOption);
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
    bound = bound.filter((r) => !negatedRecordIds.has(r.id));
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
          budget: intent === 'compare' ? budget : null,
          confidence: 0.8,
        }],
        unresolvedSpans: [],
      };
    }
  }

  const matches = earlyMatches;
  const subrequests: PlanSubrequest[] = [];
  const covered: PlanSpan[] = [];
  const anchorIdxsBySub = new Map<PlanSubrequest, number[]>();
  const facetKeyBySub = new Map<PlanSubrequest, string>();

  const push = (
    span: PlanSpan,
    intent: PlanSubrequest['intent'],
    extra: Partial<PlanSubrequest>,
    anchorIdxs?: number[],
  ): PlanSubrequest | null => {
    if (subrequests.length >= 6) return null;
    if (covered.some((c) => span.start < c.end && c.start < span.end)) {
      return null;
    }
    const sub: PlanSubrequest = {
      id: `s${subrequests.length + 1}`, span, intent,
      candidateIds: [], quantity: null, variant: null,
      policyTopic: null, bookingKind: null, negated: false,
      confidence: 0.8, ...extra,
    };
    subrequests.push(sub);
    covered.push(span);
    const anchorIdx = tokens.findIndex((t) => t.start >= span.start);
    anchorIdxsBySub.set(sub, anchorIdxs
      ?? [anchorIdx >= 0 ? anchorIdx : tokens.length - 1]);
    return sub;
  };

  // Sizing subject vs basket line (jan2 hunt): "Which cooling
  // vest size should I get, and what is the total for one vest
  // plus one cooling mat?" names the vest twice — once as the
  // sizing subject, once as a quantity basket line. Minting a
  // price subrequest for the sizing mention quoted both vest
  // options and broke the basket aggregate. When the same
  // record also has a quantity-bearing mention outside the
  // sizing clause, the sizing-clause mention is the sizing
  // facet's subject only; the sizing span covers it.
  const sizingFacet = facets.find((f) => f.intent === 'sizing');
  const sizingClauseBounds = sizingFacet
    ? (() => {
      const [a, b] = clauseRange(
        message, tokens, sizingFacet.anchorIdxs[0]);
      return [tokens[a].start, tokens[b].end] as const;
    })()
    : null;
  // Attribute yes/no about a named product/service (hunt
  // 21:53 PKT 2027-01-02): "Is the cooling vest waterproof?
  // Can my dog swim in it?" Legacy answered with another
  // product's attribute line (waterproof seat cover) + the
  // vest price. Typed had no attribute class at all, so the
  // vest bound as a price ask and the attribute words tailed
  // as an unresolved handoff — canary fell back to legacy.
  // Class fix: an attribute-concept word in the same clause
  // as a named commerce record (or a pronoun clause beside
  // exactly one named record) converts that record's
  // subrequest to intent 'attribute', span covering the
  // concept clause(s); the executor verdicts from that
  // record alone. A price/buy word or another facet anchor
  // in the concept clause keeps the existing intent (the
  // attribute facet then stays unresolved, never guessed).
  const attributeInfo = (() => {
    const concepts = attributeConceptsInText(message);
    if (!concepts.length) return null;
    // Concept token anchors by phrase position, so multiword
    // asks ("machine wash", "chew through") anchor too.
    const lowerMessage = message.toLowerCase();
    const conceptIdxs = [...new Set(concepts.flatMap((concept: AttributeConcept) =>
      concept.ask.flatMap((phrase: string) => {
        const re = new RegExp(`\\b${
          phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            .replace(/[\s-]+/g, '[\\s-]+')}\\b`, 'g');
        return [...lowerMessage.matchAll(re)].map((hit) =>
          tokens.findIndex((t) => t.end > (hit.index ?? 0)));
      })))]
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    if (!conceptIdxs.length) return null;
    const conceptClauses = conceptIdxs.map(
      (i) => clauseRange(message, tokens, i));
    const inConceptClause = (idx: number) => conceptClauses.some(
      ([a, b]) => idx >= a && idx <= b);
    const priceClass = new Set([
      'price', 'cost', 'total', 'buy', 'order', 'purchase',
      'checkout', 'kitna', 'kitne', 'kitni', 'charges',
    ]);
    if (tokens.some((t, i) => inConceptClause(i)
      && priceClass.has(t.lower))) return null;
    if (facets.some((f) => f.anchorIdxs.some(inConceptClause))) {
      return null;
    }
    const commerce = matches.filter((m) =>
      (m.record.kind === 'product' || m.record.kind === 'service')
      && m.quantity === null
      && !negationByMatch.get(m)?.negated);
    if (!commerce.length) return null;
    const inClause = commerce.filter((m) => {
      const idx = tokens.findIndex((t) => t.start >= m.spanStart);
      return idx >= 0 && inConceptClause(idx);
    });
    const targets = inClause.length ? inClause
      : commerce.length === 1 ? commerce : [];
    if (!targets.length) return null;
    const spanStart = Math.min(
      ...targets.map((m) => m.spanStart),
      ...conceptIdxs.map((i) => tokens[i].start));
    const spanEnd = Math.max(
      ...targets.map((m) => m.spanEnd),
      ...conceptIdxs.map((i) => tokens[i].end));
    return {
      match: targets[0],
      candidateIds: [...new Set(
        targets.flatMap((m) => m.records.map((r) => r.id)))].slice(0, 5),
      anchors: [...new Set([
        ...conceptIdxs,
        tokens.findIndex((t) => t.start >= targets[0].spanStart),
      ])].filter((i) => i >= 0).sort((a, b) => a - b),
      spanStart, spanEnd,
    };
  })();
  for (const m of matches) {
    if (sizingClauseBounds && m.quantity === null
      && (m.record.kind === 'product' || m.record.kind === 'service')
      && m.spanStart >= sizingClauseBounds[0]
      && m.spanEnd <= sizingClauseBounds[1]
      && (matches.some((o) => o !== m && o.quantity !== null
        && o.records.some(
          (r) => m.records.some((x) => x.id === r.id)))
        // Sizing-only ask ("My dog is 8kg, which vest size?"):
        // no price/total/buy intent anywhere, so the subject
        // mention is not a price ask either — quoting options
        // beside the sizing answer left measurement tails.
        || !['price', 'cost', 'total', 'buy', 'order', 'purchase',
          'kitna', 'kitne', 'kitni', 'charges']
          .some((w) => wordSet.has(w)))) {
      continue;
    }
    const negation = negationByMatch.get(m);
    if (negation?.negated && m.record.kind !== 'policy') {
      // Negated record: cover the whole negated facet (cue +
      // intent words) as a negated subrequest; the executor
      // acknowledges and quotes nothing for it (gate D).
      push(spanOf(message, negation.start, negation.end), 'price', {
        candidateIds: m.records.slice(0, 5).map((r) => r.id),
        negated: true,
      });
      continue;
    }
    if (attributeInfo && m === attributeInfo.match) {
      push(
        spanOf(message, attributeInfo.spanStart, attributeInfo.spanEnd),
        'attribute',
        { candidateIds: attributeInfo.candidateIds },
        attributeInfo.anchors,
      );
      continue;
    }
    const span = spanOf(message, m.spanStart, m.spanEnd);
    if (m.record.kind === 'plan'
      && facets.some((f) => f.intent === 'plan-pricing')) {
      // Ladder facet covers the whole plan set; a single named
      // plan ("free trial") must not shrink it to one rung.
      continue;
    }
    if (m.record.kind === 'plan'
      && span.text.trim().toLowerCase() === 'free') {
      // "free" as adjective of another facet ("free shipping")
      // is not the Free plan naming itself.
      const next = tokens.find((t) => t.start >= m.spanEnd);
      if (next && ['shipping', 'delivery', 'trial', 'demo',
        'returns', 'return', 'exchange', 'refund', 'appointment',
        'reservation'].includes(next.lower)) continue;
    }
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

  // Facet minting (jan2): every detected facet becomes a
  // subrequest whether or not a record is listed, so the
  // validator can capability-gate it and the executor can state
  // not-listed honestly — never a generic handoff for a named
  // facet. Listed records bind as candidates when they exist.
  for (const facet of facets) {
    const existing = subrequests.find((sub) =>
      sub.intent === facet.intent
      && (facet.intent !== 'policy'
        || sub.policyTopic === facet.policyTopic)
      && (facet.intent !== 'booking'
        || sub.bookingKind === facet.bookingKind)
      // A capability-question half binding its own feature
      // records is not represented by an unrelated same-intent
      // match with disjoint candidates.
      && !(facet.facetKey && facet.candidateIds?.length
        && !facet.candidateIds.some(
          (id) => sub.candidateIds.includes(id)))
      // Distinct keyed facets (vegan vs gluten-free halves of
      // one compound ask) never merge into one subrequest —
      // merging would silently drop the unbound half.
      && !(facet.facetKey && facetKeyBySub.has(sub)
        && facetKeyBySub.get(sub) !== facet.facetKey));
    if (existing) {
      // Merge facet anchors into the pre-bound match so clause
      // expansion covers every clause naming the facet ("Do you
      // ship to the UK, and is shipping free there?" — the
      // title match bound only the second clause and the first
      // tailed as an unresolved handoff).
      const anchors = anchorIdxsBySub.get(existing) ?? [];
      anchorIdxsBySub.set(existing,
        [...new Set([...anchors, ...facet.anchorIdxs])]
          .sort((a, b) => a - b));
      continue;
    }
    let candidateIds: string[] = facet.candidateIds ?? [];
    if (facet.intent === 'policy') {
      const topicRecords = records.filter(
        (r) => r.kind === 'policy' && r.topic === facet.policyTopic);
      const statementRecords = topicRecords.length ? [] : records.filter(
        (r) => r.kind === 'policy' && facet.conceptWords.some(
          (w) => r.statement.toLowerCase().includes(w)));
      candidateIds = [...topicRecords, ...statementRecords]
        .slice(0, 5).map((r) => r.id);
    } else if (facet.intent === 'plan-pricing') {
      candidateIds = records.filter((r) => r.kind === 'plan')
        .slice(0, 5).map((r) => r.id);
    } else if (facet.intent === 'booking') {
      candidateIds = records.filter(
        (r) => r.kind === 'booking-option'
          && r.bookingKind === facet.bookingKind)
        .slice(0, 5).map((r) => r.id);
    }
    const anchor = tokens[facet.anchorIdxs[0]];
    if (!anchor) continue;
    const minted = push(
      spanOf(message, anchor.start, anchor.end), facet.intent, {
        candidateIds,
        quantity: facet.quantity,
        policyTopic: facet.policyTopic,
        bookingKind: facet.bookingKind,
      }, facet.anchorIdxs);
    if (minted && facet.facetKey) {
      facetKeyBySub.set(minted, facet.facetKey);
    }
  }

  // Listing/feature facets beside other facets (compound asks):
  // specific listing words only — a bare "product"/"offer" next
  // to a policy facet is that facet's object, not a listing ask.
  const featureRecordsAll = records.filter((r) => r.kind === 'feature');
  const genericFeatureAsk = [...GENERIC_FEATURE_WORDS]
    .some((w) => wordSet.has(w));
  const signalFacetAsk = signalFacetCount(wordSet) >= 2
    || [...STRONG_SIGNAL_WORDS].some((w) => wordSet.has(w));
  if ((genericFeatureAsk || signalFacetAsk)
    && featureRecordsAll.length
    && !subrequests.some((sub) => sub.intent === 'features')) {
    const anchorIdx = tokens.findIndex((t) =>
      GENERIC_FEATURE_WORDS.has(t.lower)
      || STRONG_SIGNAL_WORDS.has(t.lower));
    if (anchorIdx >= 0) {
      push(
        spanOf(message, tokens[anchorIdx].start, tokens[anchorIdx].end),
        'features',
        { candidateIds: featureRecordsAll.slice(0, 40).map((r) => r.id) },
        [anchorIdx],
      );
    }
  }
  const listingFacet = (
    words: string[], kind: TypedRecord['kind'],
  ) => {
    const anchorIdx = tokens.findIndex((t) => words.includes(t.lower));
    if (anchorIdx < 0) return;
    const kindRecords = records.filter((r) => r.kind === kind);
    if (!kindRecords.length) return;
    if (subrequests.some((sub) => sub.intent === 'general-info'
      && sub.candidateIds.length > 1)) return;
    push(
      spanOf(message, tokens[anchorIdx].start, tokens[anchorIdx].end),
      'general-info',
      { candidateIds: kindRecords.slice(0, 40).map((r) => r.id) },
      [anchorIdx],
    );
  };
  // A capability-question half already covers its clause; a
  // listing facet over the same words would split the answer.
  if (!facets.some((f) => f.facetKey === 'capability-booking')
    // A dietary facet already answers the menu-attribute half;
    // a whole-menu listing beside it would present non-matching
    // dishes as part of that answer.
    && !facets.some((f) => f.intent === 'availability')) {
    listingFacet(
      ['services', 'treatments', 'courses', 'menu', 'dishes'], 'service');
  }
  if (!facets.some((f) => f.facetKey === 'capability-commerce')) {
    listingFacet(['products', 'listings'], 'product');
  }

  // Clause span expansion: a facet subrequest covers its whole
  // clause (bounded by neighbouring subrequest spans), so the
  // visitor's question words and the facet's object never become
  // unresolved handoff tails beside a correct answer. Record
  // matches absorb only contiguous intent/question tokens.
  const FACET_EXPAND_INTENTS = new Set([
    'policy', 'booking', 'sizing', 'plan-pricing', 'out-of-scope',
    'features', 'general-info', 'attribute', 'availability',
  ]);
  const orderedSubs = [...subrequests]
    .sort((a, b) => a.span.start - b.span.start);
  const originalSpans = new Map(
    orderedSubs.map((sub) => [sub, { ...sub.span }]));
  orderedSubs.forEach((sub, i) => {
    const expandable = FACET_EXPAND_INTENTS.has(sub.intent)
      || (sub.intent === 'quantity-total' && !sub.candidateIds.length)
      // Facet-minted price question covers its whole clause;
      // title-matched price spans keep match absorption.
      || facetKeyBySub.get(sub) === 'compound-price';
    if (!expandable || sub.negated) return;
    const anchors = anchorIdxsBySub.get(sub) ?? [];
    if (!anchors.length) return;
    // Bound by the previous subrequest's EXPANDED end, not its
    // original span: two facets in one clause partition the gap
    // tokens, never both claim them (spans-overlap invalid).
    const prevEnd = i > 0 ? orderedSubs[i - 1].span.end : 0;
    const nextStart = i < orderedSubs.length - 1
      ? originalSpans.get(orderedSubs[i + 1])!.start : message.length;
    const [clauseStart] = clauseRange(message, tokens, anchors[0]);
    const [, clauseEnd] = clauseRange(
      message, tokens, anchors[anchors.length - 1]);
    // Multi-clause facet (plans + trial): span across clauses
    // only when no other subrequest sits between the anchors.
    const between = orderedSubs.some((other) => other !== sub
      && originalSpans.get(other)!.start >= tokens[anchors[0]].start
      && originalSpans.get(other)!.end
        <= tokens[anchors[anchors.length - 1]].end);
    const startTok = between
      ? clauseRange(message, tokens, anchors[0])[0] : clauseStart;
    const endTok = between
      ? clauseRange(message, tokens, anchors[0])[1] : clauseEnd;
    const start = Math.max(tokens[startTok].start, prevEnd,
      Math.min(sub.span.start, tokens[startTok].start));
    const end = Math.min(tokens[endTok].end, nextStart,
      Math.max(sub.span.end, tokens[endTok].end));
    // Never shrink the original span; never cross a neighbour.
    const finalStart = Math.min(sub.span.start,
      Math.max(start, prevEnd === 0 ? start : prevEnd));
    const finalEnd = Math.max(sub.span.end,
      Math.min(end, nextStart));
    if (finalStart < finalEnd
      && (i === 0 || finalStart >= prevEnd)
      && (i === orderedSubs.length - 1 || finalEnd <= nextStart)) {
      sub.span = spanOf(message, finalStart, finalEnd);
    }
  });
  // Match absorption: contiguous intent/question tokens only.
  for (const sub of orderedSubs) {
    if (FACET_EXPAND_INTENTS.has(sub.intent) || sub.negated) continue;
    let startIdx = tokens.findIndex((t) => t.start >= sub.span.start);
    if (startIdx < 0) startIdx = tokens.length;
    for (let j = startIdx - 1; j >= 0; j -= 1) {
      if (CLAUSE_BOUNDARY_WORDS.has(tokens[j].lower)) break;
      if (!ABSORB_WORDS.has(tokens[j].lower)
        && !/^\d+-pack$/.test(tokens[j].lower)) break;
      if (/[,;.!?]/.test(message.slice(tokens[j].end, sub.span.start))) break;
      if (orderedSubs.some((o) => o !== sub
        && tokens[j].start < o.span.end && o.span.start < sub.span.end)) break;
      sub.span = spanOf(message, tokens[j].start, sub.span.end);
    }
    let endIdx = tokens.findIndex((t) => t.end > sub.span.end);
    if (endIdx < 0) endIdx = tokens.length;
    for (let j = endIdx; j < tokens.length; j += 1) {
      if (CLAUSE_BOUNDARY_WORDS.has(tokens[j].lower)) break;
      if (!ABSORB_WORDS.has(tokens[j].lower)
        && !/^\d+-pack$/.test(tokens[j].lower)) break;
      if (/[,;.!?]/.test(message.slice(sub.span.end, tokens[j].start))) break;
      if (orderedSubs.some((o) => o !== sub
        && sub.span.start < o.span.end && o.span.start < tokens[j].end)) break;
      sub.span = spanOf(message, sub.span.start, tokens[j].end);
    }
  }

  // Intent-only uncovered groups ("price kitni hai" after the
  // price was already answered in another clause) absorb into
  // the nearest preceding subrequest span instead of becoming a
  // handoff tail quoting the visitor's own question words. A
  // price-class group absorbs only when a price-class answer
  // already exists — otherwise it is a real unanswered facet.
  {
    const priceClass = new Set([
      'price', 'cost', 'total', 'kitna', 'kitne', 'kitni', 'charges',
    ]);
    const hasPriceAnswer = subrequests.some((sub) =>
      ['price', 'quantity-total', 'plan-pricing'].includes(sub.intent));
    const uncovered = uncoveredContentTokens(
      message, subrequests.map((sub) => sub.span));
    const groups: Array<typeof uncovered> = [];
    for (const token of uncovered) {
      const last = groups[groups.length - 1];
      if (last && /^\s*[\p{P}]?\s*$/u.test(
        message.slice(last[last.length - 1].end, token.start))) {
        last.push(token);
      } else groups.push([token]);
    }
    for (const group of groups) {
      const words = group.map((t) => t.text.toLowerCase());
      if (!words.every((w) => ABSORB_WORDS.has(w)
        || /^\d+-pack$/.test(w))) continue;
      if (words.some((w) => priceClass.has(w)) && !hasPriceAnswer) continue;
      const groupStart = group[0].start;
      const groupEnd = group[group.length - 1].end;
      // A price-class group ("what is the total for") belongs
      // to a price-class subrequest only: absorbing it into the
      // nearest preceding sizing/policy facet stretched that
      // span over the basket clause and left the basket lines
      // orphaned (jan2 hunt). Prefer the following price line
      // when no price line precedes the group.
      const isPriceClass = words.some((w) => priceClass.has(w));
      const pool = isPriceClass
        ? subrequests.filter((sub) => ['price', 'quantity-total',
          'plan-pricing'].includes(sub.intent))
        : subrequests;
      const preceding = [...pool]
        .filter((sub) => sub.span.end <= groupStart)
        .sort((a, b) => b.span.end - a.span.end)[0];
      const following = [...pool]
        .filter((sub) => sub.span.start >= groupEnd)
        .sort((a, b) => a.span.start - b.span.start)[0];
      if (preceding && !subrequests.some((sub) => sub !== preceding
        && sub.span.start >= preceding.span.end
        && sub.span.end <= groupEnd)) {
        preceding.span = spanOf(message, preceding.span.start, groupEnd);
      } else if (following && !subrequests.some((sub) => sub !== following
        && sub.span.start >= groupStart
        && sub.span.end <= following.span.start)) {
        following.span = spanOf(message, groupStart, following.span.end);
      }
    }
  }

  // Sizing context statement ("My dog is 8kg. Which cooling
  // vest size …?"): the measurement statement before the sizing
  // question is the sizing facet's context, never a quantity
  // and never an unresolved handoff tail quoting the visitor's
  // own pet. Absorb the immediately preceding statement when
  // it carries a measurement (number+unit or a weight word
  // beside a number) and no other subrequest sits inside it.
  for (const sub of subrequests) {
    if (sub.intent !== 'sizing') continue;
    const before = tokens.filter((t) => t.end <= sub.span.start);
    if (!before.length) continue;
    // Statement start: after the last sentence boundary before
    // the final pre-sizing token.
    let stmtStartIdx = 0;
    for (let i = before.length - 1; i > 0; i -= 1) {
      if (/[.!?]/.test(message.slice(before[i - 1].end, before[i].start))) {
        stmtStartIdx = i;
        break;
      }
    }
    const stmt = before.slice(stmtStartIdx);
    if (!stmt.length || stmt.length > 10) continue;
    const hasMeasurement = stmt.some((t, i) =>
      /^\d+(?:\.\d+)?(kg|lb|lbs|cm|mm|inch|inches|g|grams)$/
        .test(t.lower)
      || (['weighs', 'weight', 'kg', 'cm'].includes(t.lower)
        && stmt.some((x) => /^\d+(?:\.\d+)?$/.test(x.lower)))
      || (/^\d+(?:\.\d+)?$/.test(t.lower)
        && ['kg', 'lb', 'lbs', 'cm', 'mm', 'inch', 'inches']
          .includes(stmt[i + 1]?.lower ?? '')));
    if (!hasMeasurement) continue;
    const start = stmt[0].start;
    if (subrequests.some((o) => o !== sub
      && o.span.start >= start && o.span.end <= sub.span.start)) {
      continue;
    }
    sub.span = spanOf(message, start, sub.span.end);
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

/**
 * Record titles a legacy answer actually names. Head token must
 * be present; among titles sharing a head ("cooling mat" vs
 * "litter mat") only the best-scoring titles count, so a shared
 * head noun never invents a second product mention.
 */
function legacyMentionedTitles(
  legacyAnswer: string, records: TypedRecord[],
): string[] {
  const legacyTokens = new Set(
    messageTokens(legacyAnswer).map((t) => stem(t.lower)));
  const scored = records
    .filter((r) => r.kind === 'product' || r.kind === 'service'
      || r.kind === 'plan')
    .map((r) => {
      const wanted = titleTokens(r.title);
      const head = wanted[wanted.length - 1];
      const score = wanted.filter((t) => legacyTokens.has(t)).length;
      return { title: r.title, head, score, named: !!head
        && legacyTokens.has(head) };
    })
    .filter((s) => s.named);
  return scored
    .filter((s) => s.score === Math.max(
      ...scored.filter((o) => o.head === s.head).map((o) => o.score)))
    .map((s) => s.title);
}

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
  /** Titles the typed answer quoted/listed (gate D). */
  typedTitles?: string[];
  /** Record titles the legacy answer names (gate D). */
  legacyTitles?: string[];
  /** Typed superlative winner is outside the asked category:
   *  typed is wrong however the amounts compare — identical
   *  wrong amounts must never read as match. */
  typedCategoryMismatch?: boolean;
  /** Listing / plan-ladder shapes: every typed amount must be
   *  stated by legacy for a match. Price/buy shapes match on
   *  the primary (lowest single) typed amount. */
  typedRequiresAllAmounts?: boolean;
}): { classification: TypedShadowClassification; basis: string } {
  const { typedStatus, typedTotal, legacyAmounts, typedHasMoney } = input;
  const typedAmounts = input.typedAmounts ?? [];
  const amountInLegacy = (t: MoneyAmount) =>
    (t.cents === 0 && input.legacyStatesFree)
    || legacyAmounts.some((a) => a.cents === t.cents
      && (a.currency === null || a.currency === t.currency));
  // Different-product conflict: legacy names records, typed
  // quoted records, and the sets are disjoint. Amount equality
  // across different products is never a match (gate D).
  const productConflict = !!input.typedTitles?.length
    && !!input.legacyTitles?.length
    && !input.typedTitles.some((t) => input.legacyTitles!.includes(t));

  if (typedStatus === 'verified' && input.typedCategoryMismatch) {
    const legacySameWrong = productConflict === false
      && (typedAmounts.some(amountInLegacy)
        || !!input.legacyTitles?.some(
          (t) => input.typedTitles?.includes(t)));
    return legacySameWrong
      ? { classification: 'both-wrong', basis: 'typed-winner-outside-asked-category-legacy-same' }
      : { classification: 'new-wrong', basis: 'typed-winner-outside-asked-category' };
  }
  if (typedStatus === 'verified' && input.typedHasListing) {
    if (input.legacyIsDecline) {
      return {
        classification: 'legacy-wrong',
        basis: 'typed-listing-legacy-decline',
      };
    }
    if (typedAmounts.length) {
      const legacyHasAll = typedAmounts.every(amountInLegacy);
      return legacyHasAll && !productConflict
        ? { classification: 'match', basis: 'legacy-states-listing-amounts' }
        : {
            classification: 'legacy-wrong',
            basis: productConflict
              ? 'legacy-names-different-product'
              : 'typed-listing-amounts-missing-in-legacy',
          };
    }
  }
  if (typedStatus === 'verified' && typedTotal) {
    if (amountInLegacy(typedTotal) && !productConflict) {
      return { classification: 'match', basis: 'legacy-states-typed-total' };
    }
    return {
      classification: 'legacy-wrong',
      basis: productConflict
        ? 'legacy-names-different-product'
        : legacyAmounts.length
          ? 'legacy-total-differs-from-record-total'
          : 'legacy-states-no-total-typed-quotes',
    };
  }
  // Price/buy shapes (gate D): a verified typed price beside
  // differing legacy money is legacy-wrong, not unclassified;
  // the primary typed amount stated for the same product is a
  // match. Legacy money-free and not declining stays
  // unclassified — a link-only legacy answer is not proven
  // wrong by amounts alone.
  if (typedStatus === 'verified' && typedAmounts.length) {
    if (input.legacyIsDecline) {
      return {
        classification: 'legacy-wrong',
        basis: 'typed-price-legacy-decline',
      };
    }
    const legacyMatches = input.typedRequiresAllAmounts
      ? typedAmounts.every(amountInLegacy)
      : amountInLegacy([...typedAmounts]
        .sort((a, b) => a.cents - b.cents)[0]);
    if (legacyMatches && !productConflict) {
      return { classification: 'match', basis: 'legacy-states-typed-price' };
    }
    if (productConflict || legacyAmounts.length) {
      return {
        classification: 'legacy-wrong',
        basis: productConflict
          ? 'legacy-names-different-product'
          : 'legacy-price-differs-from-record-price',
      };
    }
    return { classification: 'unclassified', basis: 'legacy-money-free' };
  }
  if (typedStatus === 'verified' && !typedHasMoney
    && legacyAmounts.length === 0) {
    return { classification: 'match', basis: 'both-money-free' };
  }
  if (typedStatus === 'handoff' && !input.legacyIsDecline) {
    return {
      classification: 'new-wrong',
      basis: legacyAmounts.length
        ? 'typed-handoff-legacy-answered'
        : 'typed-handoff-legacy-answered-money-free',
    };
  }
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
 * One typed turn, shadow or canary. NEVER throws. In shadow
 * (canary=false) it never serves; in canary it serves only a
 * tenant-override-live turn whose typed reply passes the serve
 * gate above. Either way the shadow diff log is emitted and the
 * caller sends legacy byte-identical unless served=true.
 * off = not run (caller should also skip invoking this entirely
 * so off costs one override/env read).
 */
async function runTypedTurn(
  input: TypedShadowInput, canary: boolean,
): Promise<TypedCanaryResult> {
  const resolved = resolveTypedPlanModeWithSource({
    env: input.env, tenantOverride: input.tenantOverride,
  });
  const requestedMode = input.mode ?? resolved.mode;
  // input.mode is a test hook; source still reports the reader,
  // and the hook alone can never make a turn canary-eligible.
  const modeSource: TypedPlanModeSource = resolved.source;
  const canaryEligible = canary
    && requestedMode === 'live'
    && resolved.mode === 'live'
    && resolved.source === 'tenant'
    && parseTypedPlanMode(input.tenantOverride) === 'live';
  const liveCutoverDeferred = requestedMode === 'live' && !canaryEligible;
  const effectiveMode: TypedCanaryResult['effectiveMode'] =
    requestedMode === 'off' ? 'off' : canaryEligible ? 'live' : 'shadow';
  const base: TypedCanaryResult = {
    requestedMode, modeSource, effectiveMode, liveCutoverDeferred,
    canaryEligible, ran: false, served: false,
    fallbackReason: requestedMode === 'off' ? 'mode-off'
      : canaryEligible ? null
      : requestedMode === 'live'
        ? 'live-deferred-not-tenant-override' : 'shadow-mode',
    answer: null, classification: null, logRecord: null,
  };
  if (effectiveMode === 'off') return base;

  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? TYPED_SHADOW_TIMEOUT_MS;
  const emit = (
    record: Record<string, unknown>,
    decision: {
      served?: boolean;
      fallbackReason?: string | null;
      answer?: TypedCanaryAnswer | null;
    } = {},
  ): TypedCanaryResult => {
    const served = decision.served === true;
    const fallbackReason = served ? null
      : decision.fallbackReason ?? base.fallbackReason;
    const logRecord = {
      event: 'typed-shadow',
      requestedMode, modeSource, effectiveMode, liveCutoverDeferred,
      tenantId: input.tenantId,
      latencyMs: Date.now() - started,
      ...record,
      canaryEligible, served, fallbackReason,
    };
    try { input.log?.(logRecord); } catch { /* log never fails a turn */ }
    return {
      ...base, ran: true, served, fallbackReason,
      answer: served ? decision.answer ?? null : null,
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
    const results = captured.execution?.results ?? [];
    const typedTitles = [...new Set(results.flatMap((r) =>
      r.kind === 'quote' || r.kind === 'price' ? [r.title]
        : r.kind === 'listing' ? r.entries.map((e) => e.title)
        : []))];
    // Superlative category check for the classifier: a typed
    // winner outside the asked category is typed-wrong even
    // when legacy stated the same wrong amount (gate D).
    const msgTokens = messageTokens(input.message);
    const msgWordSet = new Set(msgTokens.map((t) => t.lower));
    const hasSelection = [...CHEAPEST_WORDS, ...MOST_EXPENSIVE_WORDS]
      .some((w) => msgWordSet.has(w));
    const categoryTokens = hasSelection
      ? msgTokens
        .filter((t) => !SUPERLATIVE_INTENT_WORDS.has(t.lower)
          && !/^\d+$/.test(t.lower))
        .map((t) => stem(t.lower))
      : [];
    const categoryHead = categoryTokens[categoryTokens.length - 1];
    const { classification, basis } = classify({
      typedStatus: guarded.status,
      typedTotal,
      legacyAmounts,
      typedHasMoney: typedAmounts.length > 0,
      typedHasListing: results.some((r) => r.kind === 'listing'),
      typedAmounts,
      legacyIsDecline: LEGACY_DECLINE_RE.test(input.legacyAnswer),
      legacyStatesFree: /\bfree\b|\bmuft\b/i.test(input.legacyAnswer),
      typedTitles,
      legacyTitles: legacyMentionedTitles(
        input.legacyAnswer, suppliedRecords),
      typedCategoryMismatch: !!categoryHead && typedTitles.length > 0
        && results.some((r) => r.kind === 'listing')
        && !typedTitles.some((t) => titleInCategory(t, categoryHead)),
      typedRequiresAllAmounts: results.some(
        (r) => r.kind === 'listing' || r.kind === 'plan-pricing'),
    });

    // Canary serve gate (see header): verified + renderer
    // verification ok + every segment servable. Clarify serves;
    // handoff/decline/not-listed/capability never does — legacy
    // stands whole, no mid-turn mixing.
    const segmentKinds = (captured.rendered?.segments ?? [])
      .map((seg) => seg.kind);
    let blockReason: string | null = null;
    if (guarded.status !== 'verified') {
      blockReason = segmentKinds.includes('handoff-team')
        ? 'uncovered-handoff' : 'typed-handoff';
    } else if (!captured.rendered
      || !captured.rendered.verification.ok) {
      blockReason = 'verification-failed';
    } else if (!guarded.text.trim() || !segmentKinds.length) {
      blockReason = 'empty-typed-answer';
    } else {
      const bad = segmentKinds.find(
        (k) => !TYPED_SERVABLE_SEGMENT_KINDS.has(k));
      if (bad) {
        blockReason = bad === 'handoff-team'
          ? 'uncovered-handoff' : `non-servable-segment:${bad}`;
      }
    }
    const served = canaryEligible && blockReason === null;
    const answer: TypedCanaryAnswer | null = served && captured.rendered
      ? {
          // Canonical verifier text (segments trimmed, \n-joined).
          text: guarded.text,
          productCards: captured.rendered.cards.map((card) => ({
            title: card.title,
            ...(card.priceText ? { price: card.priceText } : {}),
            ...(card.imageUrl ? { imageUrl: card.imageUrl } : {}),
            ...(card.buyUrl ? { url: card.buyUrl } : {}),
          })),
          suggestedOptions: [...new Set(
            (captured.execution?.results ?? [])
              .filter((r) => r.kind === 'clarify-ambiguous'
                && r.titles.length > 1)
              .flatMap((r) => (r as { titles: string[] }).titles),
          )].slice(0, 6),
          ctas: captured.rendered.ctas,
          segmentKinds,
        }
      : null;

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
      segmentKinds,
      incident: sanitizeIncident(guarded.incident),
    }, {
      served,
      fallbackReason: served ? null
        : canaryEligible ? blockReason : base.fallbackReason,
      answer,
    });
  } catch (err) {
    // Failure is measurement, not a turn failure: log the
    // incident class only (no message/span/PII), legacy stands.
    const errorName = err instanceof Error ? err.name : typeof err;
    return emit({
      classification: 'unclassified',
      basis: 'typed-shadow-error',
      typedStatus: 'error',
      errorName,
      legacyAmounts: extractMoneyAmounts(input.legacyAnswer),
    }, {
      fallbackReason: canaryEligible
        ? (errorName === 'TypedShadowTimeoutError'
          ? 'typed-timeout' : 'typed-error')
        : base.fallbackReason,
    });
  }
}

/**
 * Shadow runner: NEVER returns an answer, whatever the mode —
 * env live and tenant live both measure only here. Serving is
 * runTypedCanaryTurn's explicit, tenant-override-only decision.
 */
export async function runTypedShadowTurn(
  input: TypedShadowInput,
): Promise<TypedShadowResult> {
  const r = await runTypedTurn(input, false);
  return {
    requestedMode: r.requestedMode,
    modeSource: r.modeSource,
    effectiveMode: r.effectiveMode === 'live' ? 'shadow' : r.effectiveMode,
    liveCutoverDeferred: r.liveCutoverDeferred,
    ran: r.ran,
    classification: r.classification,
    logRecord: r.logRecord,
  };
}

/**
 * Canary runner: serves the typed answer ONLY when the tenant
 * override itself is 'live' and the serve gate passes; every
 * other shape (env live, shadow, off, typed error/timeout/
 * handoff) returns served=false and the caller sends legacy
 * unchanged. Shadow diff logging is retained either way.
 */
export async function runTypedCanaryTurn(
  input: TypedShadowInput,
): Promise<TypedCanaryResult> {
  return runTypedTurn(input, true);
}
