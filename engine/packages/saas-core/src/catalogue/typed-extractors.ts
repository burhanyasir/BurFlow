// Typed-record scan-time extractors — Phase 1 slice B (2027-01-01).
//
// Spec: goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §2.4-2.8, §5 Phase 1.
// Plan / Policy / BookingOption records are extracted ONCE at scan
// time from the labelled-record grammar the pipeline already emits
// (structured-data.ts JSON-LD/Shopify text, kb-data-integrity
// `Sale policy:` records, scanner page text) — chat time never
// re-parses prose for a price, date or policy slot (§2.1).
//
// This module is pure (no I/O, no chat-path wiring): extraction,
// fragment-title merge/drop with counted reasons (§2.7),
// description-only prices routed to a low-confidence owner-review
// queue (§2.1/§2.8), and conflict marking for duplicate ladders /
// disagreeing policy slots. Storage and owner surfaces are slice A;
// the executor/renderer are Phase 2-3. Nothing here changes any
// live answer.
//
// Grammar accepted (closed, labelled first):
//   Plan: Starter
//   Monthly price: USD 29            (or Price: $29/month)
//   Annual price: USD 290/year (billed annually)
//   Features: AI agent; Visitor tracking   (or "- feature" lines)
//   Trial: 14 days                   (only when listed)
//   Seats included: 5 / Per seat: yes
//   Policy: Shipping  + statement lines / Conditions: ...
//   Shipping policy: Free shipping Australia-wide.
//   Sale policy: Summer Sale is on.  + Sale starts/ends/timezone/
//                                    auto-extends structured lines
//   Business: X / Phone: / Email: / Opening hours: Mon-Fri 9-5
//   Feature: Visitor signals  + statement lines (qualifiers kept)
//   Booking: Book a demo  (or Booking option: Appointment)
//   Fields: name, contact, date, time / Qualification: ... /
//   Fee: USD 20 / Min lead hours: 24 / Capacity per slot: 2
// Scanner page text additionally: structured pricing lines
// ("Starter plan: USD 29/month"), booking CTA lines ("Book a
// demo", "Reserve a table"), and policy prose sentences (slots at
// prose confidence, §2.8). A price that exists only inside a
// Description: line is never a quotable option: it lands in the
// owner-review queue at confidence 0.4 (§2.1 defect class, live
// example 6e274d4f).

import { createHash } from 'crypto';
import {
  catalogueProductId,
  decimalToCents,
  resolvePriceCurrency,
  ISO_4217_CODES,
} from './catalogue';
import {
  SOURCE_SHAPE_CONFIDENCE,
  type BookingField,
  type BookingKind,
  type BookingOptionRecord,
  type FeatureRecord,
  type PlanOption,
  type PlanRecord,
  type PolicyRecord,
  type PolicyTopic,
  type RecordKind,
  type SourceKind,
  type TypedRecordBase,
} from './typed-records';
import {
  normalizeProductKey,
  parseSaleRecords,
  type SaleRecord,
} from '../services/kb-data-integrity';

// ─── Envelope + record kinds (§2.1, §2.4-2.6) ────────────────────
// Canonical types + confidence rules live in typed-records.ts
// (slice A); this module re-exports them so extractor callers have
// one import surface and the two slices can never drift apart
// (integration jan1: duplicated definitions removed, values were
// identical). ExtractedRecord is the three kinds this module mints.

export type {
  BookingField, BookingKind, BookingOptionRecord, FeatureRecord,
  PlanOption,
  PlanRecord, PolicyRecord, PolicyTopic, RecordKind, RecordStatus,
  SourceKind, TypedRecordBase,
} from './typed-records';
export {
  QUOTE_CONFIDENCE_FLOOR, effectiveConfidence, canGroundClaim,
} from './typed-records';

export type ExtractedRecord =
  PlanRecord | PolicyRecord | BookingOptionRecord | FeatureRecord;

/** §2.8 table, derived from the canonical SOURCE_SHAPE_CONFIDENCE
 *  so there is exactly one set of numbers. `structuredLine` is the
 *  one extension: a non-policy structured line (pricing line,
 *  booking CTA) takes the structured-policy value 0.85 — below a
 *  labelled record. */
export const CONFIDENCE = {
  ownerEntry: SOURCE_SHAPE_CONFIDENCE['owner-entry'],
  feedOrJsonLd: SOURCE_SHAPE_CONFIDENCE['feed-or-jsonld-offer'],
  labelledExplicitCurrency: SOURCE_SHAPE_CONFIDENCE['labelled-record'],
  labelledCurrencyHint:
    SOURCE_SHAPE_CONFIDENCE['labelled-record-tenant-currency'],
  policyStructuredLine: SOURCE_SHAPE_CONFIDENCE['policy-structured-line'],
  structuredLine: SOURCE_SHAPE_CONFIDENCE['policy-structured-line'],
  policyProse: SOURCE_SHAPE_CONFIDENCE['policy-prose'],
  descriptionOnlyPrice: SOURCE_SHAPE_CONFIDENCE['description-only-price'],
} as const;

// ─── Result shapes ───────────────────────────────────────────────

export interface OwnerReviewItem {
  reason: 'description-only-price' | 'annual-monthly-equivalent'
    | 'plan-price-no-period' | 'unresolved-currency';
  kind: RecordKind;
  title: string;
  /** Parsed amount when one was readable; never quotable as-is. */
  priceCents: number | null;
  currency: string | null;
  confidence: number;
  sourceUrl: string | null;
  /** The source sentence/line the owner is being asked to confirm. */
  evidence: string;
}

export interface ExtractedConflict {
  kind: RecordKind;
  identityId: string;
  title: string;
  /** period (plan) or slot name (policy/booking). */
  slot: string;
  /** Disagreeing values, as strings for a uniform owner list. */
  values: string[];
  recordIds: string[];
}

export interface ExtractTypedResult {
  plans: PlanRecord[];
  policies: PolicyRecord[];
  bookingOptions: BookingOptionRecord[];
  features: FeatureRecord[];
  ownerReviewQueue: OwnerReviewItem[];
  conflicts: ExtractedConflict[];
  fragments: {
    merged: number;
    dropped: number;
    /** reason -> count, e.g. 'fragment-heading-only'. */
    byReason: Record<string, number>;
  };
  skipped: { count: number; byReason: Record<string, number> };
}

export interface ExtractTypedOptions {
  tenantId: string;
  currencyHint?: string;
  sourceUrl?: string;
  sourceKind?: SourceKind;
  observedAt?: string;
  /** Reference instant for yearless sale dates (tests pin this). */
  referenceDate?: Date;
}

// ─── Helpers ─────────────────────────────────────────────────────

