// Typed Plan schema + validator + candidate supply — Phase 2 slice A
// (2027-01-01).
//
// Spec: goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §3.2 (candidate supply),
// §3.3 (plan schema + validator rules), Phase 2 gate.
//
// The LLM's only job is understanding: split the visitor message
// into subrequests and bind each to candidate record IDs supplied
// by code. It never emits a price, date, policy fact, total, or
// prose answer. This module is the code side of that contract:
//
//   buildCandidateSupply  tenant-scoped, capability-filtered,
//                         bounded (<=40), IDs/titles/option labels
//                         only — NO prices in the prompt (§3.2).
//   validateTypedPlan     strict schema check of the planner's
//                         JSON (§3.3 rules 1-5). Pure, no I/O.
//
// Shadow-safe pure module: nothing in the chat/answer path imports
// this yet, BURFLOW_TYPED_PLAN_MODE still defaults off
// (typed-plan-mode.ts), no executor/renderer here (later slices).
// Freeze rules honoured: no phrase patches, no new vocabulary
// outside the §3.3 intent enum / §2.5 policy topics / §4 booking
// kinds, no money representation at all — a plan cannot carry one.
//
// Validator outcomes (§3.3, read literally):
//   'accepted'                  plan is valid as emitted.
//   'accepted-with-unresolved'  one or more subrequests were
//                               REJECTED (unknown candidate ID,
//                               rule 2; planner-invented quantity,
//                               rule 5) and moved to
//                               unresolvedSpans — rejected, never
//                               silently dropped, and the rest of
//                               the plan survives (rule 2: "not
//                               the whole plan").
//   'invalid'                   whole plan rejected: price-bearing
//                               or off-schema content (rule 1),
//                               span text that is not the message
//                               slice, overlapping/out-of-order
//                               spans, or content tokens covered
//                               by no span (rule 3). The result
//                               still carries synthesized
//                               unresolvedSpans for the uncovered
//                               tokens so a caller can clarify /
//                               hand off instead of dropping them.
// Capability-disallowed intents (rule 4) are neither accepted as
// executable nor a generic decline: the subrequest stays in the
// plan and is listed in capabilityResponses for the executor to
// render the deterministic capability response.

import {
  BOOKING_KINDS,
  type BookingKind,
  type CapabilityConfig,
  type RecordKind,
} from '@conversation-engine/core-types';
import {
  POLICY_TOPICS,
  type PolicyTopic,
  type TypedRecord,
} from './typed-records';

// ─── Plan schema (spec §3.3) ─────────────────────────────────────

export type PlanIntent =
  | 'greeting' | 'price' | 'quantity-total' | 'compare'
  | 'plan-pricing' | 'policy' | 'hours' | 'contact'
  | 'availability' | 'sizing' | 'features' | 'how-it-works'
  | 'booking' | 'lead-capture' | 'general-info' | 'out-of-scope'
  // Attribute yes/no about a NAMED product/service ("is the
  // cooling vest waterproof, can my dog swim in it?", hunt
  // 21:53 PKT 2027-01-02). Bound to that record only: the
  // executor answers from its own title/description or states
  // honestly that the listing does not say — another product's
  // attribute (the waterproof seat cover) is never substituted.
  | 'attribute';

export const PLAN_INTENTS: readonly PlanIntent[] = [
  'greeting', 'price', 'quantity-total', 'compare', 'plan-pricing',
  'policy', 'hours', 'contact', 'availability', 'sizing',
  'features', 'how-it-works', 'booking', 'lead-capture',
  'general-info', 'out-of-scope', 'attribute',
];

/** Bounds from §3.2/§3.3/§3.6 — executor input stays bounded. */
export const MAX_CANDIDATES = 40;
export const MAX_SUBREQUESTS = 6;
export const MAX_CANDIDATE_IDS_PER_SUBREQUEST = 5;
/**
 * Listing/feature intents bind a whole kind set (services list,
 * feature statements), so their cap is the candidate-supply cap;
 * a 5-cap would present a truncated list as the whole list.
 * Every other intent keeps the tight binding cap.
 */
