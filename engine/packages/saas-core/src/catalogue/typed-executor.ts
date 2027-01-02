// Typed-plan executor — Phase 2 slice B (2027-01-01).
//
// Deterministic executor of the strangler migration (spec:
// goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §3.4 + §3.5 ledger).
// Pure code, no LLM, no I/O, no sentences: a validated plan over
// record IDs goes in, typed SubResults + a claim ledger come out.
// Money is exact integer cents + ISO 4217 throughout; nothing is
// invented — a fact that is not in a grounding record becomes a
// typed clarify / not-listed / handoff result, never a guess.
//
// Slice scope: price, quantity-total (incl. pack-cover and the
// mixed-basket aggregate), policy, plan-pricing and the Phase 4
// listing/feature intents (general-info / features /
// how-it-works over service/product/feature/plan records).
// Every other spec intent still yields a SubResult (typed
// handoff / decline) so no subrequest is ever dropped; booking,
// hours/contact, sizing etc. execute in Phase 4 slices.
//
// INTEGRATION (phase2/integrate-jan1): plan input types are the
// canonical planner types from typed-plan.ts (TypedPlan /
// PlanSubrequest / PlanIntent, spec §3.3) — one canonical home,
// no local mirror. The executor nevertheless re-checks every
// safety property itself (tenant,
// kind, grounding, quantity bounds, money validity): a plan that
// slipped past validation still cannot mint a fact here.
//
// Freeze rules honoured: no phrase patches, chat/answer path
// untouched, nothing imports this module yet (shadow wiring is a
// separate slice), BURFLOW_TYPED_PLAN_MODE still defaults off.

import {
  CatalogueRow,
  ISO_4217_CODES,
  quoteFromCatalogue,
} from './catalogue';
import {
  FeatureRecord,
  PlanRecord,
  PolicyRecord,
  PolicyTopic,
  ProductOption,
  ProductRecord,
  ServiceRecord,
  TypedRecord,
  canGroundClaim,
  duplicateClusters,
  effectiveConfidence,
  recordTrustCompare,
  titleHasGarbleTokens,
  QUOTE_CONFIDENCE_FLOOR,
} from './typed-records';
import type {
  PlanIntent, PlanSubrequest, TypedPlan,
} from './typed-plan';

// ─── Plan input (spec §3.3, canonical in typed-plan.ts) ──────────
// executePlan takes the validator's normalized TypedPlan. Fields
// are required there (span, bookingKind, negated, confidence,
// language, unresolvedSpans); this module reads them defensively
// anyway so a malformed plan still cannot mint a fact.

export interface ExecutorCapabilities {
  /** Commerce quoting / basket (spec §4 productQuote). */
  productQuote?: boolean;
  /** SaaS plan ladder (spec §4 planPricing). */
  planPricing?: boolean;
  /** Policy answers at all (shipping/returns/... topics). */
  policy?: boolean;
}

export interface ExecutorContext {
  tenantId: string;
  /** ISO instant for expiry checks; defaults to now. Pass in tests. */
  now?: string;
  /**
   * Capability second line of defence. The planner/validator gates
   * upstream (§3.3.4); an explicit false here still wins. Absent =
   * allowed (capability config wiring is the shadow slice's job).
   */
  capabilities?: ExecutorCapabilities;
}

// ─── Claim ledger (spec §3.5) ────────────────────────────────────
// Every factual claim the renderer may print is one ledger entry.
// Money claims carry priceCents + currency; derived totals carry
// their equation operands; date claims carry the ISO instant as
// value; policy claims name the slot in `field`. The ledger is
// the verifier's only ground truth — a number not in here must
// never render.

export interface ClaimOperand {
  optionId: string;
  count: number;
  priceCentsEach: number;
  currency: string;
}

export interface Claim {
  claimId: string;
  subrequestId: string;
  /** All lines a basket-total claim aggregates (basket claims only). */
  subrequestIds?: string[];
  recordId: string | null;
  field: string;
  value: string | number | boolean | null;
  priceCents?: number;
  currency?: string;
  /** Derived-total equation operands (quote / basket totals). */
  operands?: ClaimOperand[];
}

// ─── SubResults ──────────────────────────────────────────────────

export interface QuotePart {
  optionId: string;
  form: string;
  variant: string | null;
  unitsEach: number;
  count: number;
  priceCentsEach: number;
  subtotalCents: number;
}

interface SubResultBase {
  subrequestId: string;
  intent: PlanIntent | 'unresolved';
  claimIds: string[];
}

export interface QuoteResult extends SubResultBase {
  kind: 'quote';
  recordId: string;
  title: string;
  requestedQuantity: number;
  /** Units the quoted combination delivers (>= requested). */
  unitsDelivered: number;
  /** false = pack-only ceil: cheapest cover delivers surplus units. */
  exact: boolean;
  surplusUnits: number;
  currency: string;
  totalCents: number;
  parts: QuotePart[];
  /** "2 × A$99.95 = A$199.90" — verifier-bindable. */
  equation: string;
  variant: string | null;
  buyUrl: string | null;
  imageUrl: string | null;
}

export interface PricedOption {
  optionId: string;
  /** Product form ('single'/'pack2') or service label. */
  label: string;
  variant: string | null;
  units: number;
  priceCents: number;
  currency: string;
  /** Only when listed and > priceCents; never the current price. */
  compareAtCents: number | null;
  availability: string;
  /** Service price basis; 'fixed' for products. */
  priceBasis: string;
}

export interface PriceResult extends SubResultBase {
  kind: 'price';
  recordId: string;
  title: string;
  options: PricedOption[];
  buyUrl: string | null;
  imageUrl: string | null;
}

export interface PolicyResult extends SubResultBase {
  kind: 'policy';
  recordId: string;
  title: string;
  topic: PolicyTopic;
  negated: boolean;
  /** Non-null slots only, copied exactly from the record. */
  slots: Record<string, unknown>;
  /** Slot names the record does NOT state — renderer must not fill. */
  notStated: string[];
  statement: string;
  /** Visitor named a shipping destination country outside the
   *  listed scope (visitor's own words); renderer states it is
   *  not listed beside the scope line, so a scope-qualified
   *  free-shipping line never implies that destination. */
  destinationNotListed?: string | null;
}

export interface PlanPricingEntry {
  recordId: string;
  title: string;
  options: Array<{
    optionId: string;
    period: string;
    priceCents: number;
    currency: string;
    caveat: string | null;
  }>;
  features: string[];
  trialDays: number | null;
  seatsIncluded: number | null;
  perSeat: boolean;
  /** monthly×12 − annual, code-computed; null unless both listed
   *  in one currency and the saving is positive. */
  annualSavingCents: number | null;
  annualSavingCurrency: string | null;
}

export interface PlanPricingResult extends SubResultBase {
  kind: 'plan-pricing';
  plans: PlanPricingEntry[];
  /** Visitor asked about a trial in this span; renderer states
   *  the listed trial position honestly (trialDays, or no trial
   *  listed beside the free plan when one exists). */
  trialAsked: boolean;
  /** Visitor asked what a plan includes; renderer prints each
   *  plan's listed features (ledgered), or not-listed. */
  includesAsked?: boolean;
}

/**
 * Booking request start (jan2 sell-gate): the visitor asked to
 * book and a listed booking-option of that kind exists. This is
 * a REQUEST intake — fields to collect, team confirms — never a
 * confirmed booking (record confirmation is 'request-only').
 */
export interface BookingResult extends SubResultBase {
  kind: 'booking-request';
  recordId: string;
  title: string;
  bookingKind: string;
  /** Fields the listed booking option collects, verbatim. */
  fields: string[];
}

export type NonAnswerKind =
  | 'clarify-ambiguous' | 'clarify-conflict' | 'handoff-team'
  | 'decline-out-of-scope' | 'not-listed' | 'capability-decline';

export interface NonAnswerResult extends SubResultBase {
  kind: NonAnswerKind;
  /** Machine reason code; renderer picks the template, never prose here. */
  reason: string;
  /** Records the renderer may name (tenant's own, grounding-safe titles). */
  recordIds: string[];
  titles: string[];
  /** Visitor words for unresolved spans; null otherwise. */
  spanText: string | null;
}

export interface ListingOption {
  optionId: string;
  /** Product form ('single'/'pack2') or service label. */
  label: string;
  variant: string | null;
  units: number;
  /** null = price not listed (named, never invented). */
  priceCents: number | null;
  currency: string | null;
  compareAtCents: number | null;
  availability: string;
  priceBasis: string;
}

export interface ListingEntry {
  recordId: string;
  kind: 'product' | 'service' | 'plan' | 'feature';
  title: string;
  options: ListingOption[];
  /** Feature statement / plan features, verbatim from records. */
  statements: string[];
  buyUrl: string | null;
  imageUrl: string | null;
}

export interface ListingResult extends SubResultBase {
  kind: 'listing';
  entries: ListingEntry[];
  /** True when a bound record was excluded (conflict / not
   *  grounding / nothing listed to state) — renderer must say
   *  the list may be incomplete, never present it as whole. */
  partial: boolean;
  /**
   * Superlative selection applied over the bound set (intent
   * 'compare'): entries are only the winning record(s) — ties
   * all kept, free (0 cents) is a real price and wins cheapest,
   * unpriced records never win. Null for a plain listing.
   */
  selection: 'cheapest' | 'most-expensive' | null;
  /** Visitor asked what the winner/plan includes; renderer
   *  states listed inclusions, or that none are listed. */
  includesAsked?: boolean;
  /**
   * Visitor-stated price bound the selection ranked against
   * ("cheapest under A$20"), ledgered as a budgetBound claim
   * so the rendered bound grounds. budgetNone = no listed
   * price met the bound; entries are then the nearest lowest
   * tie and the renderer must say explicitly that nothing
   * meets the bound before naming them.
   */
  budget?: {
    cents: number;
    currency: string | null;
    exclusive: boolean;
  } | null;
  budgetNone?: boolean;
}