function hash32(parts: Array<string | number | null>): string {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

function sourceHashOf(text: string): string {
  return createHash('sha256').update(text.trim()).digest('hex');
}

const MONEY_TOKEN = String.raw`A\$|US\$|NZ\$|CA\$|HK\$|S\$|€|£|₹|¥|\$|[A-Za-z]{3}`;
const MONEY_RE = new RegExp(
  String.raw`(?:(${MONEY_TOKEN})\s*)?(\d[\d.,]*)(?:\s+([A-Za-z]{3})(?![A-Za-z]))?`, 'i');

interface MoneyHit {
  cents: number;
  currency: string;
  /** True when the text itself denominates (not the tenant hint). */
  explicit: boolean;
  raw: string;
}

/** Parse one money amount with catalogue currency discipline:
 *  bare '$'/bare number resolve via hint only; a non-ISO claimed
 *  currency ("was 84.95") resolves to nothing, never the hint. */
function parseMoney(
  text: string,
  currencyHint: string | undefined,
  opts: { bareInteger?: boolean } = {},
): MoneyHit | null {
  // Scan every candidate: in prose a 3-letter word before a number
  // ("The 2-pack is AUD 49.90") must not claim the amount, and a
  // bare integer is money only in a labelled price line.
  const re = new RegExp(MONEY_RE.source, 'gi');
  for (const m of text.matchAll(re)) {
    const currency = resolvePriceCurrency(m[1], m[3], currencyHint);
    const cents = decimalToCents(m[2].replace(/[.,]+$/, ''));
    if (!currency || cents === null) continue;
    const explicit = Boolean(
      (m[1] && m[1] !== '$') || (m[3] && ISO_4217_CODES.has(m[3].toUpperCase())));
    const denominated = explicit || m[1] === '$' || /[.\,]\d{2}[.,]?$/.test(m[2])
      || opts.bareInteger;
    if (!denominated) continue;
    return { cents, currency, explicit, raw: m[0].trim() };
  }
  return null;
}

function labelledConfidence(
  sourceKind: SourceKind,
  explicitCurrency: boolean,
): number {
  if (sourceKind === 'owner-entry') return CONFIDENCE.ownerEntry;
  if (sourceKind === 'shopify-feed' || sourceKind === 'json-ld') {
    return CONFIDENCE.feedOrJsonLd;
  }
  return explicitCurrency
    ? CONFIDENCE.labelledExplicitCurrency
    : CONFIDENCE.labelledCurrencyHint;
}

function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Plan/service identity: same keying family as productId (§2.7). */
export function extractedIdentityId(title: string): string {
  return catalogueProductId(title) || normalizeProductKey(title);
}

// ─── Fragment titles (§2.7) ──────────────────────────────────────
//
// Shapes catalogued in advanced-sales.ts / tenant-grounding.ts:
// dash-first ("— Wet, …"), heading-only ("Our Services"),
// truncated label ("…", unclosed bracket), FAQ/tool-page fragment
// ("What details should I include?", "Lead Leak Calculator | …").
// A fragment is never a standalone record: merged into the record
// it fragments (same sourceUrl, strict title subset, no price of
// its own) or dropped with a counted reason.

export type FragmentReason = 'fragment-dash-first' | 'fragment-heading-only'
  | 'fragment-truncated' | 'fragment-faq-tool';

const HEADING_ONLY_RE = /^(our\s+)?(services?|treatments?|dishes|menu|courses?|items?|offerings?|what we offer|pricing|plans?|policies|faq|contact( us)?|about( us)?|home|welcome)$/i;

export function fragmentReason(title: string): FragmentReason | null {
  const t = title.trim();
  if (!t) return 'fragment-truncated';
  if (/^[—–\-•·,;:)\]]/.test(t)) return 'fragment-dash-first';
  if (HEADING_ONLY_RE.test(t.replace(/[.:]+$/, ''))) return 'fragment-heading-only';
  if (/(…|\.\.\.)\s*$/.test(t) || /^\[/.test(t) && !/\]/.test(t)) {
    return 'fragment-truncated';
  }
  if (/\?/.test(t) || /\|/.test(t)
    || /^(q:|question:|how do i|how does|what details)\b/i.test(t)
    || /\b(calculator|faq generator|free tool)\b/i.test(t)) {
    return 'fragment-faq-tool';
  }
  return null;
}

function titleTokens(title: string): Set<string> {
  return new Set(normalizeProductKey(title).split(' ').filter(Boolean));
}

/** Fragment title is a strict token subset of the target title. */
function isStrictTitleSubset(fragment: string, target: string): boolean {
  const f = titleTokens(fragment.replace(/^[—–\-•·\s]+/, ''));
  const t = titleTokens(target);
  if (!f.size || f.size >= t.size) return false;
  return [...f].every((tok) => t.has(tok));
}

// ─── Block splitting over the labelled grammar ───────────────────

const HEAD_RE = /^(Plan|Policy|Feature|Booking option|Booking|Product|Service|Dish|Course|Treatment|Item|Business|Offer):\s*(.+)$/i;
const SALE_HEAD_RE = /^Sale policy:\s*(.+)$/i;
const TOPIC_POLICY_RE = /^(Shipping|Returns?|Exchange|Refund|Warranty|Payment|Privacy|Delivery|Dispatch) policy:\s*(.+)$/i;

interface Block {
  head: string;          // lowercased head label, or 'text'
  title: string;
  lines: string[];
  raw: string;
}

function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  const push = () => { if (current) blocks.push(current); };
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    const head = line.match(HEAD_RE);
    const sale = line.match(SALE_HEAD_RE);
    const topic = line.match(TOPIC_POLICY_RE);
    if (head || sale || topic) {
      push();
      if (head) {
        current = { head: head[1].toLowerCase(), title: cleanTitle(head[2]), lines: [], raw: line };
      } else if (sale) {
        current = { head: 'sale-policy', title: 'Sale', lines: [sale[1].trim()], raw: line };
      } else if (topic) {
        current = {
          head: 'topic-policy', title: cleanTitle(topic[1]),
          lines: [topic[2].trim()], raw: line,
        };
      }
      continue;
    }
    if (!current) {
      current = { head: 'text', title: '', lines: [], raw: '' };
    }
    current.lines.push(rawLine);
    current.raw += (current.raw ? '\n' : '') + rawLine;
  }
  push();
  return blocks;
}

function lineValue(lines: string[], label: string): string | null {
  const re = new RegExp(`^(?:${label}):\\s*(.+)$`, 'i');
  for (const line of lines) {
    const m = line.trim().match(re);
    if (m) return m[1].trim();
  }
  return null;
}

function blockUrl(block: Block, fallback: string | null): string | null {
  return lineValue(block.lines, 'URL')?.split(/\s/)[0] || fallback;
}

// ─── Plan extraction (§2.4) ──────────────────────────────────────

type PlanPeriod = PlanOption['period'];

const PERIOD_LABELS: Array<{ re: RegExp; period: PlanPeriod }> = [
  { re: /^(monthly|per month|month) price:\s*(.+)$/i, period: 'monthly' },
  { re: /^(annual|yearly|per year|year) price:\s*(.+)$/i, period: 'annual' },
  { re: /^(one[- ]time|once|setup) price:\s*(.+)$/i, period: 'one-time' },
];

function periodOfSuffix(text: string): PlanPeriod | null {
  if (/(\/\s*(month|mo)\b|per month|monthly)/i.test(text)) return 'monthly';
  if (/(\/\s*(year|yr)\b|per year|annually|yearly)/i.test(text)) return 'annual';
  if (/\b(one[- ]time|once only|single payment)\b/i.test(text)) return 'one-time';
  return null;
}

function caveatOf(text: string): string | null {
  const paren = text.match(/\(([^)]{3,80})\)/);
  if (paren) return paren[1].trim();
  const billed = text.match(/\b(billed (?:annually|monthly|yearly))\b/i);
  return billed ? billed[1].toLowerCase() : null;
}

interface Ctx {
  tenantId: string;
  currencyHint: string | undefined;
  sourceUrl: string | null;
  sourceKind: SourceKind;
  observedAt: string;
  referenceDate: Date;
  queue: OwnerReviewItem[];
  skipped: Record<string, number>;
}

function skip(ctx: Ctx, reason: string): void {
  ctx.skipped[reason] = (ctx.skipped[reason] || 0) + 1;
}

function baseOf(
  ctx: Ctx,
  kind: RecordKind,
  title: string,
  identityId: string,
  slot: string,
  label: string | null,
  currency: string | null,
  priceCents: number | null,
  sourceUrl: string | null,
  raw: string,
  confidence: number,
): TypedRecordBase {
  return {
    // §2.7 dedupe key: tenant|kind|identity|formOrPeriodOrTopic|
    // variantOrLabel|currency|priceCents|sourceUrl, 32 hex.
    id: hash32([ctx.tenantId, kind, identityId, slot, label, currency, priceCents, sourceUrl]),
    tenantId: ctx.tenantId,
    kind,
    title,
    sourceUrl,
    sourceHash: sourceHashOf(raw),
    sourceKind: ctx.sourceKind,
    observedAt: ctx.observedAt,
    validUntil: null,
    confidence,
    ownerApproved: ctx.sourceKind === 'owner-entry',
    status: 'active',
  };
}

function planOption(
  planId: string,
  period: PlanPeriod,
  money: MoneyHit,
  caveat: string | null,
): PlanOption {
  return {
    optionId: hash32([planId, period, money.currency]),
    period,
    priceCents: money.cents,
    currency: money.currency,
    caveat,
  };
}