export const LISTING_INTENTS: ReadonlySet<PlanIntent> = new Set([
  'general-info', 'features', 'how-it-works',
  // A superlative ask ("cheapest service") binds the whole kind
  // set and the executor selects; a 5-cap would select over a
  // truncated set and could miss the free item entirely.
  'compare',
]);
export function maxCandidateIdsForIntent(intent: PlanIntent): number {
  return LISTING_INTENTS.has(intent)
    ? MAX_CANDIDATES : MAX_CANDIDATE_IDS_PER_SUBREQUEST;
}
export const MAX_QUANTITY = 1000;

export interface PlanSpan {
  start: number;
  end: number;
  /** Must equal message.slice(start, end) — checked, never trusted. */
  text: string;
}

export interface PlanSubrequest {
  id: string;
  span: PlanSpan;
  intent: PlanIntent;
  /** IDs from the supplied candidate set only, <=5, ranked. */
  candidateIds: string[];
  /** Integer 1..1000 or null; visitor-stated only (rule 5). */
  quantity: number | null;
  /** Visitor-stated option label or null. Never a price. */
  variant: string | null;
  /** Required iff intent === 'policy', otherwise null. */
  policyTopic: PolicyTopic | null;
  /** Required iff intent === 'booking', otherwise null. */
  bookingKind: BookingKind | null;
  /** Visitor negated this facet ("no shipping?"). */
  negated: boolean;
  /**
   * Superlative direction for intent 'compare' ("cheapest
   * service", "sab se mehngi"). Optional for back-compat with
   * plans emitted before selection existed; the executor treats
   * a compare without selection as cheapest. Never a price: the
   * executor selects over record prices, free (0) included.
   */
  selection?: 'cheapest' | 'most-expensive' | null;
  /**
   * Visitor-stated price bound for intent 'compare'
   * ("cheapest product under A$20"). Like quantity, this is
   * the visitor's own number, never a record price: the
   * validator checks the amount appears verbatim in the span,
   * and the executor ranks listed prices against it. Currency
   * is the ISO code the visitor's symbol/code proves, or null
   * for a bare "$"/number. Exclusive = strict "under/below";
   * inclusive = "within/up to/max".
   */
  budget?: {
    cents: number;
    currency: string | null;
    exclusive: boolean;
  } | null;
  /** Planner confidence in the binding, 0..1. */
  confidence: number;
}

export interface TypedPlan {
  version: 1;
  /** Locale tag: en | roman-urdu | ur | ar | … (shape-checked). */
  language: string;
  /** 1..6 as emitted, in visitor's order. A normalized plan after
   *  subrequest rejection may hold fewer (even zero) — the rejected
   *  spans live in unresolvedSpans. */
  subrequests: PlanSubrequest[];
  /** Parts of the message no subrequest covers. */
  unresolvedSpans: PlanSpan[];
}

// ─── Candidate supply (spec §3.2) ────────────────────────────────

/**
 * What the planner may see of one record: id, kind, title, option
 * labels — and nothing else. No priceCents, no currency, no buy
 * URL, no description: prices in the prompt invite price copying.
 */
export interface PlanCandidate {
  id: string;
  kind: RecordKind;
  title: string;
  optionLabels: string[];
  /** Contributed by session slots (last-bound record, §3.2). */
  fromSession: boolean;
}

export interface CandidateSupply {
  candidates: PlanCandidate[];
  candidateIds: string[];
  /** Hard cap applied (<= MAX_CANDIDATES). */
  cap: number;
  counts: {
    considered: number;
    supplied: number;
    excludedOtherTenant: number;
    excludedByCapability: number;
    /** status !== 'active' or validUntil already passed (§2.1/§3.2). */
    excludedInactiveOrExpired: number;
    duplicatesDropped: number;
    /** Eligible records cut by the cap. */
    truncated: number;
    /** Session IDs with no supplied record (never invented). */
    sessionIdsNotSupplied: number;
  };
}

export interface CandidateSupplyOptions {
  tenantId: string;
  records: readonly TypedRecord[];
  capability: CapabilityConfig;
  /** Default MAX_CANDIDATES; larger asks clamp to it (§3.2). */
  cap?: number;
  /** Retrieval ranking over record IDs (chunk text is not a fact
   *  source; retrieval may only rank IDs, §3.2). Ranked records
   *  come first, in this order. */
  rankedRecordIds?: readonly string[];
  /** Last-bound record IDs from session slots (§3.2). */
  sessionRecordIds?: readonly string[];
  /** ISO instant for validUntil checks; defaults to now. */
  now?: string;
}

const MAX_OPTION_LABELS = 12;
const MAX_LABEL_CHARS = 80;

