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
  buildCandidateSupply,
  contentTokensOf,
  executePlan,
  renderExecution,
  parseTypedPlanMode,
  resolveTypedPlanModeWithSource,
  runGuardedTypedTurn,
  uncoveredContentTokens,
  validateTypedPlan,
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
]);

function categoryTokenMatches(titleToken: string, category: string): boolean {
  if (titleToken === category) return true;
  if (CATEGORY_SYNONYMS.some(
    (g) => g.has(titleToken) && g.has(category))) return true;
  // Compound suffix: smartphone/cellphone/iphone carry phone.
  return category.length >= 4 && titleToken.endsWith(category)
    && titleToken.length > category.length;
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
      // Category binding (gate D): when the ask names a
      // category ("cheapest phone/laptop/sofa"), only records
      // in that category rank — an accessory never wins a
      // device ask, and no category record means an honest
      // handoff (empty candidate set), never the accessory.
      intent = 'compare';
      const categoryTokens = tokens
        .filter((t) => !SUPERLATIVE_INTENT_WORDS.has(t.lower)
          && !/^\d+$/.test(t.lower)
          && !negatedSpans.some(
            (s) => t.start >= s.start && t.end <= s.end))
        .map((t) => stem(t.lower));
      const categoryHead = categoryTokens[categoryTokens.length - 1];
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
          confidence: 0.8,
        }],
        unresolvedSpans: [],
      };
    }
  }

  const matches = earlyMatches;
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
    if (isCommerceNoun(word)) continue;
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