/**
 * Attribute yes/no about one named product/service (hunt
 * 21:53 PKT 2027-01-02). Per asked concept the verdict is
 * 'stated' only when THAT record's own title/description
 * states it (statement quoted verbatim, negation included),
 * else 'not-stated' — the honest unknown. No other record is
 * ever consulted: the waterproof seat cover cannot answer for
 * the cooling vest.
 */
export interface AttributeVerdict {
  concept: string;
  /** Adjective phrase for templates ("waterproof"). */
  label: string;
  labelRu: string;
  verdict: 'stated' | 'not-stated';
  /** Verbatim sentence/title from the bound record, or null. */
  statement: string | null;
}

export interface AttributeResult extends SubResultBase {
  kind: 'attribute';
  recordId: string;
  title: string;
  verdicts: AttributeVerdict[];
}

export type SubResult =
  | QuoteResult | PriceResult | PolicyResult
  | PlanPricingResult | ListingResult | BookingResult
  | AttributeResult | NonAnswerResult;

// ─── Basket aggregate ────────────────────────────────────────────
// One quote per product line + a basket total only when every
// commerce line quoted in one shared currency (spec §3.4). Any
// unquoted line ⇒ partial result naming the remainder, and no
// partial total is ever presented as the total.

export type BasketResult =
  | {
      kind: 'basket-total';
      lineSubrequestIds: string[];
      currency: string;
      totalCents: number;
      /** Product lines only — shipping is never folded in. */
      includesShipping: false;
      claimIds: string[];
    }
  | {
      kind: 'basket-partial';
      quotedLineSubrequestIds: string[];
      unpricedLineSubrequestIds: string[];
      reason: 'unpriced-lines' | 'mixed-currencies';
      includesShipping: false;
      claimIds: [];
    };

export interface DeclineEvent {
  subrequestId: string;
  intent: string;
  reason: string;
}

export interface ExecutorOutput {
  /** One per subrequest, in plan order, then one per unresolved span. */
  results: SubResult[];
  basket: BasketResult | null;
  ledger: Claim[];
  /** For the caller to log (logDecline pattern); executor does no I/O. */
  declineEvents: DeclineEvent[];
}

// ─── Internals ───────────────────────────────────────────────────

const MAX_QUANTITY = 1000;

class Ledger {
  claims: Claim[] = [];
  private seq = 0;
  add(claim: Omit<Claim, 'claimId'>): string {
    const claimId = `${claim.subrequestId}:c${++this.seq}`;
    this.claims.push({ claimId, ...claim });
    return claimId;
  }
  mark(): number {
    return this.claims.length;
  }
  /** Drop claims added since mark — a non-answer grounds nothing. */
  rollback(mark: number): void {
    this.claims.length = mark;
  }
  /** Drop specific claims (superlative losers ground nothing). */
  removeIds(ids: ReadonlySet<string>): void {
    this.claims = this.claims.filter((c) => !ids.has(c.claimId));
  }
}

function nonAnswer(
  sub: PlanSubrequest,
  kind: NonAnswerKind,
  reason: string,
  records: TypedRecord[] = [],
): NonAnswerResult {
  return {
    kind,
    subrequestId: sub.id,
    intent: sub.intent,
    reason,
    recordIds: records.map((r) => r.id),
    titles: records.map((r) => r.title),
    spanText: null,
    claimIds: [],
  };
}

/** Why a record cannot ground a claim, or null when it can. */
function groundingBlock(
  record: TypedRecord,
  now: string,
): { kind: NonAnswerKind; reason: string } | null {
  if (record.status === 'conflict') {
    return { kind: 'clarify-conflict', reason: 'record-conflict' };
  }
  if (canGroundClaim(record, now)) return null;
  if (record.status === 'stale') {
    return { kind: 'handoff-team', reason: 'record-stale' };
  }
  if (record.validUntil && record.validUntil < now) {
    return { kind: 'handoff-team', reason: 'record-expired' };
  }
  if (effectiveConfidence(record) < QUOTE_CONFIDENCE_FLOOR) {
    return { kind: 'handoff-team', reason: 'record-low-confidence' };
  }
  return { kind: 'handoff-team', reason: 'record-not-grounding' };
}

function validMoney(priceCents: unknown, currency: unknown): boolean {
  return Number.isInteger(priceCents) && (priceCents as number) >= 0
    && typeof currency === 'string' && ISO_4217_CODES.has(currency);
}

const STOP_TOKENS = new Set([
  'the', 'a', 'an', 'for', 'and', 'of', 'my', 'me', 'price',
  'cost', 'how', 'much', 'is', 'are', 'ka', 'ki', 'ke', 'total',
  'please', 'want', 'buy', 'get', 'one', 'two', 'three',
]);

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Head-noun binding among same-kind candidates (spec §3.4, the
 * catalogue-live matchProducts rule in miniature): a candidate
 * binds only when the span names its head noun (last distinctive
 * title token) or every distinctive title token. Modifier-only
 * mentions never bind; a tie is ambiguous, never a guess.
 * Returns the bound record, or null when zero/several bind.
 */
function bindBySpan(
  candidates: TypedRecord[],
  spanText: string | null | undefined,
): TypedRecord | null {
  if (!spanText) return null;
  const spanTokens = new Set(tokens(spanText));
  const bound = candidates.filter((record) => {
    const titleTokens = tokens(record.title)
      .filter((t) => t.length >= 3 && !STOP_TOKENS.has(t));
    if (!titleTokens.length) return false;
    const head = titleTokens[titleTokens.length - 1];
    return spanTokens.has(head)
      || titleTokens.every((t) => spanTokens.has(t));
  });
  return bound.length === 1 ? bound[0] : null;
}

/**
 * Resolve candidate IDs to this tenant's records of the wanted
 * kinds. Unknown IDs and other tenants' records are invisible —
 * their titles never leak into a result.
 */
function resolveCandidates(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  kinds: TypedRecord['kind'][],
): { known: TypedRecord[]; wanted: TypedRecord[] } {
  const seen = new Set<string>();
  const known: TypedRecord[] = [];
  for (const id of sub.candidateIds ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const record = byId.get(id);
    if (record) known.push(record);
  }
  return { known, wanted: known.filter((r) => kinds.includes(r.kind)) };
}

// ─── Product / service price + quantity-total ────────────────────

interface MergedProduct {
  primary: ProductRecord;
  options: ProductOption[];
  /** Best duplicate's buy link / image (trust order), never the
   *  arbitrary first candidate's. */
  buyUrl: string | null;
  imageUrl: string | null;
}

/**
 * A duplicate that must not block or price a quote: stale whole,
 * or a sale-garble title observed before the clean primary (the
 * stale AEDT-card shape). A clean, current duplicate disagreeing
 * on price is still a conflict — quarantine is for superseded
 * observations, never a silent winner among current facts.
 */
function isQuarantinedDuplicate(
  record: TypedRecord, primary: TypedRecord,
): boolean {
  if (record.id === primary.id) return false;
  if (record.status === 'stale') return true;
  return titleHasGarbleTokens(record.title)
    && record.observedAt < primary.observedAt;
}

/**
 * Duplicate records for one product (identity or core-title
 * cluster) merge their options in trust order, so a pack option
 * or buy link carried by any duplicate survives. The same
 * form+variant+currency at two current prices is a conflict
 * (never a silent winner, spec §2.7); a quarantined stale/garble
 * duplicate's disagreeing price is dropped, not quoted and not
 * allowed to block the clean record.
 */
function mergeProductDuplicates(
  records: ProductRecord[],
): MergedProduct | 'conflict' {
  const ranked = [...records].sort(recordTrustCompare);
  const primary = ranked[0];
  const byKey = new Map<string, { option: ProductOption; from: ProductRecord }>();
  for (const record of ranked) {
    if (isQuarantinedDuplicate(record, primary)) continue;
    for (const option of record.options) {
      const key = [
        option.form, (option.variant ?? '').toLowerCase(), option.currency,
      ].join('|');
      const existing = byKey.get(key);
      if (existing && existing.option.priceCents !== option.priceCents) {
        if (isQuarantinedDuplicate(record, existing.from)) continue;
        return 'conflict';
      }
      if (!existing) byKey.set(key, { option, from: record });
    }
  }
  const live = ranked.filter((r) => !isQuarantinedDuplicate(r, primary));
  return {
    primary,
    options: [...byKey.values()].map((v) => v.option),
    buyUrl: live.map((r) => r.buyUrl).find((v) => v !== null)
      ?? primary.sourceUrl,
    imageUrl: live.map((r) => r.imageUrl).find((v) => v !== null) ?? null,
  };
}