function optionLabelsOf(record: TypedRecord): string[] {
  let labels: string[];
  switch (record.kind) {
    case 'product':
      labels = record.options.map((o) =>
        o.variant ? `${o.form} ${o.variant}` : o.form);
      break;
    case 'service':
      labels = record.options.map((o) => o.label);
      break;
    case 'plan':
      labels = record.options.map((o) => o.period);
      break;
    case 'policy':
      labels = [record.topic];
      break;
    case 'booking-option':
      labels = [record.bookingKind];
      break;
    case 'feature':
      labels = [];
      break;
  }
  return [...new Set(labels.map((l) => l.slice(0, MAX_LABEL_CHARS)))]
    .slice(0, MAX_OPTION_LABELS);
}

/**
 * Capability gate for one record (§3.2 + §4): recordKinds is the
 * first filter, tools are the second, so a clinic tenant's
 * candidate set contains no product, no shipping policy and no
 * plan record even if such rows exist for the tenant — the LLM
 * cannot bind what it cannot see.
 */
export function recordAllowedByCapability(
  record: TypedRecord,
  capability: CapabilityConfig,
): boolean {
  if (!capability.recordKinds.includes(record.kind)) return false;
  const t = capability.tools;
  switch (record.kind) {
    case 'product':
      return t.productQuote || t.buyLink || t.listings;
    case 'service':
      return true; // kind gate above is the service permission
    case 'plan':
      return t.planPricing;
    case 'policy':
      return policyTopicAllowed(record.topic, capability);
    case 'booking-option':
      return t.booking.includes(record.bookingKind);
    case 'feature':
      return true; // kind gate above is the feature permission
  }
}

function policyTopicAllowed(
  topic: PolicyTopic,
  capability: CapabilityConfig,
): boolean {
  if (!capability.recordKinds.includes('policy')) return false;
  const t = capability.tools;
  switch (topic) {
    case 'shipping':
      return t.shippingPolicy;
    case 'returns':
    case 'exchange':
    case 'refund':
      return t.returnsPolicy;
    default:
      // sale/hours/contact/payment/privacy/warranty/other ride on
      // the policy kind itself; the executor still needs the
      // listed record to state anything (§4 tools note).
      return true;
  }
}

/**
 * Build the bounded, tenant-scoped candidate set for one turn.
 * Deterministic order: retrieval-ranked IDs first (in rank
 * order), then session records, then title/id — so the same
 * inputs always supply the same list and cap truncation is
 * stable. Low-confidence active records stay candidates (they may
 * ground a clarify/handoff, §2.1; canGroundClaim gates claims in
 * the executor, not visibility here).
 */
export function buildCandidateSupply(
  opts: CandidateSupplyOptions,
): CandidateSupply {
  const cap = Math.max(
    1,
    Math.min(MAX_CANDIDATES, Math.floor(opts.cap ?? MAX_CANDIDATES)),
  );
  const now = opts.now ?? new Date().toISOString();
  const counts: CandidateSupply['counts'] = {
    considered: opts.records.length,
    supplied: 0,
    excludedOtherTenant: 0,
    excludedByCapability: 0,
    excludedInactiveOrExpired: 0,
    duplicatesDropped: 0,
    truncated: 0,
    sessionIdsNotSupplied: 0,
  };

  const eligible = new Map<string, TypedRecord>();
  for (const record of opts.records) {
    if (record.tenantId !== opts.tenantId) {
      counts.excludedOtherTenant += 1;
      continue;
    }
    if (eligible.has(record.id)) {
      counts.duplicatesDropped += 1;
      continue;
    }
    if (record.status !== 'active'
      || (record.validUntil !== null && record.validUntil < now)) {
      counts.excludedInactiveOrExpired += 1;
      continue;
    }
    if (!recordAllowedByCapability(record, opts.capability)) {
      counts.excludedByCapability += 1;
      continue;
    }
    eligible.set(record.id, record);
  }

  const sessionIds = new Set(opts.sessionRecordIds ?? []);
  const ordered: TypedRecord[] = [];
  const placed = new Set<string>();
  for (const id of opts.rankedRecordIds ?? []) {
    const record = eligible.get(id);
    if (record && !placed.has(id)) {
      ordered.push(record);
      placed.add(id);
    }
  }
  const rest = [...eligible.values()]
    .filter((r) => !placed.has(r.id))
    .sort((a, b) => {
      const sessionDelta = Number(sessionIds.has(b.id))
        - Number(sessionIds.has(a.id));
      if (sessionDelta !== 0) return sessionDelta;
      return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
    });
  ordered.push(...rest);

  const supplied = ordered.slice(0, cap);
  counts.truncated = ordered.length - supplied.length;
  counts.supplied = supplied.length;
  const suppliedIds = new Set(supplied.map((r) => r.id));
  counts.sessionIdsNotSupplied = [...sessionIds]
    .filter((id) => !suppliedIds.has(id)).length;

  const candidates = supplied.map((record) => ({
    id: record.id,
    kind: record.kind,
    title: record.title.slice(0, 300),
    optionLabels: optionLabelsOf(record),
    fromSession: sessionIds.has(record.id),
  }));
  return {
    candidates,
    candidateIds: candidates.map((c) => c.id),
    cap,
    counts,
  };
}