/** One price line -> option, or a counted skip / owner-queue item.
 *  Ranges, was-prices and monthly-equivalent annual prices never
 *  mint a quotable option. */
function planPriceLine(
  ctx: Ctx,
  title: string,
  planId: string,
  value: string,
  labelledPeriod: PlanPeriod | null,
  sourceUrl: string | null,
): { option: PlanOption; explicit: boolean } | null {
  if (/\d\s*[-–]\s*(?:[A-Za-z]{0,3}\$?\s*)?\d/.test(value)
    && !/billed/i.test(value)) {
    skip(ctx, 'plan-price-range');
    return null;
  }
  const money = parseMoney(value, ctx.currencyHint, { bareInteger: true });
  if (!money) {
    skip(ctx, 'plan-price-unresolved-currency');
    ctx.queue.push({
      reason: 'unresolved-currency', kind: 'plan', title,
      priceCents: null, currency: null,
      confidence: CONFIDENCE.descriptionOnlyPrice,
      sourceUrl, evidence: value.slice(0, 300),
    });
    return null;
  }
  const suffixPeriod = periodOfSuffix(value);
  const period = labelledPeriod || suffixPeriod;
  if (!period) {
    skip(ctx, 'plan-price-no-period');
    ctx.queue.push({
      reason: 'plan-price-no-period', kind: 'plan', title,
      priceCents: money.cents, currency: money.currency,
      confidence: CONFIDENCE.descriptionOnlyPrice,
      sourceUrl, evidence: value.slice(0, 300),
    });
    return null;
  }
  // "$24/month billed annually" is a monthly equivalent, not the
  // annual total AnnualPlanRow renders — minting 2400 as the
  // annual price would be a wrong total. Owner confirms instead.
  if (period === 'annual' && suffixPeriod === 'monthly') {
    skip(ctx, 'plan-annual-monthly-equivalent');
    ctx.queue.push({
      reason: 'annual-monthly-equivalent', kind: 'plan', title,
      priceCents: money.cents, currency: money.currency,
      confidence: CONFIDENCE.descriptionOnlyPrice,
      sourceUrl, evidence: value.slice(0, 300),
    });
    return null;
  }
  return { option: planOption(planId, period, money, caveatOf(value)), explicit: money.explicit };
}

function extractPlanBlock(ctx: Ctx, block: Block): PlanRecord | null {
  const title = block.title.replace(/\s+plan$/i, '').trim() || block.title;
  const planId = extractedIdentityId(title);
  const sourceUrl = blockUrl(block, ctx.sourceUrl);
  const options: PlanOption[] = [];
  let anyExplicit = false;
  let descriptionPrice: MoneyHit | null = null;
  let descriptionEvidence = '';

  for (const rawLine of block.lines) {
    const line = rawLine.trim();
    const labelled = PERIOD_LABELS
      .map(({ re, period }) => ({ m: line.match(re), period }))
      .find((x) => x.m);
    const generic = line.match(/^Price:\s*(.+)$/i);
    if (labelled?.m || generic) {
      const hit = planPriceLine(
        ctx, title, planId,
        (labelled?.m?.[2] || generic?.[1] || '').trim(),
        labelled?.period ?? null, sourceUrl);
      if (hit) {
        options.push(hit.option);
        anyExplicit = anyExplicit || hit.explicit;
      }
      continue;
    }
    const desc = line.match(/^Description:\s*(.+)$/i);
    if (desc) {
      const money = parseMoney(desc[1], ctx.currencyHint);
      // A compare-at/was figure inside prose is not the price.
      if (money && !/\b(was|compare|rrp|instead of)\b[^.]{0,20}$/i
        .test(desc[1].slice(0, desc[1].indexOf(money.raw)))) {
        descriptionPrice = money;
        descriptionEvidence = desc[1].slice(0, 300);
      }
    }
  }

  const features: string[] = [];
  const featureLine = lineValue(block.lines, 'Features?');
  if (featureLine) {
    features.push(...featureLine.split(/[;•]/).map((f) => f.trim()).filter(Boolean));
  }
  for (const rawLine of block.lines) {
    const bullet = rawLine.trim().match(/^[-*•]\s+(.{2,120})$/);
    if (bullet && !/price|per month|\/month/i.test(bullet[1])) {
      features.push(bullet[1].trim());
    }
  }

  const trialText = lineValue(block.lines, '(?:Free )?trial')
    || block.lines.join(' ').match(/\b(\d+)[- ]day free trial\b/i)?.[0]
    || null;
  const trialDays = trialText
    ? Number(trialText.match(/(\d+)\s*(?:-?\s*day|days)/i)?.[1] || NaN)
    : NaN;
  const seatsText = lineValue(block.lines, 'Seats?(?: included)?')
    || block.lines.join(' ').match(/\bup to (\d+) seats?\b/i)?.[0]
    || null;
  const seatsIncluded = seatsText
    ? Number(seatsText.match(/(\d+)/)?.[1] || NaN) : NaN;
  const perSeat = /\bper (seat|user)\b/i.test(block.lines.join(' '))
    || /^yes$/i.test(lineValue(block.lines, 'Per seat') || '');

  if (!options.length) {
    if (descriptionPrice) {
      // §2.1: description-only price = low-confidence record +
      // owner queue, never a chat-time parse. Period must be
      // stated in the same sentence or the option is not minted.
      const period = periodOfSuffix(descriptionEvidence);
      ctx.queue.push({
        reason: 'description-only-price', kind: 'plan', title,
        priceCents: descriptionPrice.cents,
        currency: descriptionPrice.currency,
        confidence: CONFIDENCE.descriptionOnlyPrice,
        sourceUrl, evidence: descriptionEvidence,
      });
      if (!period) { skip(ctx, 'plan-description-price-no-period'); return null; }
      options.push(planOption(planId, period, descriptionPrice, caveatOf(descriptionEvidence)));
      const base = baseOf(ctx, 'plan', title, planId, period,
        options.map((o) => `${o.period}:${o.currency}:${o.priceCents}`).join(','),
        descriptionPrice.currency, descriptionPrice.cents, sourceUrl,
        block.raw, CONFIDENCE.descriptionOnlyPrice);
      return {
        ...base, kind: 'plan', planId, options,
        features: [...new Set(features)].slice(0, 40),
        trialDays: Number.isFinite(trialDays) ? trialDays : null,
        seatsIncluded: Number.isFinite(seatsIncluded) ? seatsIncluded : null,
        perSeat,
      };
    }
    skip(ctx, 'plan-no-priced-option');
    return null;
  }

  const first = options[0];
  const base = baseOf(ctx, 'plan', title, planId, first.period,
    options.map((o) => `${o.period}:${o.currency}:${o.priceCents}`).join(','),
    first.currency, first.priceCents, sourceUrl, block.raw,
    labelledConfidence(ctx.sourceKind, anyExplicit));
  return {
    ...base, kind: 'plan', planId, options,
    features: [...new Set(features)].slice(0, 40),
    trialDays: Number.isFinite(trialDays) ? trialDays : null,
    seatsIncluded: Number.isFinite(seatsIncluded) ? seatsIncluded : null,
    perSeat,
  };
}

const PRICING_LINE_RE = /^([A-Z][A-Za-z0-9 &]{0,40}?)(?: plan)?\s*[:—–-]\s*(.+)$/;
const PRICING_LINE_STOP = /^(shipping|delivery|returns?|exchange|refund|total|subtotal|price|sale|discount|tax)$/i;