function productQuote(
  sub: PlanSubrequest,
  merged: MergedProduct,
  quantity: number,
  now: string,
  ledger: Ledger,
): SubResult {
  const { primary } = merged;
  let options = merged.options.filter(
    (o) => validMoney(o.priceCents, o.currency)
      && o.units >= 1 && o.availability !== 'out-of-stock',
  );
  if (sub.variant) {
    const variant = sub.variant.toLowerCase();
    const matching = options.filter(
      (o) => o.variant === null || o.variant.toLowerCase() === variant,
    );
    if (!matching.length) {
      return nonAnswer(sub, 'not-listed', 'variant-not-listed', [primary]);
    }
    options = matching;
  }
  if (!options.length) {
    const anyValid = merged.options.some(
      (o) => validMoney(o.priceCents, o.currency),
    );
    return nonAnswer(
      sub, 'not-listed',
      anyValid ? 'out-of-stock' : 'price-not-listed', [primary],
    );
  }
  const currencies = new Set(options.map((o) => o.currency));
  if (currencies.size > 1) {
    return nonAnswer(sub, 'clarify-ambiguous', 'multiple-currencies', [primary]);
  }

  // Cheapest exact cover via the proven catalogue DP; when no
  // exact combination exists (pack-only), the cheapest cover of
  // quantity..quantity+maxPack-1 units, surplus named — never
  // unit×qty, never an invented pack (spec §3.4).
  const rows: CatalogueRow[] = options.map((o) => ({
    id: o.optionId,
    tenantId: primary.tenantId,
    productId: primary.productId,
    title: primary.title,
    form: o.form,
    units: o.units,
    variant: o.variant,
    priceCents: o.priceCents,
    currency: o.currency,
    compareAtCents: o.compareAtCents,
    sourceUrl: primary.sourceUrl,
    sourceHash: primary.sourceHash,
    observedAt: primary.observedAt,
    validUntil: primary.validUntil,
    approvedByOwner: primary.ownerApproved,
    ownerApproved: primary.ownerApproved,
    status: 'active',
  }));
  const maxUnits = Math.max(...options.map((o) => o.units));
  let best: ReturnType<typeof quoteFromCatalogue> = null;
  for (let n = quantity; n < quantity + maxUnits; n++) {
    const quote = quoteFromCatalogue(rows, n, {
      productId: primary.productId, now,
    });
    if (!quote) continue;
    if (!best
      || quote.totalCents < best.totalCents
      || (quote.totalCents === best.totalCents && quote.qty < best.qty)) {
      best = quote;
    }
    if (n === quantity && best && best.qty === quantity) break;
  }
  if (!best) {
    return nonAnswer(sub, 'handoff-team', 'no-quote-combination', [primary]);
  }

  const parts: QuotePart[] = best.parts.map((p) => ({
    optionId: p.rowId,
    form: p.form,
    variant: p.variant,
    unitsEach: p.unitsEach,
    count: p.count,
    priceCentsEach: p.priceCentsEach,
    subtotalCents: p.subtotalCents,
  }));
  const claimIds = [
    ledger.add({
      subrequestId: sub.id, recordId: primary.id, field: 'title',
      value: primary.title,
    }),
    ledger.add({
      subrequestId: sub.id, recordId: primary.id, field: 'quantity',
      value: quantity,
    }),
    ...parts.map((p) => ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: `option.${p.form}.price`,
      value: p.priceCentsEach, priceCents: p.priceCentsEach,
      currency: best!.currency,
    })),
    ledger.add({
      subrequestId: sub.id, recordId: primary.id, field: 'total',
      value: best.totalCents, priceCents: best.totalCents,
      currency: best.currency,
      operands: parts.map((p) => ({
        optionId: p.optionId, count: p.count,
        priceCentsEach: p.priceCentsEach, currency: best!.currency,
      })),
    }),
  ];
  if (best.qty > quantity) {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: 'unitsDelivered', value: best.qty,
    }));
  }
  // Link claim (Phase 3 integrate): the rendered buy CTA must
  // resolve to the ledger like every other printed fact, bound
  // to this record only — an unledgered link fails verification.
  const buyUrl = merged.buyUrl;
  if (buyUrl) {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: 'buyUrl', value: buyUrl,
    }));
  }
  return {
    kind: 'quote',
    subrequestId: sub.id,
    intent: sub.intent,
    recordId: primary.id,
    title: primary.title,
    requestedQuantity: quantity,
    unitsDelivered: best.qty,
    exact: best.qty === quantity,
    surplusUnits: best.qty - quantity,
    currency: best.currency,
    totalCents: best.totalCents,
    parts,
    equation: best.equation,
    variant: sub.variant,
    buyUrl,
    imageUrl: merged.imageUrl,
    claimIds,
  };
}

function productPrice(
  sub: PlanSubrequest,
  merged: MergedProduct,
  ledger: Ledger,
): SubResult {
  const { primary } = merged;
  let options = merged.options.filter(
    (o) => validMoney(o.priceCents, o.currency) && o.units >= 1,
  );
  if (sub.variant) {
    const variant = sub.variant.toLowerCase();
    options = options.filter(
      (o) => o.variant === null || o.variant.toLowerCase() === variant,
    );
    if (!options.length) {
      return nonAnswer(sub, 'not-listed', 'variant-not-listed', [primary]);
    }
  }
  if (!options.length) {
    return nonAnswer(sub, 'not-listed', 'price-not-listed', [primary]);
  }
  const sorted = [...options].sort(
    (a, b) => a.units - b.units
      || a.priceCents - b.priceCents
      || a.optionId.localeCompare(b.optionId),
  );
  const claimIds = [ledger.add({
    subrequestId: sub.id, recordId: primary.id, field: 'title',
    value: primary.title,
  })];
  const priced: PricedOption[] = sorted.map((o) => {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: `option.${o.form}.price`,
      value: o.priceCents, priceCents: o.priceCents, currency: o.currency,
    }));
    const compareAt = o.compareAtCents !== null
      && o.compareAtCents > o.priceCents ? o.compareAtCents : null;
    if (compareAt !== null) {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id,
        field: `option.${o.form}.compareAt`,
        value: compareAt, priceCents: compareAt, currency: o.currency,
      }));
    }
    return {
      optionId: o.optionId, label: o.form, variant: o.variant,
      units: o.units, priceCents: o.priceCents, currency: o.currency,
      compareAtCents: compareAt, availability: o.availability,
      priceBasis: 'fixed',
    };
  });
  const buyUrl = merged.buyUrl;
  if (buyUrl) {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: 'buyUrl', value: buyUrl,
    }));
  }
  return {
    kind: 'price', subrequestId: sub.id, intent: sub.intent,
    recordId: primary.id, title: primary.title, options: priced,
    buyUrl,
    imageUrl: merged.imageUrl, claimIds,
  };
}

function serviceResult(
  sub: PlanSubrequest,
  record: ServiceRecord,
  ledger: Ledger,
): SubResult {
  let options = record.options;
  if (sub.variant) {
    const variant = sub.variant.toLowerCase();
    options = options.filter(
      (o) => o.label.toLowerCase().includes(variant),
    );
    if (!options.length) {
      return nonAnswer(sub, 'not-listed', 'variant-not-listed', [record]);
    }
  }
  const priced = options.filter(
    (o) => o.priceCents !== null && validMoney(o.priceCents, o.currency),
  );
  if (!priced.length) {
    // quote-only / unlisted price: no number is ever invented.
    return nonAnswer(sub, 'not-listed', 'price-not-listed', [record]);
  }

  if (sub.intent === 'quantity-total') {
    if (priced.length > 1) {
      return nonAnswer(
        sub, 'clarify-ambiguous', 'multiple-service-options', [record],
      );
    }
    const option = priced[0];
    // A 'from' or per-hour price never settles into a total.
    if (option.priceBasis !== 'fixed' && option.priceBasis !== 'per-session') {
      return nonAnswer(
        sub, 'not-listed', `price-basis-${option.priceBasis}`, [record],
      );
    }
    const quantity = sub.quantity as number;
    const totalCents = option.priceCents! * quantity;
    const claimIds = [
      ledger.add({
        subrequestId: sub.id, recordId: record.id, field: 'title',
        value: record.title,
      }),
      ledger.add({
        subrequestId: sub.id, recordId: record.id, field: 'quantity',
        value: quantity,
      }),
      ledger.add({
        subrequestId: sub.id, recordId: record.id,
        field: 'option.price', value: option.priceCents,
        priceCents: option.priceCents!, currency: option.currency!,
      }),
      ledger.add({
        subrequestId: sub.id, recordId: record.id, field: 'total',
        value: totalCents, priceCents: totalCents,
        currency: option.currency!,
        operands: [{
          optionId: option.optionId, count: quantity,
          priceCentsEach: option.priceCents!, currency: option.currency!,
        }],
      }),
    ];
    return {
      kind: 'quote', subrequestId: sub.id, intent: sub.intent,
      recordId: record.id, title: record.title,
      requestedQuantity: quantity, unitsDelivered: quantity,
      exact: true, surplusUnits: 0, currency: option.currency!,
      totalCents,
      parts: [{
        optionId: option.optionId, form: option.label, variant: null,
        unitsEach: 1, count: quantity,
        priceCentsEach: option.priceCents!, subtotalCents: totalCents,
      }],
      equation: quantity === 1
        ? `${option.currency} ${(totalCents / 100).toFixed(2)}`
        : `${quantity} × ${option.currency} `
          + `${(option.priceCents! / 100).toFixed(2)} = `
          + `${option.currency} ${(totalCents / 100).toFixed(2)}`,
      variant: sub.variant, buyUrl: null, imageUrl: null, claimIds,
    };
  }

  const claimIds = [ledger.add({
    subrequestId: sub.id, recordId: record.id, field: 'title',
    value: record.title,
  })];
  const pricedOptions: PricedOption[] = priced.map((o) => {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: record.id, field: 'option.price',
      value: o.priceCents, priceCents: o.priceCents!,
      currency: o.currency!,
    }));
    return {
      optionId: o.optionId, label: o.label, variant: null, units: 1,
      priceCents: o.priceCents!, currency: o.currency!,
      compareAtCents: null, availability: 'unknown',
      priceBasis: o.priceBasis,
    };
  });
  return {
    kind: 'price', subrequestId: sub.id, intent: sub.intent,
    recordId: record.id, title: record.title, options: pricedOptions,
    buyUrl: null, imageUrl: null, claimIds,
  };
}

function commerceResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  const { known, wanted } = resolveCandidates(sub, byId, ['product', 'service']);
  if (!known.length) {
    return nonAnswer(sub, 'handoff-team', 'unknown-candidate');
  }
  if (!wanted.length) {
    return nonAnswer(sub, 'handoff-team', 'candidate-kind-mismatch');
  }

  // Group duplicates (identity or core-title cluster, jan2);
  // distinct products need a unique span binding or the visitor
  // clarifies — a bare head noun shared by two products is
  // ambiguous, never a nearest-price/order bind.
  const clusters = duplicateClusters(wanted)
    .map((g) => [...g].sort(recordTrustCompare));
  let group: TypedRecord[];
  if (clusters.length === 1) {
    group = clusters[0];
  } else {
    const bound = bindBySpan(clusters.map((g) => g[0]), sub.span?.text);
    if (!bound) {
      return nonAnswer(
        sub, 'clarify-ambiguous', 'ambiguous-binding',
        clusters.map((g) => g[0]),
      );
    }
    group = clusters.find((g) => g[0].id === bound.id)!;
  }

  const primary = group[0];
  const block = groundingBlock(primary, now);
  if (block) return nonAnswer(sub, block.kind, block.reason, [primary]);
  // A conflict-status duplicate blocks the quote even when the
  // primary itself is active — unless it is a quarantined stale/
  // garble duplicate superseded by the clean primary.
  const conflicted = group.find((r) => r.status === 'conflict'
    && !isQuarantinedDuplicate(r, primary));
  if (conflicted) {
    return nonAnswer(sub, 'clarify-conflict', 'record-conflict', [primary]);
  }

  if (primary.kind === 'service') {
    return serviceResult(sub, primary, ledger);
  }
  const merged = mergeProductDuplicates(group as ProductRecord[]);
  if (merged === 'conflict') {
    return nonAnswer(sub, 'clarify-conflict', 'duplicate-price-conflict', [primary]);
  }
  if (sub.intent === 'quantity-total' || (sub.quantity ?? 0) > 1) {
    return productQuote(sub, merged, sub.quantity as number, now, ledger);
  }
  if (sub.quantity === 1) {
    return productQuote(sub, merged, 1, now, ledger);
  }
  return productPrice(sub, merged, ledger);
}

// ─── Policy (whole-or-decline) ───────────────────────────────────

const POLICY_SLOTS = [
  'freeShipping', 'shippingCents', 'currency', 'shippingScope',
  'dispatchDays', 'deliveryDays', 'returnWindowDays',
  'exchangeWindowDays', 'conditions', 'sale', 'hours', 'contact',
] as const;

/**
 * Shipping destination outside the listed scope. The visitor
 * naming a country ("ship to the UK", "free in Canada?") or an
 * international class ("ship worldwide?") asks about THAT
 * destination; answering only the scope line ("Free shipping
 * Australia-wide") leaves availability implied. Country names
 * come from ICU region data (no hand-kept country list, no
 * phrase patch); a destination matching the listed scope is
 * in-scope and returns null. City names are not countries and
 * never trigger this — the scope line stands for them.
 */
let regionNamesCache: string[] | null = null;
function regionNames(): string[] {
  if (regionNamesCache) return regionNamesCache;
  const names = new Set<string>();
  try {
    const display = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a += 1) {
      for (let b = 65; b <= 90; b += 1) {
        const code = String.fromCharCode(a, b);
        const name = display.of(code);
        if (name && name !== code && !/unknown/i.test(name)) {
          names.add(name.toLowerCase());
        }
      }
    }
  } catch { /* ICU unavailable: aliases below still apply */ }
  regionNamesCache = [...names].sort((x, y) => y.length - x.length);
  return regionNamesCache;
}
const DESTINATION_ALIASES: Record<string, string> = {
  uk: 'united kingdom', usa: 'united states', uae: 'united arab emirates',
  america: 'united states', britain: 'united kingdom',
  england: 'united kingdom', scotland: 'united kingdom',
  wales: 'united kingdom',
};
function shippingDestinationNotListed(
  spanText: string, scope: string | null,
): string | null {
  const span = spanText.trim();
  if (!span) return null;
  const scopeLower = (scope ?? '').toLowerCase()
    .replace(/-wide\b/g, '').trim();
  const inScope = (name: string) => scopeLower.length > 0
    && (scopeLower.includes(name) || name.includes(scopeLower));
  const intl = /\b(internationally|worldwide|overseas|abroad|globally)\b/i
    .exec(span);
  if (intl && !inScope('worldwide') && !/world|global|international/
    .test(scopeLower)) {
    return 'international destinations';
  }
  // Destination phrase: to/in/for (+ optional the) + place, or a
  // country opening the span ("UK shipping free?").
  const phrase = /\b(?:to|in|for)\s+(the\s+)?([A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*)*)/g;
  let match: RegExpExecArray | null;
  while ((match = phrase.exec(span)) !== null) {
    const words = match[2].toLowerCase().split(/\s+/);
    for (let take = Math.min(words.length, 4); take >= 1; take -= 1) {
      const candidate = words.slice(0, take).join(' ');
      const canonical = DESTINATION_ALIASES[candidate] ?? candidate;
      if (regionNames().includes(canonical)
        || DESTINATION_ALIASES[candidate]) {
        if (inScope(canonical) || inScope(candidate)) return null;
        const visitorWords = match[2].split(/\s+/).slice(0, take)
          .join(' ');
        return `${match[1] ? 'the ' : ''}${visitorWords}`;
      }
    }
  }
  return null;
}

function policyResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  if (!sub.policyTopic) {
    return nonAnswer(sub, 'handoff-team', 'policy-topic-missing');
  }
  const { known, wanted } = resolveCandidates(sub, byId, ['policy']);
  if (!known.length) {
    // Planner bound a policy facet but no policy record is
    // listed for it (candidateIds empty): honest not-listed,
    // never a generic handoff. A registration-identifier ask
    // (ABN/ACN/VAT/…) gets its own reason so the renderer can
    // state plainly that none is listed — absence of a record
    // is the ground, no number is ever invented. Non-empty but
    // unknown IDs are a planner hallucination: handoff stands.
    if (!(sub.candidateIds ?? []).length) {
      const reg = /\b(abn|acn|vat|gst|ein|tax id|registration number)\b/i
        .exec(sub.span?.text ?? '');
      if (reg) {
        return {
          ...nonAnswer(sub, 'not-listed', 'registration-not-listed'),
          spanText: reg[1].toUpperCase(),
        };
      }
      return nonAnswer(sub, 'not-listed', 'policy-not-listed');
    }
    return nonAnswer(sub, 'handoff-team', 'unknown-candidate');
  }
  const topicMatches = (wanted as PolicyRecord[])
    .filter((r) => r.topic === sub.policyTopic);
  // Bound policy records whose statement carries the asked facet
  // (planner concept binding: "damaged" -> a returns record
  // stating the faulty remedy) still answer when no record of
  // the exact topic is listed — but only when the statement
  // actually overlaps the visitor's facet words. A shipping
  // record bound to a returns ask states nothing about returns:
  // not-listed, never the wrong policy dressed as the answer.
  const spanWords = new Set(tokens(sub.span?.text ?? '')
    .filter((w) => w.length >= 4 && w !== 'policy'));
  const statementBound = (wanted as PolicyRecord[]).filter((r) =>
    tokens(`${r.title} ${r.statement}`)
      .some((w) => spanWords.has(w)));
  const topicRecords = topicMatches.length
    ? topicMatches : statementBound;
  if (!topicRecords.length) {
    // No listed policy for this topic — say so, invent nothing.
    return nonAnswer(sub, 'not-listed', 'policy-not-listed');
  }

  // Duplicate policy records for one topic: identical facts dedupe,
  // differing facts conflict. The policy answers whole or not at
  // all — slots are never merged across records or filled in.
  const signature = (r: PolicyRecord) => JSON.stringify(
    POLICY_SLOTS.map((slot) => r[slot]),
  ) + `|${r.statement}`;
  const distinct = new Map<string, PolicyRecord>();
  for (const record of topicRecords) {
    distinct.set(signature(record), record);
  }
  if (distinct.size > 1) {
    return nonAnswer(
      sub, 'clarify-conflict', 'policy-conflict', topicRecords.slice(0, 1),
    );
  }
  const record = [...distinct.values()][0];
  const block = groundingBlock(record, now);
  if (block) return nonAnswer(sub, block.kind, block.reason, [record]);

  const slots: Record<string, unknown> = {};
  const notStated: string[] = [];
  for (const slot of POLICY_SLOTS) {
    const value = record[slot];
    const stated = value !== null
      && !(Array.isArray(value) && value.length === 0);
    if (stated) slots[slot] = value;
    else notStated.push(slot);
  }
  if (!Object.keys(slots).length && !record.statement.trim()) {
    return nonAnswer(sub, 'not-listed', 'policy-not-listed', [record]);
  }
  // A sale with no published end date: the deadline is not stated
  // and must never be rendered as one (spec §2.5).
  if (record.sale && !record.sale.endsAt) notStated.push('sale.endsAt');
  if (record.sale && !record.sale.startsAt) notStated.push('sale.startsAt');

  const claimIds: string[] = [];
  for (const [slot, value] of Object.entries(slots)) {
    if (slot === 'shippingCents' && typeof value === 'number'
      && record.currency && ISO_4217_CODES.has(record.currency)) {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: record.id, field: slot,
        value, priceCents: value, currency: record.currency,
      }));
    } else if (slot === 'sale' && record.sale) {
      for (const dateField of ['startsAt', 'endsAt'] as const) {
        const iso = record.sale[dateField];
        if (iso) {
          claimIds.push(ledger.add({
            subrequestId: sub.id, recordId: record.id,
            field: `sale.${dateField}`, value: iso,
          }));
        }
      }
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: record.id, field: 'sale',
        value: record.sale.name,
      }));
    } else {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: record.id, field: slot,
        value: (typeof value === 'string' || typeof value === 'number'
          || typeof value === 'boolean') ? value : JSON.stringify(value),
      }));
    }
  }
  // Contact link claims: the renderer prints the listed email /
  // contact page, so each needs its own exact-value ledger claim
  // (the JSON 'contact' slot claim cannot ground a link).
  if (record.contact?.email) {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: record.id,
      field: 'contact.email', value: record.contact.email,
    }));
  }
  if (record.contact?.contactPageUrl) {
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: record.id,
      field: 'contact.contactPageUrl',
      value: record.contact.contactPageUrl,
    }));
  }
  return {
    kind: 'policy', subrequestId: sub.id, intent: sub.intent,
    recordId: record.id, title: record.title, topic: record.topic,
    negated: sub.negated ?? false, slots, notStated,
    statement: record.statement, claimIds,
    destinationNotListed: record.topic === 'shipping'
      ? shippingDestinationNotListed(
        sub.span?.text ?? '', record.shippingScope)
      : null,
  };
}