// ─── Capability intent gating (spec §3.3 rule 4, §4) ─────────────

/**
 * Whether an intent may execute for this tenant at all. A false
 * here is not a decline: the executor renders the deterministic
 * capability response for that subrequest (store asked for an
 * appointment, clinic asked for shipping), never a booking flow
 * and never a canned generic decline.
 */
export function intentAllowedByCapability(
  intent: PlanIntent,
  capability: CapabilityConfig,
  facet: { policyTopic?: PolicyTopic | null; bookingKind?: BookingKind | null } = {},
): boolean {
  const t = capability.tools;
  const kinds = capability.recordKinds;
  const hasOfferKind = kinds.includes('product')
    || kinds.includes('service') || kinds.includes('plan');
  switch (intent) {
    case 'greeting':
    case 'out-of-scope':
    case 'general-info':
    case 'features':
    case 'how-it-works':
    case 'contact':
      return true;
    case 'price':
    case 'compare':
    case 'availability':
      // Service fees (clinic), menu prices, plan prices and product
      // prices are all 'price'; the record kinds decide reachability.
      return hasOfferKind;
    case 'attribute':
      // An attribute ask binds a named product/service record;
      // a tenant listing neither has nothing to bind it to.
      return kinds.includes('product') || kinds.includes('service');
    case 'quantity-total':
      return t.productQuote || t.menu;
    case 'plan-pricing':
      return t.planPricing;
    case 'policy':
      return facet.policyTopic != null
        && policyTopicAllowed(facet.policyTopic, capability);
    case 'hours':
      return kinds.includes('policy');
    case 'sizing':
      return t.sizing;
    case 'booking':
      return facet.bookingKind != null
        && t.booking.includes(facet.bookingKind);
    case 'lead-capture':
      return t.leadCapture;
  }
}

// ─── Span accounting (spec §3.3 rule 3) ──────────────────────────

/**
 * Closed greeting/filler list exempt from span coverage (§3.3.3).
 * Conservative on purpose: anything not listed here is content and
 * must be covered by a subrequest or an unresolved span. Adding a
 * word here is a spec change, not a phrase patch — it can only
 * exempt that exact token from coverage, never change an answer.
 */
export const FILLER_TOKENS: ReadonlySet<string> = new Set([
  'hi', 'hello', 'hey', 'thanks', 'thank', 'please', 'pls', 'ok',
  'okay', 'assalamualaikum', 'salaam', 'shukriya', 'ji',
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'me', 'i',
  'is', 'it', 'aur', 'ka', 'ki', 'ke', 'hai', 'hain',
]);

export interface ContentToken {
  start: number;
  end: number;
  text: string;
}

const TOKEN_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

export function contentTokensOf(message: string): ContentToken[] {
  const tokens: ContentToken[] = [];
  for (const match of message.matchAll(TOKEN_RE)) {
    const text = match[0];
    if (FILLER_TOKENS.has(text.toLowerCase())) continue;
    tokens.push({ start: match.index, end: match.index + text.length, text });
  }
  return tokens;
}

/**
 * Content tokens not fully inside any span. A token only partly
 * overlapped by a span counts as uncovered — partial coverage is
 * how facets get silently truncated.
 */
export function uncoveredContentTokens(
  message: string,
  spans: readonly PlanSpan[],
): ContentToken[] {
  return contentTokensOf(message).filter(
    (token) => !spans.some((s) => s.start <= token.start && token.end <= s.end),
  );
}