/** Structured scanner pricing line: "Starter plan: USD 29/month". */
function extractPricingLine(ctx: Ctx, line: string): PlanRecord | null {
  const m = line.trim().match(PRICING_LINE_RE);
  if (!m || PRICING_LINE_STOP.test(m[1].trim())) return null;
  if (!periodOfSuffix(m[2])) return null;
  const title = cleanTitle(m[1]);
  if (fragmentReason(title)) return null;
  const planId = extractedIdentityId(title);
  const hit = planPriceLine(ctx, title, planId, m[2].trim(), null, ctx.sourceUrl);
  if (!hit) return null;
  const base = baseOf(ctx, 'plan', title, planId, hit.option.period, null,
    hit.option.currency, hit.option.priceCents, ctx.sourceUrl, line,
    ctx.sourceKind === 'owner-entry'
      ? CONFIDENCE.ownerEntry : CONFIDENCE.structuredLine);
  return {
    ...base, kind: 'plan', planId, options: [hit.option], features: [],
    trialDays: null, seatsIncluded: null,
    perSeat: /\bper (seat|user)\b/i.test(line),
  };
}

// ─── Policy extraction (§2.5) ────────────────────────────────────
//
// Slots are filled only from what the source states; a null slot
// is "not stated", never filled from another policy or model
// knowledge. Conditional free shipping ("free over A$100") is NOT
// freeShipping:true — that exact overclaim was a live defect —
// it lands in conditions with the statement intact.

const TOPIC_KEYWORDS: Array<{ topic: PolicyTopic; re: RegExp }> = [
  { topic: 'shipping', re: /\b(shipping|delivery|dispatch|postage|freight)\b/i },
  { topic: 'returns', re: /\breturns?\b/i },
  { topic: 'exchange', re: /\bexchange\b/i },
  { topic: 'refund', re: /\brefunds?\b/i },
  { topic: 'warranty', re: /\bwarranty\b/i },
  { topic: 'sale', re: /\bsale\b/i },
  { topic: 'hours', re: /\b(opening hours|hours|open)\b/i },
  { topic: 'contact', re: /\b(contact|email|phone|call us)\b/i },
  { topic: 'payment', re: /\b(payment|pay by|checkout|instalments?)\b/i },
  { topic: 'privacy', re: /\bprivacy\b/i },
];

export function policyTopicOf(text: string): PolicyTopic {
  return TOPIC_KEYWORDS.find(({ re }) => re.test(text))?.topic ?? 'other';
}

type PolicySlots = Pick<PolicyRecord,
  'freeShipping' | 'shippingCents' | 'currency' | 'shippingScope'
  | 'dispatchDays' | 'deliveryDays' | 'returnWindowDays'
  | 'exchangeWindowDays' | 'conditions'>;

function emptySlots(): PolicySlots {
  return {
    freeShipping: null, shippingCents: null, currency: null,
    shippingScope: null, dispatchDays: null, deliveryDays: null,
    returnWindowDays: null, exchangeWindowDays: null, conditions: [],
  };
}

function dayRange(text: string, verb: RegExp): [number, number] | null {
  const range = text.match(new RegExp(
    `${verb.source}[^.]{0,40}?(\\d+)\\s*(?:-|–|to)\\s*(\\d+)\\s*(?:business\\s*)?days`, 'i'));
  if (range) return [Number(range[1]), Number(range[2])];
  const within = text.match(new RegExp(
    `${verb.source}[^.]{0,40}?within\\s*(\\d+)\\s*(?:business\\s*)?days`, 'i'));
  // "within 3 days" states an upper bound only: [0, 3], never [3, 3].
  if (within) return [0, Number(within[1])];
  const plain = text.match(new RegExp(
    `${verb.source}[^.]{0,40}?(\\d+)\\s*(?:business\\s*)?days`, 'i'));
  if (plain) return [Number(plain[1]), Number(plain[1])];
  return null;
}

/** Fill typed slots from one statement. Returns slots touched. */
function fillPolicySlots(
  ctx: Ctx,
  slots: PolicySlots,
  statement: string,
): void {
  const s = statement;
  const free = s.match(/\bfree (?:shipping|delivery|postage)\b([^.!?]*)/i);
  if (free) {
    const tail = free[1] || '';
    if (/\b(over|above|orders? of|minimum|when you spend|on orders)\b/i.test(tail)) {
      slots.conditions.push(s.trim());
    } else {
      slots.freeShipping = true;
      const scope = tail.match(/\b(Australia-wide|nationwide|worldwide|internationally|in [A-Z][A-Za-z ]{2,30}|across [A-Z][A-Za-z ]{2,30})\b/);
      if (scope) slots.shippingScope = scope[1].trim();
    }
  }
  const conditionalFree = slots.conditions.length > 0 && free !== null;
  if (slots.freeShipping === null && !conditionalFree) {
    const fee = s.match(/\b(?:shipping|delivery|postage)(?: fee| charge| cost)?\s*(?:is|:|of)?\s*((?:A\$|US\$|NZ\$|CA\$|HK\$|S\$|\$|€|£|[A-Z]{3})\s*\d[\d.,]*|\d[\d.,]*\s*[A-Z]{3})/i);
    if (fee) {
      const money = parseMoney(fee[1], ctx.currencyHint);
      if (money) {
        slots.shippingCents = money.cents;
        slots.currency = money.currency;
        slots.freeShipping = false;
      }
    }
  }
  slots.dispatchDays = slots.dispatchDays
    ?? dayRange(s, /\b(?:dispatch(?:ed)?|ships?|shipped|sent out)\b/);
  slots.deliveryDays = slots.deliveryDays
    ?? dayRange(s, /\b(?:deliver(?:y|ed)?|arrives?|transit)\b/);
  const ret = s.match(/\breturn(?:s|ed)?\b[^.!?]{0,40}?within\s*(\d+)\s*days/i)
    || s.match(/\b(\d+)[- ]day returns?\b/i);
  if (ret && slots.returnWindowDays === null) {
    slots.returnWindowDays = Number(ret[1]);
  }
  const exc = s.match(/\bexchange[sd]?\b[^.!?]{0,40}?within\s*(\d+)\s*days/i)
    || s.match(/\b(\d+)[- ]day exchanges?\b/i);
  if (exc && slots.exchangeWindowDays === null) {
    slots.exchangeWindowDays = Number(exc[1]);
  }
}

function policyRecord(
  ctx: Ctx,
  topic: PolicyTopic,
  title: string,
  statement: string,
  slots: PolicySlots,
  sourceUrl: string | null,
  raw: string,
  confidence: number,
  extra: Partial<Pick<PolicyRecord, 'sale' | 'hours' | 'contact' | 'validUntil'>> = {},
): PolicyRecord {
  const identity = `${topic}:${extractedIdentityId(title) || topic}`;
  const slotSignature = [
    slots.freeShipping, slots.shippingCents, slots.returnWindowDays,
    slots.exchangeWindowDays, extra.sale?.endsAt ?? null,
  ].join('/');
  const base = baseOf(ctx, 'policy', title, identity, topic, slotSignature,
    slots.currency, slots.shippingCents, sourceUrl, raw, confidence);
  return {
    ...base, kind: 'policy', topic, ...slots,
    sale: extra.sale ?? null,
    hours: extra.hours ?? null,
    contact: extra.contact ?? null,
    validUntil: extra.validUntil ?? base.validUntil,
    statement: statement.replace(/\s+/g, ' ').trim().slice(0, 1000),
  };
}

/** SaleRecord (kb-data-integrity) -> policy.sale (§2.5). A sale
 *  named with no published end keeps endsAt null: no deadline is
 *  ever rendered from it. autoExtend is true only when the
 *  rolling extension is published (SaleRecord.autoExtend). */
export function policyFromSaleRecord(
  ctx: ExtractTypedOptions & { sourceUrl?: string },
  record: SaleRecord,
  statement: string,
): PolicyRecord {
  const inner: Ctx = {
    tenantId: ctx.tenantId,
    currencyHint: ctx.currencyHint?.toUpperCase(),
    sourceUrl: ctx.sourceUrl ?? null,
    sourceKind: ctx.sourceKind ?? 'page-text',
    observedAt: ctx.observedAt ?? new Date().toISOString(),
    referenceDate: ctx.referenceDate ?? new Date(),
    queue: [], skipped: {},
  };
  const slots = emptySlots();
  fillPolicySlots(inner, slots, statement);
  return policyRecord(
    inner, 'sale', record.name || 'Sale', statement, slots,
    inner.sourceUrl, record.raw,
    record.structured
      ? CONFIDENCE.policyStructuredLine : CONFIDENCE.policyProse,
    {
      sale: {
        name: record.name ?? null,
        startsAt: record.startsAt ?? null,
        endsAt: record.endsAt ?? null,
        timezone: record.timezone ?? null,
        autoExtend: Boolean(record.autoExtend),
      },
      validUntil: record.autoExtend ? null : record.endsAt ?? null,
    });
}