// ─── Plan pricing ────────────────────────────────────────────────

function planPricingResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  const { known, wanted } = resolveCandidates(sub, byId, ['plan']);
  if (!known.length) {
    // Facet bound, no plan listed: honest not-listed (a
    // capability-blocked tenant never reaches here — the
    // validator flags it for the capability response).
    return (sub.candidateIds ?? []).length
      ? nonAnswer(sub, 'handoff-team', 'unknown-candidate')
      : nonAnswer(sub, 'not-listed', 'plan-not-listed');
  }
  if (!wanted.length) {
    return nonAnswer(sub, 'handoff-team', 'candidate-kind-mismatch');
  }
  if (sub.quantity !== null && sub.quantity !== undefined) {
    // Seat-count arithmetic is not derivable from listed facts
    // alone (seatsIncluded semantics) — clarify, never multiply.
    return nonAnswer(
      sub, 'clarify-ambiguous', 'seat-quantity-not-derivable',
      wanted.slice(0, 1),
    );
  }

  // Group duplicate ladders by plan identity; same period at two
  // prices (within or across duplicates) is a conflict, and one
  // conflicted/un-groundable plan blocks the whole ladder — a
  // partial ladder beside a contradictory one is the defect class.
  const byPlan = new Map<string, PlanRecord[]>();
  for (const record of wanted as PlanRecord[]) {
    byPlan.set(record.planId, [...(byPlan.get(record.planId) ?? []), record]);
  }
  const plans: PlanPricingEntry[] = [];
  const claimIds: string[] = [];
  for (const group of byPlan.values()) {
    const primary = group[0];
    const block = groundingBlock(primary, now);
    if (block) return nonAnswer(sub, block.kind, block.reason, [primary]);
    if (group.some((r) => r.status === 'conflict')) {
      return nonAnswer(sub, 'clarify-conflict', 'record-conflict', [primary]);
    }
    const byPeriod = new Map<string, PlanRecord['options'][number]>();
    for (const record of group) {
      for (const option of record.options) {
        if (!validMoney(option.priceCents, option.currency)) continue;
        const key = `${option.period}|${option.currency}`;
        const existing = byPeriod.get(key);
        if (existing && existing.priceCents !== option.priceCents) {
          return nonAnswer(
            sub, 'clarify-conflict', 'duplicate-price-conflict', [primary],
          );
        }
        if (!existing) byPeriod.set(key, option);
      }
    }
    const options = [...byPeriod.values()].sort(
      (a, b) => a.period.localeCompare(b.period)
        || a.priceCents - b.priceCents,
    );
    if (!options.length) {
      return nonAnswer(sub, 'not-listed', 'plan-price-not-listed', [primary]);
    }
    const monthly = options.find((o) => o.period === 'monthly');
    const annual = options.find((o) => o.period === 'annual');
    let annualSavingCents: number | null = null;
    let annualSavingCurrency: string | null = null;
    if (monthly && annual && monthly.currency === annual.currency) {
      const saving = monthly.priceCents * 12 - annual.priceCents;
      if (saving > 0) {
        annualSavingCents = saving;
        annualSavingCurrency = monthly.currency;
      }
    }
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id, field: 'title',
      value: primary.title,
    }));
    for (const option of options) {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id,
        field: `option.${option.period}.price`,
        value: option.priceCents, priceCents: option.priceCents,
        currency: option.currency,
      }));
      if (option.caveat) {
        claimIds.push(ledger.add({
          subrequestId: sub.id, recordId: primary.id,
          field: `option.${option.period}.caveat`, value: option.caveat,
        }));
      }
    }
    if (annualSavingCents !== null) {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id,
        field: 'annualSaving', value: annualSavingCents,
        priceCents: annualSavingCents,
        currency: annualSavingCurrency!,
        operands: [
          {
            optionId: monthly!.optionId, count: 12,
            priceCentsEach: monthly!.priceCents,
            currency: monthly!.currency,
          },
          {
            optionId: annual!.optionId, count: -1,
            priceCentsEach: annual!.priceCents,
            currency: annual!.currency,
          },
        ],
      }));
    }
    if (primary.trialDays !== null) {
      claimIds.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id, field: 'trialDays',
        value: primary.trialDays,
      }));
    }
    if (/\b(include|includes|included|including)\b/i
      .test(sub.span?.text ?? '')) {
      for (const feature of primary.features) {
        claimIds.push(ledger.add({
          subrequestId: sub.id, recordId: primary.id,
          field: 'feature', value: feature,
        }));
      }
    }
    plans.push({
      recordId: primary.id, title: primary.title,
      options: options.map((o) => ({
        optionId: o.optionId, period: o.period,
        priceCents: o.priceCents, currency: o.currency,
        caveat: o.caveat,
      })),
      features: [...primary.features],
      trialDays: primary.trialDays,
      seatsIncluded: primary.seatsIncluded,
      perSeat: primary.perSeat,
      annualSavingCents, annualSavingCurrency,
    });
  }
  // Deterministic ladder order: cheapest monthly (else cheapest
  // option) first, title as tie-break.
  const ladderKey = (p: PlanPricingEntry) => Math.min(
    ...p.options.map((o) => o.priceCents),
  );
  plans.sort(
    (a, b) => ladderKey(a) - ladderKey(b) || a.title.localeCompare(b.title),
  );
  return {
    kind: 'plan-pricing', subrequestId: sub.id, intent: sub.intent,
    plans, claimIds,
    trialAsked: /\btrial\b/i.test(sub.span?.text ?? ''),
    includesAsked: /\b(include|includes|included|including)\b/i
      .test(sub.span?.text ?? ''),
  };
}


// ─── Booking request (jan2 sell-gate) ───────────────────────────

function bookingResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  const { known, wanted } = resolveCandidates(
    sub, byId, ['booking-option']);
  const options = wanted.filter(
    (r) => r.kind === 'booking-option'
      && r.bookingKind === sub.bookingKind);
  if (!options.length) {
    // Booking facet bound but no listed option of that kind:
    // honest not-listed. Capability-blocked kinds never reach
    // here (validator flags them for the capability response).
    void known;
    return nonAnswer(sub, 'not-listed', 'booking-not-listed');
  }
  const record = options[0];
  if (record.kind !== 'booking-option') {
    return nonAnswer(sub, 'not-listed', 'booking-not-listed');
  }
  const block = groundingBlock(record, now);
  if (block) return nonAnswer(sub, block.kind, block.reason, [record]);
  const claimIds = [ledger.add({
    subrequestId: sub.id, recordId: record.id, field: 'title',
    value: record.title,
  }), ledger.add({
    subrequestId: sub.id, recordId: record.id,
    field: 'booking.fields', value: record.fields.join(','),
  })];
  return {
    kind: 'booking-request', subrequestId: sub.id,
    intent: sub.intent, recordId: record.id, title: record.title,
    bookingKind: record.bookingKind, fields: [...record.fields],
    claimIds,
  };
}

// ─── Listing / features (Phase 4 slice) ──────────────────────────
// general-info / features / how-it-works over bound records.
// Every bound record that can ground a claim becomes one entry:
// service/product options (unpriced options named without a
// number), feature statements verbatim (qualifiers ride inside
// the statement), plan features (plan prices stay with
// plan-pricing — a feature ask never re-quotes the ladder).
// A conflict / stale / low-confidence record is excluded whole
// and the result is marked partial; it never silently vanishes
// and its price is never picked from the conflicting pair.

function listingResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  const { known, wanted } = resolveCandidates(
    sub, byId, ['product', 'service', 'plan', 'feature']);
  if (!known.length) {
    // Facet bound with no candidate at all (capability-question
    // half with no overlapping feature record; dietary/menu
    // attribute half of a compound ask with no listed record
    // stating it): honest not-listed, like plan/policy facets.
    // Non-empty but unknown IDs stay a handoff (planner
    // hallucination).
    if (!(sub.candidateIds ?? []).length
      && (sub.intent === 'features' || sub.intent === 'availability')) {
      return nonAnswer(sub, 'not-listed',
        sub.intent === 'availability'
          ? 'availability-not-listed' : 'listing-not-listed');
    }
    return nonAnswer(sub, 'handoff-team', 'listing-no-records');
  }
  if (!wanted.length) {
    return nonAnswer(sub, 'handoff-team', 'candidate-kind-mismatch');
  }

  // Group duplicates (identity or core-title cluster, jan2) so a
  // stale garble duplicate never lists as a second product/card.
  const groups = duplicateClusters(wanted)
    .map((g) => [...g].sort(recordTrustCompare));

  const entries: ListingEntry[] = [];
  const entryClaimIds: string[][] = [];
  const claimIds: string[] = [];
  let excluded = 0;
  let excludedConflict = false;

  for (const group of groups) {
    const primary = group[0];
    const block = groundingBlock(primary, now);
    const blockingConflict = group.some((r) => r.status === 'conflict'
      && !isQuarantinedDuplicate(r, primary));
    if (block || blockingConflict) {
      excluded += 1;
      if (block?.kind === 'clarify-conflict' || blockingConflict) {
        excludedConflict = true;
      }
      continue;
    }

    const entryClaims: string[] = [ledger.add({
      subrequestId: sub.id, recordId: primary.id, field: 'title',
      value: primary.title,
    })];
    const options: ListingOption[] = [];
    const statements: string[] = [];
    let buyUrl: string | null = null;
    let imageUrl: string | null = null;
    let conflict = false;

    if (primary.kind === 'product') {
      const merged = mergeProductDuplicates(group as ProductRecord[]);
      if (merged === 'conflict') conflict = true;
      else {
        for (const o of [...merged.options].sort(
          (a, b) => a.units - b.units || a.priceCents - b.priceCents)) {
          if (!validMoney(o.priceCents, o.currency) || o.units < 1) continue;
          entryClaims.push(ledger.add({
            subrequestId: sub.id, recordId: primary.id,
            field: `option.${o.form}.price`,
            value: o.priceCents, priceCents: o.priceCents,
            currency: o.currency,
          }));
          const compareAt = o.compareAtCents !== null
            && o.compareAtCents > o.priceCents ? o.compareAtCents : null;
          if (compareAt !== null) {
            entryClaims.push(ledger.add({
              subrequestId: sub.id, recordId: primary.id,
              field: `option.${o.form}.compareAt`,
              value: compareAt, priceCents: compareAt, currency: o.currency,
            }));
          }
          options.push({
            optionId: o.optionId, label: o.form, variant: o.variant,
            units: o.units, priceCents: o.priceCents, currency: o.currency,
            compareAtCents: compareAt, availability: o.availability,
            priceBasis: 'fixed',
          });
        }
        buyUrl = merged.buyUrl;
        imageUrl = merged.imageUrl;
      }
    } else if (primary.kind === 'service') {
      const byLabel = new Map<string, ListingOption>();
      for (const record of group as ServiceRecord[]) {
        for (const o of record.options) {
          const priced = o.priceCents !== null
            && validMoney(o.priceCents, o.currency);
          const key = o.label.toLowerCase();
          const existing = byLabel.get(key);
          if (existing && (existing.priceCents !== (priced ? o.priceCents : null)
            || existing.currency !== (priced ? o.currency : null))) {
            conflict = true;
            break;
          }
          if (!existing) {
            byLabel.set(key, {
              optionId: o.optionId, label: o.label, variant: null, units: 1,
              priceCents: priced ? o.priceCents : null,
              currency: priced ? o.currency : null,
              compareAtCents: null, availability: 'unknown',
              priceBasis: o.priceBasis,
            });
          }
        }
        if (conflict) break;
      }
      if (!conflict) {
        for (const o of byLabel.values()) {
          if (o.priceCents !== null && o.currency) {
            entryClaims.push(ledger.add({
              subrequestId: sub.id, recordId: primary.id,
              field: 'option.price', value: o.priceCents,
              priceCents: o.priceCents, currency: o.currency,
            }));
          }
          options.push(o);
        }
      }
    } else if (primary.kind === 'feature') {
      const distinct = [...new Set(
        (group as FeatureRecord[]).map((r) => r.statement.trim()))]
        .filter(Boolean);
      if (distinct.length > 1) conflict = true;
      else if (distinct.length === 1) {
        statements.push(distinct[0]);
        entryClaims.push(ledger.add({
          subrequestId: sub.id, recordId: primary.id,
          field: 'statement', value: distinct[0],
        }));
      }
    } else if (primary.kind === 'plan') {
      const features = [...new Set(
        (group as PlanRecord[]).flatMap((r) => r.features)
          .map((f) => f.trim()).filter(Boolean))];
      for (const feature of features) {
        statements.push(feature);
        entryClaims.push(ledger.add({
          subrequestId: sub.id, recordId: primary.id,
          field: 'feature', value: feature,
        }));
      }
      if (sub.intent === 'compare') {
        // A superlative over plans selects on price; a plain
        // feature listing never re-quotes the ladder.
        const seen = new Set<string>();
        for (const record of group as PlanRecord[]) {
          for (const o of record.options) {
            const key = `${o.period}:${o.currency}:${o.priceCents}`;
            if (seen.has(key) || !validMoney(o.priceCents, o.currency)) {
              continue;
            }
            seen.add(key);
            entryClaims.push(ledger.add({
              subrequestId: sub.id, recordId: primary.id,
              field: 'option.price', value: o.priceCents,
              priceCents: o.priceCents, currency: o.currency,
            }));
            options.push({
              optionId: o.optionId, label: o.period, variant: null,
              units: 1, priceCents: o.priceCents, currency: o.currency,
              compareAtCents: null, availability: 'unknown',
              priceBasis: o.period === 'monthly' ? 'per-month'
                : o.period === 'annual' ? 'per-year' : 'fixed',
            });
          }
        }
      }
    }

    // Availability (dietary/menu attribute) entries state the
    // listed description verbatim — it is the record text that
    // grounds the attribute ("Vegan."), so a title+price line
    // alone never leaves the visitor to guess why it matched.
    // Plain listings keep title+price only.
    if (!conflict && sub.intent === 'availability'
      && (primary.kind === 'product' || primary.kind === 'service')
      && primary.description?.trim()) {
      const description = primary.description.trim();
      statements.push(description);
      entryClaims.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id,
        field: 'description', value: description,
      }));
    }

    if (conflict) {
      excluded += 1;
      excludedConflict = true;
      // Roll back this entry's claims: an excluded record grounds
      // nothing in the rendered list.
      ledger.rollback(ledger.mark() - entryClaims.length);
      continue;
    }
    if (!options.length && !statements.length
      && primary.kind !== 'product' && primary.kind !== 'service') {
      // Plan with no listed features / feature with no statement:
      // nothing honest to state for this entry.
      excluded += 1;
      ledger.rollback(ledger.mark() - entryClaims.length);
      continue;
    }
    if (buyUrl) {
      entryClaims.push(ledger.add({
        subrequestId: sub.id, recordId: primary.id,
        field: 'buyUrl', value: buyUrl,
      }));
    }
    claimIds.push(...entryClaims);
    entryClaimIds.push(entryClaims);
    entries.push({
      recordId: primary.id,
      kind: primary.kind as ListingEntry['kind'],
      title: primary.title, options, statements, buyUrl, imageUrl,
    });
  }

  if (!entries.length) {
    return excludedConflict
      ? nonAnswer(sub, 'clarify-conflict', 'record-conflict',
        wanted.slice(0, 1))
      : nonAnswer(sub, 'not-listed', 'listing-not-listed');
  }

  if (sub.intent === 'compare') {
    // Superlative selection over the bound set. Root class of
    // the cheapest-service live fail: a free record (0 cents)
    // is priced and wins; an unpriced record has no price to
    // rank and never wins by absence. Selection is per
    // currency — amounts in different currencies cannot rank
    // against each other, so each currency keeps its winner
    // and the result is partial.
    const selection = sub.selection ?? 'cheapest';
    interface Candidate {
      entryIndex: number; option: ListingOption;
    }
    const candidates: Candidate[] = [];
    entries.forEach((entry, entryIndex) => {
      for (const option of entry.options) {
        if (option.priceCents !== null && option.currency
          && validMoney(option.priceCents, option.currency)) {
          candidates.push({ entryIndex, option });
        }
      }
    });
    if (!candidates.length) {
      return nonAnswer(sub, 'not-listed', 'compare-no-priced-records');
    }
    const currencies = [...new Set(
      candidates.map((c) => c.option.currency as string))];
    // Visitor-stated price bound ("cheapest under A$20"): rank
    // only prices meeting the bound, in the bound's currency
    // when the visitor named one. Nothing meeting the bound is
    // an explicit answer, never a silent substitution: the
    // nearest lowest tie is returned flagged budgetNone so the
    // renderer states "nothing listed under …" first. A bound
    // in a currency no candidate uses cannot be checked
    // against listed prices — not-listed, never converted.
    const budget = sub.budget ?? null;
    let budgetNone = false;
    let rankPool = candidates;
    if (budget) {
      const inBoundCurrency = budget.currency
        ? candidates.filter(
          (c) => c.option.currency === budget.currency)
        : candidates;
      if (!inBoundCurrency.length) {
        return nonAnswer(sub, 'not-listed', 'compare-budget-currency');
      }
      const meets = (c: Candidate) => budget.exclusive
        ? (c.option.priceCents as number) < budget.cents
        : (c.option.priceCents as number) <= budget.cents;
      const within = inBoundCurrency.filter(meets);
      if (within.length) {
        rankPool = within;
      } else {
        budgetNone = true;
        rankPool = inBoundCurrency;
      }
    }
    const winners: Candidate[] = [];
    for (const currency of currencies) {
      const inCurrency = rankPool.filter(
        (c) => c.option.currency === currency);
      if (!inCurrency.length) continue;
      // budgetNone names the nearest lowest tie whatever the
      // selection direction was — it is the closest listed
      // price to the bound from above.
      const extreme = selection === 'cheapest' || budgetNone
        ? Math.min(...inCurrency.map((c) => c.option.priceCents as number))
        : Math.max(...inCurrency.map((c) => c.option.priceCents as number));
      winners.push(...inCurrency.filter(
        (c) => c.option.priceCents === extreme));
    }
    const winnerIndexes = [...new Set(winners.map((w) => w.entryIndex))];
    const unpricedEntries = entries.filter((entry) => !entry.options
      .some((o) => o.priceCents !== null && o.currency)).length;
    const keptClaimIds: string[] = [];
    const dropClaimIds = new Set<string>();
    const selectedEntries = winnerIndexes.map((entryIndex) => {
      const entry = entries[entryIndex];
      const winningOptions = winners
        .filter((w) => w.entryIndex === entryIndex)
        .map((w) => w.option);
      const winningKeys = new Set(winningOptions.map(
        (o) => `${o.currency}:${o.priceCents}`));
      for (const claimId of entryClaimIds[entryIndex]) {
        const claim = ledger.claims.find((c) => c.claimId === claimId);
        const isWinningMoney = claim?.priceCents !== undefined
          && claim.currency
          && winningKeys.has(`${claim.currency}:${claim.priceCents}`)
          && !claim.field.includes('compareAt');
        if (!claim || claim.priceCents === undefined || isWinningMoney) {
          keptClaimIds.push(claimId);
        } else {
          dropClaimIds.add(claimId);
        }
      }
      return { ...entry, options: winningOptions };
    });
    entries.forEach((_, entryIndex) => {
      if (!winnerIndexes.includes(entryIndex)) {
        entryClaimIds[entryIndex].forEach((id) => dropClaimIds.add(id));
      }
    });
    ledger.removeIds(dropClaimIds);
    if (budget) {
      // The visitor's own bound, ledgered so the rendered
      // "nothing listed under A$20" grounds like any money.
      // Currency falls back to the ranked pool's currency when
      // the visitor wrote a bare amount.
      keptClaimIds.push(ledger.add({
        subrequestId: sub.id, recordId: null, field: 'budgetBound',
        value: budget.cents, priceCents: budget.cents,
        currency: budget.currency
          ?? (winners[0]?.option.currency as string),
      }));
    }
    return {
      kind: 'listing', subrequestId: sub.id, intent: sub.intent,
      entries: selectedEntries,
      partial: excluded > 0 || unpricedEntries > 0
        || currencies.length > 1,
      claimIds: keptClaimIds,
      selection,
      includesAsked: /\b(include|includes|included|including)\b/i
        .test(sub.span?.text ?? ''),
      budget, budgetNone,
    };
  }

  return {
    kind: 'listing', subrequestId: sub.id, intent: sub.intent,
    entries, partial: excluded > 0, claimIds, selection: null,
    includesAsked: /\b(include|includes|included|including)\b/i
      .test(sub.span?.text ?? ''),
  };
}