/** Merge adjacent uncovered tokens into spans for clarify/handoff. */
function spansForTokens(message: string, tokens: ContentToken[]): PlanSpan[] {
  const spans: PlanSpan[] = [];
  for (const token of tokens) {
    const last = spans[spans.length - 1];
    // Merge when only whitespace/punctuation sits between tokens.
    if (last && /^[\s\p{P}]*$/u.test(message.slice(last.end, token.start))) {
      last.end = token.end;
      last.text = message.slice(last.start, last.end);
    } else {
      spans.push({
        start: token.start,
        end: token.end,
        text: message.slice(token.start, token.end),
      });
    }
  }
  return spans;
}

// ─── Validator (spec §3.3) ───────────────────────────────────────

export type PlanRejectionReason =
  | 'unknown-candidate-id'
  | 'quantity-not-stated';

export interface RejectedSubrequest {
  id: string;
  intent: PlanIntent;
  span: PlanSpan;
  reason: PlanRejectionReason;
  detail: string;
}

export interface CapabilityResponseFacet {
  subrequestId: string;
  intent: PlanIntent;
  policyTopic: PolicyTopic | null;
  bookingKind: BookingKind | null;
  /** What this business DOES offer (capability starters), so the
   *  capability reply redirects instead of only refusing. */
  starters: string[];
}

export type PlanValidation =
  | {
      status: 'accepted' | 'accepted-with-unresolved';
      /** Normalized plan: rejected subrequests removed, their spans
       *  appended to unresolvedSpans (sorted). Capability-disallowed
       *  subrequests remain, listed in capabilityResponses. */
      plan: TypedPlan;
      rejectedSubrequests: RejectedSubrequest[];
      capabilityResponses: CapabilityResponseFacet[];
      errors: [];
    }
  | {
      status: 'invalid';
      /** Machine-readable codes, e.g. 'price-bearing:variant'. */
      errors: string[];
      rejectedSubrequests: RejectedSubrequest[];
      capabilityResponses: CapabilityResponseFacet[];
      /** Uncovered content as spans (rule 3) — clarify/handoff
       *  material, never silently dropped. Empty when the plan
       *  failed before span accounting could run. */
      uncoveredSpans: PlanSpan[];
    };

export interface PlanValidationContext {
  message: string;
  /** The exact candidate set supplied for this turn (§3.2). */
  candidates: readonly PlanCandidate[] | readonly string[];
  capability: CapabilityConfig;
}

const PLAN_KEYS = ['version', 'language', 'subrequests', 'unresolvedSpans'];
const SUBREQUEST_KEYS = [
  'id', 'span', 'intent', 'candidateIds', 'quantity', 'variant',
  'policyTopic', 'bookingKind', 'negated', 'confidence',
];
const OPTIONAL_SUBREQUEST_KEYS = ['selection', 'budget'];
const SPAN_KEYS = ['start', 'end', 'text'];

// Money-shaped strings (rule 1). Applied to every planner-emitted
// string EXCEPT span text that has been verified byte-equal to the
// visitor's own message slice: a visitor writing "is it $59?" is
// stating a claim for the executor to check against records, not
// the planner emitting a fact. Any other value carrying a currency
// symbol, an ISO code next to a number, or a number next to a
// currency word is price-bearing and rejects the whole plan.
const CURRENCY_SYMBOL_RE = /[$€£¥₹₽₩¢]/;
const MONEY_SHAPED_RE = new RegExp(
  '(?:\\b(?:USD|AUD|NZD|EUR|GBP|PKR|INR|AED|CAD|CHF|JPY|CNY)\\s*\\d)'
  + '|(?:\\d[\\d,]*(?:\\.\\d+)?\\s*(?:USD|AUD|NZD|EUR|GBP|PKR|INR|AED|CAD|CHF|JPY|CNY'
  + '|dollars?|rupees?|euros?|pounds?|dirhams?|cents?)\\b)',
  'i',
);

function isMoneyShaped(value: string): boolean {
  return CURRENCY_SYMBOL_RE.test(value) || MONEY_SHAPED_RE.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Exact key set — any extra key is off-schema (rule 1). */
function keyErrors(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errors: string[],
  optional: readonly string[] = [],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key) && !optional.includes(key)) {
      errors.push(`unknown-key:${path}.${key}`);
    }
  }
  for (const key of allowed) {
    if (!(key in value)) errors.push(`missing-key:${path}.${key}`);
  }
}