function extractSaleBlock(ctx: Ctx, block: Block): PolicyRecord[] {
  const statement = block.lines
    .filter((l) => !/^Sale (starts at|ends at|timezone|auto-extends)/i.test(l.trim()))
    .join(' ').trim();
  const records = parseSaleRecords(block.raw, { referenceDate: ctx.referenceDate });
  const sourceUrl = blockUrl(block, ctx.sourceUrl);
  if (records.length) {
    return records.map((r) => {
      const slots = emptySlots();
      fillPolicySlots(ctx, slots, statement);
      return policyRecord(ctx, 'sale', r.name || 'Sale', statement, slots,
        sourceUrl, block.raw,
        r.structured ? CONFIDENCE.policyStructuredLine : CONFIDENCE.policyProse,
        {
          sale: {
            name: r.name ?? null,
            startsAt: r.startsAt ?? null,
            endsAt: r.endsAt ?? null,
            timezone: r.timezone ?? null,
            autoExtend: Boolean(r.autoExtend),
          },
          validUntil: r.autoExtend ? null : r.endsAt ?? null,
        });
    });
  }
  // Named sale, no published end date ("Summer Sale is on — free
  // shipping Australia-wide"): sale slot with endsAt null.
  const name = statement.match(/\b([A-Z][A-Za-z' ]{0,30}Sale)\b/)?.[1]?.trim() || 'Sale';
  const slots = emptySlots();
  fillPolicySlots(ctx, slots, statement);
  return [policyRecord(ctx, 'sale', name, statement, slots, sourceUrl,
    block.raw, CONFIDENCE.policyStructuredLine,
    {
      sale: {
        name, startsAt: null, endsAt: null, timezone: null, autoExtend: false,
      },
    })];
}

function parseHours(text: string): PolicyRecord['hours'] {
  const out: Array<{ days: string; open: string; close: string }> = [];
  const re = /\b(Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)(?:day)?\s*(?:-|–|to)\s*(Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)(?:day)?\s*:?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/gi;
  for (const m of text.matchAll(re)) {
    out.push({ days: `${m[1]}-${m[2]}`, open: m[3].trim(), close: m[4].trim() });
  }
  const single = /\b(Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)(?:day)?\s*:?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/gi;
  for (const m of text.matchAll(single)) {
    if (!out.some((h) => h.days.includes(m[1]))) {
      out.push({ days: m[1], open: m[2].trim(), close: m[3].trim() });
    }
  }
  return out.length ? out : null;
}

function extractPolicyBlock(ctx: Ctx, block: Block): PolicyRecord {
  const topic = policyTopicOf(block.title);
  const statementLines = block.lines
    .map((l) => l.trim())
    .filter((l) => l && !/^(URL|Conditions?|Statement):/i.test(l));
  const statement = lineValue(block.lines, 'Statement')
    || statementLines.join(' ')
    || block.title;
  const slots = emptySlots();
  fillPolicySlots(ctx, slots, statement);
  const conditions = lineValue(block.lines, 'Conditions?');
  if (conditions) {
    slots.conditions.push(
      ...conditions.split(/[;•]/).map((c) => c.trim()).filter(Boolean));
  }
  return policyRecord(ctx, topic, block.title, statement, slots,
    blockUrl(block, ctx.sourceUrl), block.raw,
    ctx.sourceKind === 'owner-entry'
      ? CONFIDENCE.ownerEntry : CONFIDENCE.policyStructuredLine);
}


/**
 * Feature block (Phase 4 listing/feature slice): a labelled
 * capability statement. Statement lines join verbatim — qualifiers
 * (aggregate only, consent) are part of the fact and are never
 * stripped. No prose mining: an unlabelled feature sentence in
 * page text does not mint a feature record.
 */
function extractFeatureBlock(ctx: Ctx, block: Block): FeatureRecord | null {
  const statementLines = block.lines
    .map((l) => l.trim())
    .filter((l) => l && !/^(URL|Statement):/i.test(l));
  const statement = (lineValue(block.lines, 'Statement')
    || statementLines.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!statement) {
    ctx.skipped['feature-no-statement'] =
      (ctx.skipped['feature-no-statement'] ?? 0) + 1;
    return null;
  }
  const featureId = extractedIdentityId(block.title);
  const base = baseOf(ctx, 'feature', block.title, featureId, 'feature',
    null, null, null, blockUrl(block, ctx.sourceUrl), block.raw,
    ctx.sourceKind === 'owner-entry'
      ? CONFIDENCE.ownerEntry : CONFIDENCE.policyStructuredLine);
  return { ...base, kind: 'feature', featureId, statement };
}

function extractBusinessBlock(ctx: Ctx, block: Block): PolicyRecord[] {
  const out: PolicyRecord[] = [];
  const sourceUrl = blockUrl(block, ctx.sourceUrl);
  const email = lineValue(block.lines, 'Email');
  const phone = lineValue(block.lines, 'Phone');
  const handle = lineValue(block.lines, 'Handle|Instagram');
  const contactPageUrl = lineValue(block.lines, 'Contact page');
  const hoursText = lineValue(block.lines, 'Opening hours');
  const confidence = ctx.sourceKind === 'json-ld' || ctx.sourceKind === 'shopify-feed'
    ? CONFIDENCE.feedOrJsonLd : CONFIDENCE.policyStructuredLine;
  if (email || phone || handle || contactPageUrl) {
    out.push(policyRecord(ctx, 'contact', block.title,
      [email && `Email: ${email}`, phone && `Phone: ${phone}`]
        .filter(Boolean).join('. '),
      emptySlots(), sourceUrl, block.raw, confidence,
      {
        contact: {
          email: email || null, phone: phone || null,
          handle: handle || null, contactPageUrl: contactPageUrl || null,
        },
      }));
  }
  if (hoursText) {
    out.push(policyRecord(ctx, 'hours', block.title,
      `Opening hours: ${hoursText}`, emptySlots(), sourceUrl,
      block.raw, confidence, { hours: parseHours(hoursText) }));
  }
  return out;
}

const POLICY_SENTENCE_RE = /\b(free (?:shipping|delivery)|shipping (?:is|fee|cost)|dispatch|deliver(?:y|ed) (?:in|within)|returns? within|exchange[sd]? within|\d+[- ]day (?:returns?|exchanges?)|sale ends?)\b/i;

/** Scanner prose: one policy record per policy-bearing sentence,
 *  slots at prose confidence 0.6 (below the quote floor). Sale
 *  sentences go through parseSaleRecords so dates keep their
 *  timezone discipline; a prose sale date cannot ground a claim
 *  until structured/owner-confirmed (§2.8). */
function extractPolicyProse(ctx: Ctx, text: string): PolicyRecord[] {
  const out: PolicyRecord[] = [];
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.length <= 400);
  for (const sentence of sentences) {
    if (!POLICY_SENTENCE_RE.test(sentence)) continue;
    const namedSale = sentence.match(/\b([A-Z][A-Za-z' ]{0,30}Sale) is on\b/);
    if (namedSale && !/\bsale ends?\b/i.test(sentence)) {
      // Named sale, no published end: endsAt null, no deadline.
      const slots = emptySlots();
      fillPolicySlots(ctx, slots, sentence);
      out.push(policyRecord(ctx, 'sale', namedSale[1].trim(), sentence,
        slots, ctx.sourceUrl, sentence, CONFIDENCE.policyProse, {
          sale: {
            name: namedSale[1].trim(), startsAt: null, endsAt: null,
            timezone: null, autoExtend: false,
          },
        }));
      continue;
    }
    if (/\bsale ends?\b/i.test(sentence)) {
      const records = parseSaleRecords(sentence, { referenceDate: ctx.referenceDate });
      for (const r of records) {
        const slots = emptySlots();
        fillPolicySlots(ctx, slots, sentence);
        out.push(policyRecord(ctx, 'sale', r.name || 'Sale', sentence,
          slots, ctx.sourceUrl, sentence, CONFIDENCE.policyProse, {
            sale: {
              name: r.name ?? null, startsAt: r.startsAt ?? null,
              endsAt: r.endsAt ?? null, timezone: r.timezone ?? null,
              autoExtend: Boolean(r.autoExtend),
            },
            validUntil: r.autoExtend ? null : r.endsAt ?? null,
          }));
      }
      continue;
    }
    const slots = emptySlots();
    fillPolicySlots(ctx, slots, sentence);
    const topic = policyTopicOf(sentence);
    out.push(policyRecord(ctx, topic, `${topic[0].toUpperCase()}${topic.slice(1)} policy`,
      sentence, slots, ctx.sourceUrl, sentence, CONFIDENCE.policyProse));
  }
  return out;
}

// ─── BookingOption extraction (§2.6) ─────────────────────────────
//
// An option exists only when the source offers the booking: a
// labelled Booking block or a booking CTA line. "Book now" with
// no kind noun is skipped+counted — the kind is never invented.
// confirmation is always 'request-only' (booking.ts honesty rule:
// a request is never a confirmed booking). slotPolicy slots come
// only from labelled lines; null means the engine default policy
// (booking-slots.ts) applies later, not a tenant-stated fact.

const BOOKING_KIND_RE: Array<{ kind: BookingKind; re: RegExp }> = [
  { kind: 'demo', re: /\bdemo\b/i },
  { kind: 'table', re: /\b(table|reservation)\b/i },
  { kind: 'viewing', re: /\bviewing\b/i },
  { kind: 'counselling', re: /\bcounsell?ing\b/i },
  { kind: 'appointment', re: /\b(appointment|consultation|visit)\b/i },
];

export function bookingKindOf(text: string): BookingKind | null {
  return BOOKING_KIND_RE.find(({ re }) => re.test(text))?.kind ?? null;
}

function defaultFields(kind: BookingKind, hasQualification: boolean): BookingField[] {
  // booking.ts field order: name→contact→date→time→service→
  // qualification; party-size replaces service for tables.
  const fields: BookingField[] = kind === 'table'
    ? ['name', 'contact', 'date', 'time', 'party-size']
    : ['name', 'contact', 'date', 'time', 'service'];
  if (hasQualification) fields.push('qualification');
  return fields;
}

const FIELD_ALIASES: Record<string, BookingField> = {
  name: 'name', contact: 'contact', email: 'contact', phone: 'contact',
  date: 'date', time: 'time', service: 'service',
  'party size': 'party-size', 'party-size': 'party-size',
  guests: 'party-size', qualification: 'qualification',
};

function bookingRecord(
  ctx: Ctx,
  kind: BookingKind,
  title: string,
  serviceId: string | null,
  fields: BookingField[],
  qualification: string | null,
  slotPolicy: BookingOptionRecord['slotPolicy'],
  fee: MoneyHit | null,
  sourceUrl: string | null,
  raw: string,
  confidence: number,
): BookingOptionRecord {
  const identity = `${kind}:${serviceId || 'general'}`;
  const base = baseOf(ctx, 'booking-option', title, identity, kind,
    serviceId, fee?.currency ?? null, fee?.cents ?? null,
    sourceUrl, raw, confidence);
  return {
    ...base, kind: 'booking-option', bookingKind: kind, serviceId,
    fields, qualification, slotPolicy,
    feeCents: fee?.cents ?? null, currency: fee?.currency ?? null,
    confirmation: 'request-only',
  };
}

function extractBookingBlock(ctx: Ctx, block: Block): BookingOptionRecord | null {
  const kindText = lineValue(block.lines, 'Kind') || block.title;
  const kind = bookingKindOf(kindText);
  if (!kind) { skip(ctx, 'booking-kind-unknown'); return null; }
  const service = lineValue(block.lines, 'Service booked|For service');
  const qualification = lineValue(block.lines, 'Qualification');
  const fieldsText = lineValue(block.lines, 'Fields?');
  const fields = fieldsText
    ? [...new Set(fieldsText.split(/[,;]/)
        .map((f) => FIELD_ALIASES[f.trim().toLowerCase()])
        .filter((f): f is BookingField => Boolean(f)))]
    : defaultFields(kind, Boolean(qualification));
  const feeText = lineValue(block.lines, '(?:Booking )?[Ff]ee');
  const fee = feeText ? parseMoney(feeText, ctx.currencyHint, { bareInteger: true }) : null;
  if (feeText && !fee) skip(ctx, 'booking-fee-unresolved-currency');
  const num = (label: string): number | null => {
    const v = lineValue(block.lines, label);
    const n = v ? Number(v.match(/(\d+)/)?.[1] || NaN) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const minLeadHours = num('Min(?:imum)? lead hours');
  const maxAdvanceDays = num('Max(?:imum)? advance days');
  const capacityPerSlot = num('Capacity per slot');
  const slotPolicy = (minLeadHours !== null || maxAdvanceDays !== null
    || capacityPerSlot !== null)
    ? { minLeadHours, maxAdvanceDays, capacityPerSlot } : null;
  return bookingRecord(ctx, kind, block.title,
    service ? extractedIdentityId(service) : null,
    fields.length ? fields : defaultFields(kind, Boolean(qualification)),
    qualification, slotPolicy, fee, blockUrl(block, ctx.sourceUrl),
    block.raw,
    ctx.sourceKind === 'owner-entry'
      ? CONFIDENCE.ownerEntry
      : labelledConfidence(ctx.sourceKind, fee ? fee.explicit : true));
}

const CTA_RE = /^(book|reserve|schedule)\s+(a|an|your)?\s*(demo|appointment|table|viewing|counsell?ing|consultation)\b/i;

/** Scanner CTA line: "Book a demo", "Reserve a table". */
function extractBookingCta(ctx: Ctx, line: string): BookingOptionRecord | null {
  const trimmed = line.trim().replace(/[.!]+$/, '');
  if (/^book now$/i.test(trimmed)) {
    skip(ctx, 'booking-kind-unknown');
    return null;
  }
  const m = trimmed.match(CTA_RE);
  if (!m || trimmed.length > 60) return null;
  const kind = bookingKindOf(m[3]);
  if (!kind) return null;
  return bookingRecord(ctx, kind, cleanTitle(trimmed), null,
    defaultFields(kind, false), null, null, null, ctx.sourceUrl, line,
    ctx.sourceKind === 'owner-entry'
      ? CONFIDENCE.ownerEntry : CONFIDENCE.structuredLine);
}

// ─── Description-only prices on product/service anchors ──────────
//
// Slice A owns Product/Service records; this slice still owns the
// §2.1 defect routing for them: a labelled record whose only
// price lives in Description: (no Price:/Variant: line) goes to
// the owner-review queue at 0.4 instead of being silently dropped
// or chat-parsed later (6e274d4f bandana 2-pack shape).

function scanDescriptionOnlyPrice(ctx: Ctx, block: Block): void {
  const hasPriceLine = block.lines.some(
    (l) => /^\s*(Variant:.*\|)?\s*Price:/i.test(l) || /\|\s*Price:/i.test(l));
  if (hasPriceLine) return;
  for (const rawLine of block.lines) {
    const desc = rawLine.trim().match(/^Description:\s*(.+)$/i);
    if (!desc) continue;
    const money = parseMoney(desc[1], ctx.currencyHint);
    if (!money) continue;
    const before = desc[1].slice(0, desc[1].indexOf(money.raw));
    if (/\b(was|compare|rrp|instead of|save)\b[^.]{0,20}$/i.test(before)) continue;
    ctx.queue.push({
      reason: 'description-only-price',
      kind: block.head === 'dish' || block.head === 'service'
        || block.head === 'course' || block.head === 'treatment'
        ? 'service' : 'product',
      title: block.title,
      priceCents: money.cents,
      currency: money.currency,
      confidence: CONFIDENCE.descriptionOnlyPrice,
      sourceUrl: blockUrl(block, ctx.sourceUrl),
      evidence: desc[1].slice(0, 300),
    });
    return;
  }
}

// ─── Conflict marking (§2.7, generalised) ────────────────────────
//
// Same identity + slot, different value => conflict, never a
// silent winner. Owner-approved side stays active; two approved
// disagreeing sides both stay active and are reported (owner
// data error), mirroring markCatalogueConflicts.

function markConflicts(
  plans: PlanRecord[],
  policies: PolicyRecord[],
  bookings: BookingOptionRecord[],
  features: FeatureRecord[] = [],
): ExtractedConflict[] {
  const conflicts: ExtractedConflict[] = [];
  const conflictIds = new Set<string>();

  const adjudicate = (
    kind: RecordKind,
    identityId: string,
    title: string,
    slot: string,
    entries: Array<{ record: TypedRecordBase; value: string }>,
  ): void => {
    const values = [...new Set(entries.map((e) => e.value))];
    if (values.length < 2) return;
    const approvedValues = new Set(
      entries.filter((e) => e.record.ownerApproved).map((e) => e.value));
    for (const e of entries) {
      if (approvedValues.size === 1 && !approvedValues.has(e.value)) {
        conflictIds.add(e.record.id);
      } else if (approvedValues.size === 0) {
        conflictIds.add(e.record.id);
      }
    }
    conflicts.push({
      kind, identityId, title, slot,
      values: values.sort(),
      recordIds: entries.map((e) => e.record.id),
    });
  };

  const planGroups = new Map<string, Array<{ record: PlanRecord; value: string }>>();
  for (const plan of plans) {
    for (const opt of plan.options) {
      const key = `${plan.tenantId}|${plan.planId}|${opt.period}|${opt.currency}`;
      planGroups.set(key, [...(planGroups.get(key) || []),
        { record: plan, value: String(opt.priceCents) }]);
    }
  }
  for (const [key, entries] of planGroups) {
    const [, planId, period] = key.split('|');
    adjudicate('plan', planId, entries[0].record.title, period, entries);
  }

  const policySlot = (p: PolicyRecord): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    if (p.topic === 'sale' && p.sale?.endsAt) out.push(['sale.endsAt', p.sale.endsAt]);
    if (p.freeShipping !== null) out.push(['freeShipping', String(p.freeShipping)]);
    if (p.shippingCents !== null) out.push(['shippingCents', `${p.currency}:${p.shippingCents}`]);
    if (p.returnWindowDays !== null) out.push(['returnWindowDays', String(p.returnWindowDays)]);
    if (p.exchangeWindowDays !== null) out.push(['exchangeWindowDays', String(p.exchangeWindowDays)]);
    return out;
  };
  const policyGroups = new Map<string, Array<{ record: PolicyRecord; value: string }>>();
  for (const policy of policies) {
    for (const [slot, value] of policySlot(policy)) {
      const key = `${policy.tenantId}|${policy.topic}|${slot}`;
      policyGroups.set(key, [...(policyGroups.get(key) || []),
        { record: policy, value }]);
    }
  }
  for (const [key, entries] of policyGroups) {
    const [, topic, slot] = key.split('|');
    adjudicate('policy', topic, entries[0].record.title, slot, entries);
  }

  const bookingGroups = new Map<string, Array<{ record: BookingOptionRecord; value: string }>>();
  for (const booking of bookings) {
    if (booking.feeCents === null) continue;
    const key = `${booking.tenantId}|${booking.bookingKind}|${booking.serviceId || ''}`;
    bookingGroups.set(key, [...(bookingGroups.get(key) || []),
      { record: booking, value: `${booking.currency}:${booking.feeCents}` }]);
  }
  for (const [key, entries] of bookingGroups) {
    const [, kind] = key.split('|');
    adjudicate('booking-option', kind, entries[0].record.title, 'fee', entries);
  }

  const featureGroups = new Map<string,
    Array<{ record: FeatureRecord; value: string }>>();
  for (const feature of features) {
    const key = `${feature.tenantId}|${feature.featureId}`;
    featureGroups.set(key, [...(featureGroups.get(key) || []),
      { record: feature, value: feature.statement }]);
  }
  for (const [key, entries] of featureGroups) {
    const [, featureId] = key.split('|');
    adjudicate('feature', featureId, entries[0].record.title,
      'statement', entries);
  }

  for (const record of [...plans, ...policies, ...bookings, ...features]) {
    if (conflictIds.has(record.id) && record.status !== 'stale') {
      record.status = 'conflict';
    }
  }
  return conflicts;
}

/** Same fact re-observed => same id => one record (§2.7 upsert
 *  semantics at extraction: keep the highest-confidence copy). */
function dedupeById<T extends TypedRecordBase>(records: T[]): T[] {
  const byId = new Map<string, T>();
  for (const record of records) {
    const cur = byId.get(record.id);
    if (!cur || record.confidence > cur.confidence) byId.set(record.id, record);
  }
  return [...byId.values()];
}

// ─── Merging complementary duplicates ────────────────────────────
//
// The same plan stated monthly on one page and annual on another
// is ONE plan record (§2.4); the same plan at two monthly prices
// is a §2.7 conflict. Merge only when nothing disagrees.

function mergePlans(plans: PlanRecord[]): PlanRecord[] {
  const out: PlanRecord[] = [];
  for (const plan of plans) {
    const target = out.find((p) => p.planId === plan.planId
      && plan.options.every((o) => {
        const existing = p.options.find(
          (x) => x.period === o.period && x.currency === o.currency);
        return !existing || existing.priceCents === o.priceCents;
      }));
    if (!target) { out.push(plan); continue; }
    for (const option of plan.options) {
      if (!target.options.some((x) => x.period === option.period
        && x.currency === option.currency)) target.options.push(option);
    }
    target.features = [...new Set([...target.features, ...plan.features])].slice(0, 40);
    target.trialDays = target.trialDays ?? plan.trialDays;
    target.seatsIncluded = target.seatsIncluded ?? plan.seatsIncluded;
    target.perSeat = target.perSeat || plan.perSeat;
    target.confidence = Math.min(target.confidence, plan.confidence);
    target.ownerApproved = target.ownerApproved || plan.ownerApproved;
  }
  return out;
}

function mergePolicies(policies: PolicyRecord[]): PolicyRecord[] {
  const out: PolicyRecord[] = [];
  const disagrees = (a: PolicyRecord, b: PolicyRecord): boolean => {
    const slot = <T,>(x: T | null, y: T | null) => x !== null && y !== null && x !== y;
    return slot(a.freeShipping, b.freeShipping)
      || slot(a.shippingCents, b.shippingCents)
      || slot(a.returnWindowDays, b.returnWindowDays)
      || slot(a.exchangeWindowDays, b.exchangeWindowDays)
      || slot(a.sale?.endsAt ?? null, b.sale?.endsAt ?? null);
  };
  for (const policy of policies) {
    const target = out.find((p) => p.topic === policy.topic
      && extractedIdentityId(p.title) === extractedIdentityId(policy.title)
      && !disagrees(p, policy));
    if (!target) { out.push(policy); continue; }
    target.freeShipping = target.freeShipping ?? policy.freeShipping;
    target.shippingCents = target.shippingCents ?? policy.shippingCents;
    target.currency = target.currency ?? policy.currency;
    target.shippingScope = target.shippingScope ?? policy.shippingScope;
    target.dispatchDays = target.dispatchDays ?? policy.dispatchDays;
    target.deliveryDays = target.deliveryDays ?? policy.deliveryDays;
    target.returnWindowDays = target.returnWindowDays ?? policy.returnWindowDays;
    target.exchangeWindowDays = target.exchangeWindowDays ?? policy.exchangeWindowDays;
    target.conditions = [...new Set([...target.conditions, ...policy.conditions])];
    target.sale = target.sale ?? policy.sale;
    target.hours = target.hours ?? policy.hours;
    target.contact = target.contact ?? policy.contact;
    if (!target.statement.includes(policy.statement)) {
      target.statement = `${target.statement} ${policy.statement}`.slice(0, 1000);
    }
    target.confidence = Math.min(target.confidence, policy.confidence);
    target.ownerApproved = target.ownerApproved || policy.ownerApproved;
  }
  return out;
}

function mergeBookings(bookings: BookingOptionRecord[]): BookingOptionRecord[] {
  const out: BookingOptionRecord[] = [];
  for (const booking of bookings) {
    const target = out.find((b) => b.bookingKind === booking.bookingKind
      && b.serviceId === booking.serviceId
      && (b.feeCents === null || booking.feeCents === null
        || (b.feeCents === booking.feeCents && b.currency === booking.currency)));
    if (!target) { out.push(booking); continue; }
    target.feeCents = target.feeCents ?? booking.feeCents;
    target.currency = target.currency ?? booking.currency;
    target.qualification = target.qualification ?? booking.qualification;
    target.slotPolicy = target.slotPolicy ?? booking.slotPolicy;
    if (booking.fields.length > target.fields.length) target.fields = booking.fields;
    target.confidence = Math.max(target.confidence, booking.confidence);
    target.ownerApproved = target.ownerApproved || booking.ownerApproved;
  }
  return out;
}

function mergeFeatures(features: FeatureRecord[]): FeatureRecord[] {
  const out: FeatureRecord[] = [];
  for (const feature of features) {
    const target = out.find((f) => f.featureId === feature.featureId
      && f.statement === feature.statement);
    if (!target) { out.push(feature); continue; }
    target.confidence = Math.min(target.confidence, feature.confidence);
    target.ownerApproved = target.ownerApproved || feature.ownerApproved;
  }
  return out;
}

// ─── Main entry ──────────────────────────────────────────────────

const ANCHOR_HEADS = new Set(
  ['product', 'service', 'dish', 'course', 'treatment', 'item', 'offer']);
const SLOT_LINE_RE = /^(Shipping|Returns?|Exchange|Refund|Warranty|Delivery|Dispatch|Opening hours|Contact):\s*(.+)$/i;

export function extractTypedRecords(
  text: string,
  opts: ExtractTypedOptions,
): ExtractTypedResult {
  const hint = opts.currencyHint?.trim().toUpperCase();
  const ctx: Ctx = {
    tenantId: opts.tenantId,
    currencyHint: hint && ISO_4217_CODES.has(hint) ? hint : undefined,
    sourceUrl: opts.sourceUrl ?? null,
    sourceKind: opts.sourceKind ?? 'page-text',
    observedAt: opts.observedAt ?? new Date().toISOString(),
    referenceDate: opts.referenceDate ?? new Date(),
    queue: [],
    skipped: {},
  };
  const blocks = splitBlocks(text);
  let plans: PlanRecord[] = [];
  let policies: PolicyRecord[] = [];
  let bookings: BookingOptionRecord[] = [];
  let features: FeatureRecord[] = [];
  const anchors: Array<{ title: string; sourceUrl: string | null }> = [];
  const fragmentBlocks: Array<{ block: Block; reason: FragmentReason }> = [];

  for (const block of blocks) {
    if (block.head !== 'text' && fragmentReason(block.title)) {
      fragmentBlocks.push({ block, reason: fragmentReason(block.title)! });
      continue;
    }
    switch (block.head) {
      case 'plan': {
        const plan = extractPlanBlock(ctx, block);
        if (plan) plans.push(plan);
        break;
      }
      case 'policy':
        policies.push(extractPolicyBlock(ctx, block));
        break;
      case 'feature': {
        const feature = extractFeatureBlock(ctx, block);
        if (feature) features.push(feature);
        break;
      }
      case 'topic-policy': {
        const statement = block.lines.join(' ').trim();
        const slots = emptySlots();
        fillPolicySlots(ctx, slots, statement);
        policies.push(policyRecord(ctx, policyTopicOf(block.title),
          `${block.title} policy`, statement, slots,
          blockUrl(block, ctx.sourceUrl), block.raw,
          CONFIDENCE.policyStructuredLine));
        break;
      }
      case 'sale-policy':
        policies.push(...extractSaleBlock(ctx, block));
        break;
      case 'business':
        policies.push(...extractBusinessBlock(ctx, block));
        anchors.push({ title: block.title, sourceUrl: blockUrl(block, ctx.sourceUrl) });
        break;
      case 'booking':
      case 'booking option': {
        const booking = extractBookingBlock(ctx, block);
        if (booking) bookings.push(booking);
        break;
      }
      case 'text': {
        for (const rawLine of block.lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const slotLine = line.match(SLOT_LINE_RE);
          if (slotLine) {
            const topic = policyTopicOf(slotLine[1]);
            const slots = emptySlots();
            fillPolicySlots(ctx, slots, slotLine[2]);
            policies.push(policyRecord(ctx, topic,
              `${slotLine[1]} policy`, slotLine[2].trim(), slots,
              ctx.sourceUrl, line, CONFIDENCE.policyStructuredLine,
              topic === 'hours' ? { hours: parseHours(slotLine[2]) } : {}));
            continue;
          }
          const plan = extractPricingLine(ctx, line);
          if (plan) { plans.push(plan); continue; }
          const booking = extractBookingCta(ctx, line);
          if (booking) bookings.push(booking);
        }
        policies.push(...extractPolicyProse(ctx, block.lines.join('\n')));
        break;
      }
      default:
        if (ANCHOR_HEADS.has(block.head)) {
          anchors.push({ title: block.title, sourceUrl: blockUrl(block, ctx.sourceUrl) });
          scanDescriptionOnlyPrice(ctx, block);
        }
    }
  }

  plans = mergePlans(dedupeById(plans));
  policies = mergePolicies(dedupeById(policies));
  bookings = mergeBookings(dedupeById(bookings));
  features = mergeFeatures(dedupeById(features));

  // Fragment merge/drop (§2.7): merge only into a same-source
  // record whose title strictly contains the fragment and only
  // when the fragment carries no price of its own.
  const fragments = { merged: 0, dropped: 0, byReason: {} as Record<string, number> };
  const targets: Array<{ title: string; sourceUrl: string | null; record?: ExtractedRecord }> = [
    ...plans.map((record) => ({ title: record.title, sourceUrl: record.sourceUrl, record })),
    ...policies.map((record) => ({ title: record.title, sourceUrl: record.sourceUrl, record })),
    ...bookings.map((record) => ({ title: record.title, sourceUrl: record.sourceUrl, record })),
    ...features.map((record) => ({ title: record.title, sourceUrl: record.sourceUrl, record })),
    ...anchors.map((a) => ({ title: a.title, sourceUrl: a.sourceUrl })),
  ];
  for (const { block, reason } of fragmentBlocks) {
    const hasOwnPrice = block.lines.some((l) => /Price:\s*\S*\d/i.test(l));
    const url = blockUrl(block, ctx.sourceUrl);
    const target = !hasOwnPrice && targets.find((t) =>
      t.sourceUrl === url && isStrictTitleSubset(block.title, t.title));
    if (target) {
      fragments.merged++;
      const note = block.lines.map((l) => l.trim()).filter(Boolean).join(' ');
      if (note && target.record?.kind === 'policy') {
        target.record.conditions = [...new Set([...target.record.conditions, note])];
      } else if (note && target.record?.kind === 'feature') {
        if (!target.record.statement.includes(note)) {
          target.record.statement =
            `${target.record.statement} ${note}`.slice(0, 1000);
        }
      } else if (note && target.record?.kind === 'plan') {
        target.record.features = [...new Set([...target.record.features, note])].slice(0, 40);
      }
    } else {
      fragments.dropped++;
      fragments.byReason[reason] = (fragments.byReason[reason] || 0) + 1;
    }
  }

  const conflicts = markConflicts(plans, policies, bookings, features);
  const skippedCount = Object.values(ctx.skipped).reduce((a, b) => a + b, 0);
  return {
    plans, policies, bookingOptions: bookings, features,
    ownerReviewQueue: ctx.queue,
    conflicts,
    fragments,
    skipped: { count: skippedCount, byReason: ctx.skipped },
  };
}