// ─── Attribute yes/no bound to the named record ──────────────────
//
// Closed attribute-concept class (hunt 21:53 PKT 2027-01-02):
// the visitor asks whether a NAMED product/service has a
// property (waterproof, swim, washable, chew-proof, …). Legacy
// answered from tenant-wide knowledge text, so "waterproof"
// anywhere in the catalogue (the seat cover) substituted for
// the vest and no direct answer was bound to the named
// product. Here the concept words only NAME the facet; the
// verdict comes solely from the bound record's own
// title/description sentences. Ask words and evidence words
// differ where visitors ask by use ("can my dog swim in it")
// but listings state a property ("waterproof") — swim stays
// its own concept so a waterproof statement is never dressed
// as a swimming guarantee; the renderer quotes, never says
// "yes" on the record's behalf.

export interface AttributeConcept {
  key: string;
  label: string;
  labelRu: string;
  /** Visitor ask phrases (lowercase, hyphen/space variants). */
  ask: string[];
  /** Phrases that state the property in a listing. */
  evidence: string[];
}

export const ATTRIBUTE_CONCEPTS: readonly AttributeConcept[] = [
  { key: 'waterproof', label: 'waterproof', labelRu: 'waterproof',
    ask: ['waterproof', 'water proof'],
    evidence: ['waterproof', 'water proof', 'water-resistant',
      'water resistant'] },
  { key: 'swim', label: 'suitable for swimming',
    labelRu: 'swimming ke liye theek',
    ask: ['swim', 'swimming', 'pool'],
    evidence: ['swim', 'swimming'] },
  { key: 'washable', label: 'washable', labelRu: 'washable',
    ask: ['washable', 'machine wash', 'can i wash', 'wash it',
      'wash kar'],
    evidence: ['washable', 'machine-washable', 'machine washable',
      'hand wash', 'hand-wash'] },
  { key: 'chew-proof', label: 'chew-proof', labelRu: 'chew-proof',
    ask: ['chew-proof', 'chew proof', 'chew resistant',
      'chew-resistant', 'chew through'],
    evidence: ['chew-proof', 'chew proof', 'chew-resistant',
      'chew resistant'] },
  { key: 'non-toxic', label: 'non-toxic', labelRu: 'non-toxic',
    ask: ['non-toxic', 'non toxic', 'toxic', 'safe to lick'],
    evidence: ['non-toxic', 'non toxic', 'toxin-free'] },
  { key: 'vegan', label: 'vegan', labelRu: 'vegan',
    ask: ['vegan'], evidence: ['vegan'] },
  { key: 'gluten-free', label: 'gluten-free', labelRu: 'gluten-free',
    ask: ['gluten-free', 'gluten free'],
    evidence: ['gluten-free', 'gluten free'] },
  { key: 'halal', label: 'halal', labelRu: 'halal',
    ask: ['halal'], evidence: ['halal'] },
  { key: 'organic', label: 'organic', labelRu: 'organic',
    ask: ['organic'], evidence: ['organic'] },
  { key: 'sugar-free', label: 'sugar-free', labelRu: 'sugar-free',
    ask: ['sugar-free', 'sugar free'],
    evidence: ['sugar-free', 'sugar free'] },
  { key: 'bpa-free', label: 'BPA-free', labelRu: 'BPA-free',
    ask: ['bpa-free', 'bpa free'], evidence: ['bpa-free', 'bpa free'] },
  { key: 'adjustable', label: 'adjustable', labelRu: 'adjustable',
    ask: ['adjustable'], evidence: ['adjustable'] },
  { key: 'rechargeable', label: 'rechargeable',
    labelRu: 'rechargeable',
    ask: ['rechargeable'], evidence: ['rechargeable'] },
  { key: 'foldable', label: 'foldable', labelRu: 'foldable',
    ask: ['foldable'], evidence: ['foldable'] },
  { key: 'removable', label: 'removable', labelRu: 'removable',
    ask: ['removable'], evidence: ['removable'] },
  { key: 'breathable', label: 'breathable', labelRu: 'breathable',
    ask: ['breathable'], evidence: ['breathable'] },
  { key: 'insulated', label: 'insulated', labelRu: 'insulated',
    ask: ['insulated'], evidence: ['insulated'] },
  { key: 'leak-proof', label: 'leak-proof', labelRu: 'leak-proof',
    ask: ['leak-proof', 'leak proof'],
    evidence: ['leak-proof', 'leak proof'] },
  { key: 'scratch-resistant', label: 'scratch-resistant',
    labelRu: 'scratch-resistant',
    ask: ['scratch-resistant', 'scratch resistant', 'scratch-proof'],
    evidence: ['scratch-resistant', 'scratch resistant',
      'scratch-proof'] },
  { key: 'stain-resistant', label: 'stain-resistant',
    labelRu: 'stain-resistant',
    ask: ['stain-resistant', 'stain resistant', 'stain-proof'],
    evidence: ['stain-resistant', 'stain resistant', 'stain-proof'] },
  { key: 'heat-resistant', label: 'heat-resistant',
    labelRu: 'heat-resistant',
    ask: ['heat-resistant', 'heat resistant', 'heat-proof'],
    evidence: ['heat-resistant', 'heat resistant', 'heat-proof'] },
  { key: 'microwave-safe', label: 'microwave-safe',
    labelRu: 'microwave-safe',
    ask: ['microwave-safe', 'microwave safe', 'microwave'],
    evidence: ['microwave-safe', 'microwave safe'] },
  { key: 'dishwasher-safe', label: 'dishwasher-safe',
    labelRu: 'dishwasher-safe',
    ask: ['dishwasher-safe', 'dishwasher safe', 'dishwasher'],
    evidence: ['dishwasher-safe', 'dishwasher safe'] },
  { key: 'freezer-safe', label: 'freezer-safe',
    labelRu: 'freezer-safe',
    ask: ['freezer-safe', 'freezer safe', 'freezer'],
    evidence: ['freezer-safe', 'freezer safe'] },
  { key: 'windproof', label: 'windproof', labelRu: 'windproof',
    ask: ['windproof'], evidence: ['windproof'] },
  { key: 'rust-proof', label: 'rust-proof', labelRu: 'rust-proof',
    ask: ['rust-proof', 'rust proof'],
    evidence: ['rust-proof', 'rust proof'] },
  { key: 'unbreakable', label: 'unbreakable', labelRu: 'unbreakable',
    ask: ['unbreakable', 'shatterproof', 'shatter-proof'],
    evidence: ['unbreakable', 'shatterproof', 'shatter-proof'] },
];

function phraseInText(phrase: string, textLower: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[\s-]+/g, '[\\s-]+');
  return new RegExp(`\\b${escaped}\\b`).test(textLower);
}

/** Attribute concepts a text asks about, in table order. */
export function attributeConceptsInText(
  text: string,
): AttributeConcept[] {
  const lower = ` ${(text ?? '').toLowerCase()} `;
  return ATTRIBUTE_CONCEPTS.filter(
    (c) => c.ask.some((phrase) => phraseInText(phrase, lower)));
}

/**
 * The bound record's own sentence stating a concept, or null.
 * Title counts (a title is the listing's own statement);
 * description sentences are quoted whole so a negated
 * statement ("not waterproof") renders its negation, never a
 * bare "yes". Duplicate records of the same product may each
 * carry part of the description — same product, so any of
 * them may state it; a different product never may.
 */
function attributeStatement(
  group: TypedRecord[], concept: AttributeConcept,
): string | null {
  for (const record of group) {
    if (isQuarantinedDuplicate(record, group[0])) continue;
    const description = (record as ProductRecord).description ?? null;
    const sentences = description
      ? description.split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim()).filter(Boolean)
      : [];
    for (const sentence of sentences) {
      const lower = sentence.toLowerCase();
      if (concept.evidence.some((p) => phraseInText(p, lower))) {
        return sentence.slice(0, 300);
      }
    }
    const titleLower = record.title.toLowerCase();
    if (concept.evidence.some((p) => phraseInText(p, titleLower))) {
      return record.title;
    }
  }
  return null;
}