// Visitor-stated quantity words (rule 5): English + Roman Urdu,
// closed maps. A quantity the visitor did not state in the span —
// digit or number word — rejects the subrequest.
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  chhe: 6, chay: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15,
  solah: 16, satrah: 17, atharah: 18, unnees: 19, bees: 20,
  sau: 100, hazaar: 1000,
};

export function quantityStatedInSpan(spanText: string, quantity: number): boolean {
  for (const match of spanText.matchAll(/\d[\d,]*/g)) {
    if (Number(match[0].replace(/,/g, '')) === quantity) return true;
  }
  const words = spanText.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return words.some((w) => NUMBER_WORDS[w] === quantity);
}

function parseSpan(
  raw: unknown,
  message: string,
  path: string,
  errors: string[],
): PlanSpan | null {
  if (!isRecord(raw)) {
    errors.push(`span-not-object:${path}`);
    return null;
  }
  keyErrors(raw, SPAN_KEYS, path, errors);
  const { start, end, text } = raw;
  if (!Number.isInteger(start) || !Number.isInteger(end)
    || typeof text !== 'string') {
    errors.push(`span-field-types:${path}`);
    return null;
  }
  const s = start as number;
  const e = end as number;
  if (s < 0 || e > message.length || s >= e) {
    errors.push(`span-out-of-range:${path}`);
    return null;
  }
  if (message.slice(s, e) !== text) {
    errors.push(`span-text-mismatch:${path}`);
    return null;
  }
  return { start: s, end: e, text };
}

/**
 * Validate planner JSON against §3.3. `raw` is untrusted LLM
 * output (already JSON-parsed by the caller; a JSON parse failure
 * upstream is a planner failure under §3.6, not this function's).
 * Never throws on malformed input — malformed is 'invalid'.
 */