function attributeResult(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  ledger: Ledger,
): SubResult {
  const concepts = attributeConceptsInText(sub.span?.text ?? '');
  if (!concepts.length) {
    return nonAnswer(sub, 'handoff-team', 'attribute-concept-missing');
  }
  const { known, wanted } = resolveCandidates(
    sub, byId, ['product', 'service']);
  if (!known.length) {
    return nonAnswer(sub, 'handoff-team', 'unknown-candidate');
  }
  if (!wanted.length) {
    return nonAnswer(sub, 'handoff-team', 'candidate-kind-mismatch');
  }
  // Same binding discipline as commerce: duplicates of one
  // product group together; distinct products need a unique
  // span binding or the visitor clarifies — the attribute is
  // never answered for a guessed product.
  const clusters = duplicateClusters(wanted)
    .map((g) => [...g].sort(recordTrustCompare));
  let group: TypedRecord[];
  if (clusters.length === 1) {
    group = clusters[0];
  } else {
    const bound = bindBySpan(clusters.map((g) => g[0]), sub.span?.text);
    if (!bound) {
      return nonAnswer(
        sub, 'clarify-ambiguous', 'ambiguous-binding',
        clusters.map((g) => g[0]),
      );
    }
    group = clusters.find((g) => g[0].id === bound.id)!;
  }
  const primary = group[0];
  const block = groundingBlock(primary, now);
  if (block) return nonAnswer(sub, block.kind, block.reason, [primary]);
  const conflicted = group.find((r) => r.status === 'conflict'
    && !isQuarantinedDuplicate(r, primary));
  if (conflicted) {
    return nonAnswer(sub, 'clarify-conflict', 'record-conflict', [primary]);
  }

  const claimIds = [ledger.add({
    subrequestId: sub.id, recordId: primary.id, field: 'title',
    value: primary.title,
  })];
  const verdicts: AttributeVerdict[] = concepts.map((concept) => {
    const statement = attributeStatement(group, concept);
    claimIds.push(ledger.add({
      subrequestId: sub.id, recordId: primary.id,
      field: `attribute.${concept.key}`,
      value: statement ?? 'not-stated',
    }));
    return {
      concept: concept.key, label: concept.label,
      labelRu: concept.labelRu,
      verdict: statement ? 'stated' as const : 'not-stated' as const,
      statement,
    };
  });
  return {
    kind: 'attribute', subrequestId: sub.id, intent: sub.intent,
    recordId: primary.id, title: primary.title, verdicts, claimIds,
  };
}

// ─── Executor entry point ────────────────────────────────────────

const SLICE_INTENTS: ReadonlySet<string> = new Set([
  'price', 'quantity-total', 'policy', 'plan-pricing',
  'general-info', 'features', 'how-it-works', 'compare',
  'booking', 'attribute', 'availability',
]);

export function executePlan(
  plan: TypedPlan,
  records: TypedRecord[],
  ctx: ExecutorContext,
): ExecutorOutput {
  const now = ctx.now ?? new Date().toISOString();
  const ledger = new Ledger();
  // Tenant isolation at the executor boundary: another tenant's
  // record is indistinguishable from an unknown ID.
  const byId = new Map(
    records.filter((r) => r.tenantId === ctx.tenantId)
      .map((r) => [r.id, r]),
  );
  const caps = ctx.capabilities ?? {};
  const results: SubResult[] = [];

  for (const sub of plan.subrequests ?? []) {
    results.push(executeSubrequest(sub, byId, now, caps, ledger));
  }
  // Uncovered message content becomes a typed handoff, in order —
  // the facet-drop class dies here, not by enumeration (§3.3.3).
  (plan.unresolvedSpans ?? []).forEach((span, i) => {
    results.push({
      kind: 'handoff-team',
      subrequestId: `unresolved-${i + 1}`,
      intent: 'unresolved',
      reason: 'unresolved-span',
      recordIds: [], titles: [], spanText: span.text, claimIds: [],
    });
  });
  if (!results.length) {
    results.push({
      kind: 'handoff-team', subrequestId: 'empty-plan',
      intent: 'unresolved', reason: 'empty-plan',
      recordIds: [], titles: [], spanText: null, claimIds: [],
    });
  }

  const basket = basketAggregate(plan, results, ledger);
  const declineEvents: DeclineEvent[] = results
    .filter((r): r is NonAnswerResult => !(
      r.kind === 'quote' || r.kind === 'price'
      || r.kind === 'policy' || r.kind === 'plan-pricing'
      || r.kind === 'listing' || r.kind === 'booking-request'
      || r.kind === 'attribute'
    ))
    .map((r) => ({
      subrequestId: r.subrequestId, intent: r.intent, reason: r.reason,
    }));
  return { results, basket, ledger: ledger.claims, declineEvents };
}

function executeSubrequest(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  caps: ExecutorCapabilities,
  ledger: Ledger,
): SubResult {
  // Invariant: a non-answer result leaves no claims in the ledger,
  // even when an earlier plan/line validated before a later one
  // conflicted — the ledger is the verifier's only ground truth.
  const mark = ledger.mark();
  const result = executeSubrequestInner(sub, byId, now, caps, ledger);
  if (result.kind !== 'quote' && result.kind !== 'price'
    && result.kind !== 'policy' && result.kind !== 'plan-pricing'
    && result.kind !== 'listing'
    && result.kind !== 'booking-request'
    && result.kind !== 'attribute') {
    ledger.rollback(mark);
  }
  return result;
}

function executeSubrequestInner(
  sub: PlanSubrequest,
  byId: Map<string, TypedRecord>,
  now: string,
  caps: ExecutorCapabilities,
  ledger: Ledger,
): SubResult {
  if (sub.intent === 'out-of-scope') {
    return nonAnswer(sub, 'decline-out-of-scope', 'out-of-scope');
  }
  // Negated facet (gate D, 2027-01-02): the visitor said they do
  // NOT want this item ("vest nahi chahiye", "don't want the
  // vest"). Quoting its price/link/card is the critical failure;
  // the honest segment acknowledges the exclusion and quotes
  // nothing. Policy keeps its own negated semantics ("no
  // shipping?" still answers from the policy record).
  if (sub.negated && sub.intent !== 'policy') {
    return nonAnswer(sub, 'clarify-ambiguous', 'negated-ask');
  }
  if (sub.intent === 'sizing') {
    // No sizing record kind exists yet; an allowed sizing ask
    // with nothing listed is honest not-listed, and a
    // capability-blocked one is flagged upstream — neither is
    // a generic handoff.
    return nonAnswer(sub, 'not-listed', 'sizing-not-listed');
  }
  if (!SLICE_INTENTS.has(sub.intent)) {
    // Booking/hours/sizing/... execute in later slices; until then
    // a typed handoff, never a canned decline or dropped facet.
    return nonAnswer(sub, 'handoff-team', 'unsupported-intent-phase2');
  }
  if (sub.quantity !== null && sub.quantity !== undefined
    && (!Number.isInteger(sub.quantity)
      || sub.quantity < 1 || sub.quantity > MAX_QUANTITY)) {
    return nonAnswer(sub, 'clarify-ambiguous', 'quantity-invalid');
  }

  switch (sub.intent) {
    case 'price':
    case 'quantity-total': {
      if (caps.productQuote === false) {
        return nonAnswer(sub, 'capability-decline', 'capability-product-quote');
      }
      if (sub.intent === 'quantity-total'
        && (sub.quantity === null || sub.quantity === undefined)) {
        return nonAnswer(sub, 'clarify-ambiguous', 'quantity-not-stated');
      }
      return commerceResult(sub, byId, now, ledger);
    }
    case 'policy': {
      if (caps.policy === false) {
        return nonAnswer(sub, 'capability-decline', 'capability-policy');
      }
      return policyResult(sub, byId, now, ledger);
    }
    case 'plan-pricing': {
      if (caps.planPricing === false) {
        return nonAnswer(sub, 'capability-decline', 'capability-plan-pricing');
      }
      return planPricingResult(sub, byId, now, ledger);
    }
    case 'general-info':
    case 'features':
    case 'how-it-works':
    case 'compare':
    case 'availability':
      return listingResult(sub, byId, now, ledger);
    case 'booking':
      return bookingResult(sub, byId, now, ledger);
    case 'attribute':
      return attributeResult(sub, byId, now, ledger);
    default:
      return nonAnswer(sub, 'handoff-team', 'unsupported-intent-phase2');
  }
}

function basketAggregate(
  plan: TypedPlan,
  results: SubResult[],
  ledger: Ledger,
): BasketResult | null {
  const lineIds = (plan.subrequests ?? [])
    .filter((s) => (s.intent === 'price' || s.intent === 'quantity-total')
      && !s.negated)
    .map((s) => s.id);
  if (lineIds.length < 2) return null;
  const bySubrequest = new Map(results.map((r) => [r.subrequestId, r]));
  const quoted: QuoteResult[] = [];
  const unpriced: string[] = [];
  for (const id of lineIds) {
    const result = bySubrequest.get(id);
    if (result && result.kind === 'quote') quoted.push(result);
    else unpriced.push(id);
  }
  if (unpriced.length) {
    return {
      kind: 'basket-partial',
      quotedLineSubrequestIds: quoted.map((q) => q.subrequestId),
      unpricedLineSubrequestIds: unpriced,
      reason: 'unpriced-lines', includesShipping: false, claimIds: [],
    };
  }
  const currencies = new Set(quoted.map((q) => q.currency));
  if (currencies.size > 1) {
    return {
      kind: 'basket-partial',
      quotedLineSubrequestIds: quoted.map((q) => q.subrequestId),
      unpricedLineSubrequestIds: [],
      reason: 'mixed-currencies', includesShipping: false, claimIds: [],
    };
  }
  const currency = quoted[0].currency;
  const totalCents = quoted.reduce((sum, q) => sum + q.totalCents, 0);
  const claimId = ledger.add({
    subrequestId: quoted[0].subrequestId,
    subrequestIds: quoted.map((q) => q.subrequestId),
    recordId: null, field: 'basketTotal',
    value: totalCents, priceCents: totalCents, currency,
    operands: quoted.flatMap((q) => q.parts.map((p) => ({
      optionId: p.optionId, count: p.count,
      priceCentsEach: p.priceCentsEach, currency: q.currency,
    }))),
  });
  return {
    kind: 'basket-total',
    lineSubrequestIds: quoted.map((q) => q.subrequestId),
    currency, totalCents, includesShipping: false, claimIds: [claimId],
  };
}