export function validateTypedPlan(
  raw: unknown,
  ctx: PlanValidationContext,
): PlanValidation {
  const errors: string[] = [];
  const rejectedSubrequests: RejectedSubrequest[] = [];
  const capabilityResponses: CapabilityResponseFacet[] = [];
  const invalid = (uncoveredSpans: PlanSpan[] = []): PlanValidation => ({
    status: 'invalid',
    errors,
    rejectedSubrequests,
    capabilityResponses,
    uncoveredSpans,
  });

  if (!isRecord(raw)) {
    errors.push('plan-not-object');
    return invalid();
  }
  keyErrors(raw, PLAN_KEYS, 'plan', errors);
  if (raw.version !== 1) errors.push('version-not-1');
  if (typeof raw.language !== 'string'
    || !/^[a-z]{2,8}(?:-[a-z0-9]{2,8})*$/i.test(raw.language)
    || isMoneyShaped(raw.language)) {
    errors.push('language-invalid');
  }
  if (!Array.isArray(raw.subrequests)
    || raw.subrequests.length < 1
    || raw.subrequests.length > MAX_SUBREQUESTS) {
    errors.push('subrequests-count');
  }
  if (!Array.isArray(raw.unresolvedSpans)) {
    errors.push('unresolved-spans-not-array');
  }
  if (errors.length > 0) return invalid();

  const suppliedIds = new Set(
    (ctx.candidates as readonly unknown[]).map((c) =>
      typeof c === 'string' ? c : (c as PlanCandidate).id),
  );

  const subrequests: PlanSubrequest[] = [];
  const seenIds = new Set<string>();
  const rawSubrequests = raw.subrequests as unknown[];
  for (let i = 0; i < rawSubrequests.length; i += 1) {
    const path = `subrequests[${i}]`;
    const sub = rawSubrequests[i];
    if (!isRecord(sub)) {
      errors.push(`subrequest-not-object:${path}`);
      continue;
    }
    keyErrors(sub, SUBREQUEST_KEYS, path, errors, OPTIONAL_SUBREQUEST_KEYS);

    if (typeof sub.id !== 'string' || sub.id.length === 0
      || sub.id.length > 32 || isMoneyShaped(sub.id)) {
      errors.push(`id-invalid:${path}`);
    } else if (seenIds.has(sub.id)) {
      errors.push(`id-duplicate:${path}`);
    } else {
      seenIds.add(sub.id);
    }

    const span = parseSpan(sub.span, ctx.message, `${path}.span`, errors);

    const intentOk = typeof sub.intent === 'string'
      && (PLAN_INTENTS as readonly string[]).includes(sub.intent);
    if (!intentOk) errors.push(`intent-unknown:${path}`);
    const intent = sub.intent as PlanIntent;

    if (!Array.isArray(sub.candidateIds)
      || sub.candidateIds.length > (intentOk
        ? maxCandidateIdsForIntent(intent)
        : MAX_CANDIDATE_IDS_PER_SUBREQUEST)
      || sub.candidateIds.some((id) => typeof id !== 'string' || id.length === 0)) {
      errors.push(`candidate-ids-invalid:${path}`);
    } else if (new Set(sub.candidateIds).size !== sub.candidateIds.length) {
      errors.push(`candidate-ids-duplicate:${path}`);
    }

    const quantityOk = sub.quantity === null
      || (Number.isInteger(sub.quantity)
        && (sub.quantity as number) >= 1
        && (sub.quantity as number) <= MAX_QUANTITY);
    if (!quantityOk) errors.push(`quantity-invalid:${path}`);

    if (sub.variant !== null
      && (typeof sub.variant !== 'string' || sub.variant.length === 0
        || sub.variant.length > MAX_LABEL_CHARS)) {
      errors.push(`variant-invalid:${path}`);
    } else if (typeof sub.variant === 'string' && isMoneyShaped(sub.variant)) {
      // Rule 1: a price smuggled as a variant label.
      errors.push(`price-bearing:${path}.variant`);
    }

    const topicOk = sub.policyTopic === null
      || (typeof sub.policyTopic === 'string'
        && (POLICY_TOPICS as readonly string[]).includes(sub.policyTopic));
    if (!topicOk) errors.push(`policy-topic-invalid:${path}`);
    if (intentOk && ((intent === 'policy') !== (sub.policyTopic !== null))) {
      errors.push(`policy-topic-required-iff-policy:${path}`);
    }

    const bookingOk = sub.bookingKind === null
      || (typeof sub.bookingKind === 'string'
        && (BOOKING_KINDS as readonly string[]).includes(sub.bookingKind));
    if (!bookingOk) errors.push(`booking-kind-invalid:${path}`);
    if (intentOk && ((intent === 'booking') !== (sub.bookingKind !== null))) {
      errors.push(`booking-kind-required-iff-booking:${path}`);
    }

    if (typeof sub.negated !== 'boolean') {
      errors.push(`negated-not-boolean:${path}`);
    }
    const selectionOk = sub.selection === undefined
      || sub.selection === null
      || sub.selection === 'cheapest'
      || sub.selection === 'most-expensive';
    if (!selectionOk) errors.push(`selection-invalid:${path}`);
    if (intentOk && sub.selection != null && intent !== 'compare') {
      errors.push(`selection-requires-compare:${path}`);
    }
    // Visitor-stated price bound: compare-only, bounded integer
    // cents, and the amount must appear in the visitor's own
    // span text — a planner-invented bound is a price smuggle.
    let budget: PlanSubrequest['budget'] = null;
    if (sub.budget !== undefined && sub.budget !== null) {
      const b = sub.budget as Record<string, unknown>;
      const shapeOk = isRecord(b)
        && Object.keys(b).sort().join(',')
          === 'cents,currency,exclusive'
        && typeof b.cents === 'number'
        && Number.isInteger(b.cents)
        && b.cents >= 1 && b.cents <= 10_000_000
        && (b.currency === null
          || (typeof b.currency === 'string'
            && /^[A-Z]{3}$/.test(b.currency)))
        && typeof b.exclusive === 'boolean';
      if (!shapeOk) {
        errors.push(`budget-invalid:${path}`);
      } else if (intentOk && intent !== 'compare') {
        errors.push(`budget-requires-compare:${path}`);
      } else if (span) {
        const amounts = [...span.text.matchAll(
          /(\d[\d,]*(?:\.\d{1,2})?)/g)]
          .map((m) => Math.round(
            Number(m[1].replace(/,/g, '')) * 100));
        if (!amounts.includes(b.cents as number)) {
          errors.push(`budget-not-in-span:${path}`);
        } else {
          budget = {
            cents: b.cents as number,
            currency: b.currency as string | null,
            exclusive: b.exclusive as boolean,
          };
        }
      }
    }
    if (typeof sub.confidence !== 'number'
      || !Number.isFinite(sub.confidence)
      || sub.confidence < 0 || sub.confidence > 1) {
      errors.push(`confidence-invalid:${path}`);
    }

    if (span && intentOk) {
      subrequests.push({
        id: sub.id as string,
        span,
        intent,
        candidateIds: [...(sub.candidateIds as string[])],
        quantity: sub.quantity as number | null,
        variant: sub.variant as string | null,
        policyTopic: sub.policyTopic as PolicyTopic | null,
        bookingKind: sub.bookingKind as BookingKind | null,
        negated: sub.negated as boolean,
        selection: (sub.selection ?? null) as
          PlanSubrequest['selection'],
        budget,
        confidence: sub.confidence as number,
      });
    }
  }

  const unresolvedSpans: PlanSpan[] = [];
  const rawUnresolved = raw.unresolvedSpans as unknown[];
  for (let i = 0; i < rawUnresolved.length; i += 1) {
    const span = parseSpan(
      rawUnresolved[i], ctx.message, `unresolvedSpans[${i}]`, errors,
    );
    if (span) unresolvedSpans.push(span);
  }
  if (errors.length > 0) return invalid();

  // Visitor order + no overlap, across subrequest and unresolved
  // spans alike: overlapping spans double-count a facet, out-of-
  // order subrequests break the executor's in-order contract.
  for (let i = 1; i < subrequests.length; i += 1) {
    if (subrequests[i].span.start < subrequests[i - 1].span.start) {
      errors.push('subrequests-out-of-order');
      break;
    }
  }
  const allSpans = [
    ...subrequests.map((s) => s.span),
    ...unresolvedSpans,
  ].sort((a, b) => a.start - b.start);
  for (let i = 1; i < allSpans.length; i += 1) {
    if (allSpans[i].start < allSpans[i - 1].end) {
      errors.push('spans-overlap');
      break;
    }
  }
  if (errors.length > 0) return invalid();

  // Rule 3: every content token covered by some span. Uncovered
  // content rejects the plan as emitted, and is handed back as
  // spans so it becomes clarify/handoff — never silently dropped.
  const uncovered = uncoveredContentTokens(ctx.message, allSpans);
  if (uncovered.length > 0) {
    errors.push('uncovered-span');
    return invalid(spansForTokens(ctx.message, uncovered));
  }

  // Rules 2 + 5: reject the subrequest, keep the plan. Rule 4:
  // flag for the deterministic capability response.
  const kept: PlanSubrequest[] = [];
  const extraUnresolved: PlanSpan[] = [];
  for (const sub of subrequests) {
    const unknownIds = sub.candidateIds.filter((id) => !suppliedIds.has(id));
    if (unknownIds.length > 0) {
      rejectedSubrequests.push({
        id: sub.id,
        intent: sub.intent,
        span: sub.span,
        reason: 'unknown-candidate-id',
        detail: `unknown candidate id(s): ${unknownIds.join(', ')}`,
      });
      extraUnresolved.push(sub.span);
      continue;
    }
    if (sub.quantity !== null
      && !quantityStatedInSpan(sub.span.text, sub.quantity)) {
      rejectedSubrequests.push({
        id: sub.id,
        intent: sub.intent,
        span: sub.span,
        reason: 'quantity-not-stated',
        detail: `quantity ${sub.quantity} not stated in span`,
      });
      extraUnresolved.push(sub.span);
      continue;
    }
    kept.push(sub);
    if (!intentAllowedByCapability(sub.intent, ctx.capability, {
      policyTopic: sub.policyTopic,
      bookingKind: sub.bookingKind,
    })) {
      capabilityResponses.push({
        subrequestId: sub.id,
        intent: sub.intent,
        policyTopic: sub.policyTopic,
        bookingKind: sub.bookingKind,
        starters: [...ctx.capability.starters],
      });
    }
  }

  const plan: TypedPlan = {
    version: 1,
    language: raw.language as string,
    subrequests: kept,
    unresolvedSpans: [...unresolvedSpans, ...extraUnresolved]
      .sort((a, b) => a.start - b.start),
  };
  return {
    status: rejectedSubrequests.length > 0
      ? 'accepted-with-unresolved'
      : 'accepted',
    plan,
    rejectedSubrequests,
    capabilityResponses,
    errors: [],
  };
}
