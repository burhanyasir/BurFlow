// Typed records — Phase 1 slice A (2027-01-01).
//
// Schema layer of the strangler migration (spec:
// goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §2). Every fact the
// agent may state lives in exactly one typed record: product /
// service / plan / policy / booking-option, with confidence,
// sourceKind and ownerApproved on the common envelope. This
// module is pure (no I/O): record types, confidence rules,
// identity/id keying, flatten (record -> storage option rows),
// regroup (storage rows -> record with options) and the
// generalised conflict marker. Storage lives in typed-store.ts
// on the existing tenant_catalogue table family — additive
// columns only, existing catalogue rows read unchanged.
//
// Freeze rules honoured here: no phrase patches, no chat-path
// behaviour change (nothing in the answer path reads these yet;
// BURFLOW_TYPED_PLAN_MODE defaults off — typed-plan-mode.ts).

import { createHash } from 'crypto';
import {
  CatalogueForm,
  CatalogueStatus,
  ISO_4217_CODES,
  catalogueProductId,
  formUnits,
} from './catalogue';
// RecordKind / BookingKind / RECORD_KINDS are canonical in
// core-types (slice C capability config, spec §4) — imported and
// re-exported here so slice A/B callers keep one import surface
// and the vocabularies cannot drift (integration jan1).
import {
  RECORD_KINDS,
  type BookingKind,
  type RecordKind,
} from '@conversation-engine/core-types';

export { RECORD_KINDS };
export type { BookingKind, RecordKind };

export type RecordStatus = CatalogueStatus; // 'active' | 'conflict' | 'stale'

export type SourceKind =
  | 'shopify-feed' | 'json-ld' | 'page-text' | 'whop-page'
  | 'owner-entry' | 'import';

export const SOURCE_KINDS: readonly SourceKind[] = [
  'shopify-feed', 'json-ld', 'page-text', 'whop-page',
  'owner-entry', 'import',
];

export function isRecordKind(value: unknown): value is RecordKind {
  return typeof value === 'string'
    && (RECORD_KINDS as readonly string[]).includes(value);
}

export function isSourceKind(value: unknown): value is SourceKind {
  return typeof value === 'string'
    && (SOURCE_KINDS as readonly string[]).includes(value);
}

// ─── Common envelope (spec §2.1) ─────────────────────────────────

export interface TypedRecordBase {
  /** Deterministic: hash(tenantId|kind|identityId), 32 hex. */
  id: string;
  tenantId: string;
  kind: RecordKind;
  /** Display title as listed (≤300 chars). */
  title: string;
  sourceUrl: string | null;
  /** sha256 of the source record text. */
  sourceHash: string;
  sourceKind: SourceKind;
  /** ISO instant of last observation. */
  observedAt: string;
  /** Sale/price validity end; null = open-ended. */
  validUntil: string | null;
  /** 0..1 extraction confidence (spec §2.8). */
  confidence: number;
  /** Logical name; storage alias of approved_by_owner (§2.9). */
  ownerApproved: boolean;
  status: RecordStatus;
}

// ─── Product (spec §2.2) ─────────────────────────────────────────

export type Availability = 'in-stock' | 'out-of-stock' | 'unknown';

export interface ProductOption {
  optionId: string;
  form: 'single' | `pack${number}`;
  units: number;
  variant: string | null;
  priceCents: number;
  currency: string;
  compareAtCents: number | null;
  availability: Availability;
}

export interface ProductRecord extends TypedRecordBase {
  kind: 'product';
  productId: string;
  options: ProductOption[];
  compareAtCents: number | null;
  availability: Availability;
  imageUrl: string | null;
  buyUrl: string | null;
  /** Display/grounding text; NEVER a price source. */
  description: string | null;
}

// ─── Service (spec §2.3) ─────────────────────────────────────────
// Menu items are services with priceBasis 'fixed' — no separate
// kind. A 'from' price never renders as a settled total;
// 'quote-only' renders no number.

export type PriceBasis =
  | 'fixed' | 'from' | 'per-hour' | 'per-session' | 'quote-only';

export interface ServiceOption {
  optionId: string;
  label: string;
  /** null = price not listed (never invented). */
  priceCents: number | null;
  /** Required iff priceCents != null. */
  currency: string | null;
  priceBasis: PriceBasis;
}

export interface ServiceRecord extends TypedRecordBase {
  kind: 'service';
  serviceId: string;
  options: ServiceOption[];
  durationMinutes: number | null;
  bookingOptionId: string | null;
  description: string | null;
}

// ─── Plan (spec §2.4) ────────────────────────────────────────────

export type PlanPeriod = 'monthly' | 'annual' | 'one-time';

export interface PlanOption {
  optionId: string;
  period: PlanPeriod;
  priceCents: number;
  currency: string;
  /** As listed, e.g. "billed annually". */
  caveat: string | null;
}

export interface PlanRecord extends TypedRecordBase {
  kind: 'plan';
  planId: string;
  options: PlanOption[];
  features: string[];
  /** Only if listed; null = not listed, never assumed. */
  trialDays: number | null;
  seatsIncluded: number | null;
  perSeat: boolean;
}

// ─── Policy (spec §2.5) ──────────────────────────────────────────
// Only the slots the source actually states are non-null. A null
// slot is NOT STATED — never filled from another tenant, another
// policy, or model knowledge.

export type PolicyTopic =
  | 'shipping' | 'returns' | 'exchange' | 'refund' | 'warranty'
  | 'sale' | 'hours' | 'contact' | 'payment' | 'privacy' | 'other';

export const POLICY_TOPICS: readonly PolicyTopic[] = [
  'shipping', 'returns', 'exchange', 'refund', 'warranty',
  'sale', 'hours', 'contact', 'payment', 'privacy', 'other',
];

export interface PolicySale {
  name: string | null;
  startsAt: string | null;
  /** null = no published end date — no deadline ever rendered. */
  endsAt: string | null;
  timezone: string | null;
  /** Published rolling extension only. */
  autoExtend: boolean;
}

export interface PolicyRecord extends TypedRecordBase {
  kind: 'policy';
  topic: PolicyTopic;
  freeShipping: boolean | null;
  shippingCents: number | null;
  currency: string | null;
  shippingScope: string | null;
  dispatchDays: [number, number] | null;
  deliveryDays: [number, number] | null;
  returnWindowDays: number | null;
  exchangeWindowDays: number | null;
  conditions: string[];
  sale: PolicySale | null;
  hours: Array<{ days: string; open: string; close: string }> | null;
  contact: {
    email: string | null;
    phone: string | null;
    handle: string | null;
    contactPageUrl: string | null;
  } | null;
  /** The listed sentence(s), for rendering. */
  statement: string;
}

// ─── BookingOption (spec §2.6) ───────────────────────────────────

export type BookingField =
  | 'name' | 'contact' | 'date' | 'time' | 'service'
  | 'party-size' | 'qualification';

export interface BookingOptionRecord extends TypedRecordBase {
  kind: 'booking-option';
  bookingKind: BookingKind;
  serviceId: string | null;
  fields: BookingField[];
  qualification: string | null;
  slotPolicy: {
    minLeadHours: number | null;
    maxAdvanceDays: number | null;
    capacityPerSlot: number | null;
  } | null;
  feeCents: number | null;
  currency: string | null;
  /** Honesty rule: a request is never a confirmed booking. */
  confirmation: 'request-only';
}

// ─── Feature (Phase 4 listing/feature slice, 2027-01-01) ────────
// A standalone capability statement the business lists about
// itself ("Visitor signals in the dashboard include …, in
// aggregate only."). Decided under Burhan's delegated-decisions
// order: product-level features do NOT ride PlanRecord.features
// (that would imply a plan tier includes them) and do NOT ride a
// policy statement (not a policy). The statement is rendered
// verbatim-or-templated from the ledger claim, qualifiers
// (aggregate-only, consent) carried inside the statement, never
// dropped. Numbers inside a statement still face the claim
// verifier like everything else — a statement carrying unledgered
// money/dates fails verification whole, never ships in part.

export interface FeatureRecord extends TypedRecordBase {
  kind: 'feature';
  featureId: string;
  /** The listed statement(s), for rendering. */
  statement: string;
}

export type TypedRecord =
  | ProductRecord | ServiceRecord | PlanRecord
  | PolicyRecord | BookingOptionRecord | FeatureRecord;

/** What extractors/owner-entry hand the writer (id/status derived). */
export type TypedRecordInput = {
  [K in TypedRecord as K['kind']]:
    Omit<K, 'id' | 'status'> & { status?: RecordStatus };
}[TypedRecord['kind']];

/** Identity of a record within its kind (productId/serviceId/…). */
export function recordIdentityId(record: TypedRecord | TypedRecordInput): string {
  switch (record.kind) {
    case 'product': return record.productId;
    case 'service': return record.serviceId;
    case 'plan': return record.planId;
    case 'policy': return `policy:${record.topic}`;
    case 'booking-option':
      return `booking:${record.bookingKind}:${record.serviceId ?? ''}`;
    case 'feature': return record.featureId;
  }
}

/**
 * Identity keying for extractors: same normalised key as product
 * identity (marketing/pack words removed, distinguishing terms
 * kept — spec §2.7). Policy/booking identity is structural.
 */
export function typedIdentityId(kind: RecordKind, title: string): string {
  if (kind === 'policy') return `policy:${title.trim().toLowerCase()}`;
  if (kind === 'booking-option') return `booking:${title.trim().toLowerCase()}:`;
  return catalogueProductId(title);
}

// ─── Confidence (spec §2.8) ──────────────────────────────────────

export const QUOTE_CONFIDENCE_FLOOR = 0.8;

export type SourceShape =
  | 'owner-entry'
  | 'feed-or-jsonld-offer'
  | 'labelled-record'
  | 'labelled-record-tenant-currency'
  | 'policy-structured-line'
  | 'policy-prose'
  | 'description-only-price';

export const SOURCE_SHAPE_CONFIDENCE: Record<SourceShape, number> = {
  'owner-entry': 1.0,
  'feed-or-jsonld-offer': 0.95,
  'labelled-record': 0.9,
  'labelled-record-tenant-currency': 0.8,
  'policy-structured-line': 0.85,
  'policy-prose': 0.6,
  'description-only-price': 0.4,
};

export function confidenceForSourceShape(shape: SourceShape): number {
  return SOURCE_SHAPE_CONFIDENCE[shape];
}

/**
 * Legacy catalogue rows predate the confidence column; they were
 * parsed from labelled records, so the reader assigns that
 * shape's confidence (conservative vs feed/JSON-LD 0.95) rather
 * than inventing per-row provenance.
 */
export const LEGACY_CATALOGUE_CONFIDENCE =
  SOURCE_SHAPE_CONFIDENCE['labelled-record'];

/** Owner approval grounds at 1.0; extracted value kept for audit. */
export function effectiveConfidence(
  record: Pick<TypedRecordBase, 'confidence' | 'ownerApproved'>,
): number {
  return record.ownerApproved ? 1.0 : record.confidence;
}

/**
 * A record grounds a price/date/policy claim only when active,
 * unexpired and at/above the confidence floor (spec §2.1).
 * Otherwise it may ground a clarify/handoff, never a claim.
 */
export function canGroundClaim(
  record: Pick<TypedRecordBase, 'status' | 'validUntil' | 'confidence' | 'ownerApproved'>,
  now: string = new Date().toISOString(),
): boolean {
  return record.status === 'active'
    && (!record.validUntil || record.validUntil >= now)
    && effectiveConfidence(record) >= QUOTE_CONFIDENCE_FLOOR;
}

// ─── Ids (spec §2.7) ─────────────────────────────────────────────

function hash32(parts: Array<string | number | null>): string {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

/** Logical record id: one per tenant+kind+identity. */
export function typedRecordId(
  tenantId: string, kind: RecordKind, identityId: string,
): string {
  return hash32([tenantId, kind, identityId]);
}

/**
 * Storage row (option) id — today's catalogue rowId pattern
 * extended with kind: same fact re-observed ⇒ same id ⇒ upsert,
 * owner approval preserved by the writer.
 */
export function typedRecordRowId(parts: {
  tenantId: string;
  kind: RecordKind;
  identityId: string;
  form: string;
  variant: string | null;
  currency: string | null;
  priceCents: number | null;
  sourceUrl: string | null;
}): string {
  return hash32([
    parts.tenantId, parts.kind, parts.identityId, parts.form,
    parts.variant, parts.currency, parts.priceCents, parts.sourceUrl,
  ]);
}

export function typedOptionId(
  identityId: string, form: string, variant: string | null,
): string {
  return hash32([identityId, form, variant?.toLowerCase() ?? null]);
}

// ─── Storage row shape ───────────────────────────────────────────
// One row per option in tenant_catalogue (spec §2.2: storage
// regrouping is an implementation choice; the logical schema
// above is the contract). `form` carries the option discriminator:
// product single|pack<N>, service service|menu, plan period,
// policy 'policy' (variant = topic), booking 'booking-option'
// (variant = bookingKind), feature 'feature' (unpriced, statement
// in payload). Kind-specific slots ride in `payload`
// JSON; money stays in price_cents/currency columns (integer
// cents + ISO 4217, null when no price is listed).

export interface TypedRecordRow {
  id: string;
  tenantId: string;
  kind: RecordKind;
  identityId: string;
  title: string;
  form: string;
  variant: string | null;
  priceCents: number | null;
  currency: string | null;
  compareAtCents: number | null;
  sourceUrl: string | null;
  sourceHash: string;
  sourceKind: SourceKind;
  observedAt: string;
  validUntil: string | null;
  confidence: number;
  ownerApproved: boolean;
  status: RecordStatus;
  payload: Record<string, unknown> | null;
}

// ─── Validation ──────────────────────────────────────────────────
// Writer-side gate: an invalid record rejects the whole batch
// (scan-time extractors count skips before calling; a half-
// written batch would stale-mark good rows). Money rules are
// spec §2.1: integer cents ≥ 0, ISO 4217 currency, bare '$'
// never mints a currency — unresolved currency is not written.

function moneyErrors(
  label: string, priceCents: number | null, currency: string | null,
  errors: string[],
): void {
  if (priceCents === null) {
    if (currency !== null) errors.push(`${label}: currency without price`);
    return;
  }
  if (!Number.isInteger(priceCents) || priceCents < 0) {
    errors.push(`${label}: priceCents must be integer >= 0`);
  }
  if (!currency || !ISO_4217_CODES.has(currency)) {
    errors.push(`${label}: currency must be ISO 4217`);
  }
}

export function validateTypedRecord(record: TypedRecordInput): string[] {
  const errors: string[] = [];
  if (!record.tenantId?.trim()) errors.push('tenantId required');
  if (!record.title?.trim()) errors.push('title required');
  if (record.title && record.title.length > 300) {
    errors.push('title exceeds 300 chars');
  }
  if (!isRecordKind(record.kind)) errors.push(`unknown kind ${record.kind}`);
  if (!isSourceKind(record.sourceKind)) {
    errors.push(`unknown sourceKind ${record.sourceKind}`);
  }
  if (!(record.confidence >= 0 && record.confidence <= 1)) {
    errors.push('confidence must be 0..1');
  }
  if (!recordIdentityId(record)?.trim()) errors.push('identity required');

  switch (record.kind) {
    case 'product': {
      if (!record.options.length) errors.push('product: options required');
      for (const o of record.options) {
        moneyErrors(`product option ${o.form}`, o.priceCents, o.currency, errors);
        if (o.form !== 'single' && !/^pack[2-9]\d*$/.test(o.form)) {
          errors.push(`product option: bad form ${o.form}`);
        }
        if (o.compareAtCents !== null && o.compareAtCents <= o.priceCents) {
          errors.push('product option: compareAt must exceed price');
        }
      }
      break;
    }
    case 'service': {
      if (!record.options.length) errors.push('service: options required');
      for (const o of record.options) {
        if (!o.label?.trim()) errors.push('service option: label required');
        moneyErrors(`service option ${o.label}`, o.priceCents, o.currency, errors);
        if (o.priceBasis === 'quote-only' && o.priceCents !== null) {
          errors.push('service option: quote-only must not carry a price');
        }
      }
      break;
    }
    case 'plan': {
      if (!record.options.length) errors.push('plan: options required');
      for (const o of record.options) {
        moneyErrors(`plan option ${o.period}`, o.priceCents, o.currency, errors);
      }
      if (record.trialDays !== null
        && (!Number.isInteger(record.trialDays) || record.trialDays < 0)) {
        errors.push('plan: trialDays must be integer >= 0 or null');
      }
      break;
    }
    case 'policy': {
      if (!POLICY_TOPICS.includes(record.topic)) {
        errors.push(`policy: unknown topic ${record.topic}`);
      }
      if (!record.statement?.trim()) errors.push('policy: statement required');
      moneyErrors('policy shipping', record.shippingCents, record.currency, errors);
      break;
    }
    case 'feature': {
      if (!record.statement?.trim()) errors.push('feature: statement required');
      break;
    }
    case 'booking-option': {
      if (record.confirmation !== 'request-only') {
        errors.push('booking-option: confirmation must be request-only');
      }
      if (!record.fields.length) errors.push('booking-option: fields required');
      moneyErrors('booking fee', record.feeCents, record.currency, errors);
      break;
    }
  }
  return errors;
}

// ─── Flatten: record -> storage option rows ──────────────────────

export function flattenTypedRecord(record: TypedRecordInput): TypedRecordRow[] {
  const identityId = recordIdentityId(record);
  const base = {
    tenantId: record.tenantId,
    kind: record.kind,
    identityId,
    title: record.title.slice(0, 300),
    sourceUrl: record.sourceUrl,
    sourceHash: record.sourceHash,
    sourceKind: record.sourceKind,
    observedAt: record.observedAt,
    validUntil: record.validUntil,
    confidence: record.confidence,
    ownerApproved: record.ownerApproved,
    status: 'active' as RecordStatus,
  };
  const row = (
    form: string,
    variant: string | null,
    priceCents: number | null,
    currency: string | null,
    compareAtCents: number | null,
    payload: Record<string, unknown> | null,
  ): TypedRecordRow => ({
    ...base,
    id: typedRecordRowId({
      tenantId: record.tenantId, kind: record.kind, identityId,
      form, variant, currency, priceCents, sourceUrl: record.sourceUrl,
    }),
    form, variant, priceCents, currency, compareAtCents, payload,
  });

  switch (record.kind) {
    case 'product':
      return record.options.map((o) => row(
        o.form, o.variant, o.priceCents, o.currency, o.compareAtCents,
        {
          availability: o.availability,
          imageUrl: record.imageUrl,
          buyUrl: record.buyUrl,
          description: record.description,
        },
      ));
    case 'service':
      return record.options.map((o) => row(
        'service', o.label, o.priceCents, o.currency, null,
        {
          label: o.label,
          priceBasis: o.priceBasis,
          durationMinutes: record.durationMinutes,
          bookingOptionId: record.bookingOptionId,
          description: record.description,
        },
      ));
    case 'plan':
      return record.options.map((o) => row(
        o.period, null, o.priceCents, o.currency, null,
        {
          caveat: o.caveat,
          features: record.features,
          trialDays: record.trialDays,
          seatsIncluded: record.seatsIncluded,
          perSeat: record.perSeat,
        },
      ));
    case 'policy':
      return [row(
        'policy', record.topic, record.shippingCents, record.currency, null,
        {
          topic: record.topic,
          freeShipping: record.freeShipping,
          shippingScope: record.shippingScope,
          dispatchDays: record.dispatchDays,
          deliveryDays: record.deliveryDays,
          returnWindowDays: record.returnWindowDays,
          exchangeWindowDays: record.exchangeWindowDays,
          conditions: record.conditions,
          sale: record.sale,
          hours: record.hours,
          contact: record.contact,
          statement: record.statement,
        },
      )];
    case 'feature':
      return [row(
        'feature', null, null, null, null,
        { statement: record.statement },
      )];
    case 'booking-option':
      return [row(
        'booking-option', record.bookingKind,
        record.feeCents, record.currency, null,
        {
          bookingKind: record.bookingKind,
          serviceId: record.serviceId,
          fields: record.fields,
          qualification: record.qualification,
          slotPolicy: record.slotPolicy,
        },
      )];
  }
}

// ─── Duplicate identity (commerce binding, 2027-01-02) ───────────
// The same product re-observed under a sale-garble or size-prefixed
// title lands on a different identityId ("Cooling Bandana 2-Pack"
// vs "… Christmas Sale ends AEDT", "XL Pet Cooling Mat" vs "Pet
// Cooling Mat"), so identity equality alone cannot group
// duplicates — planner tie-breaks then pick one arbitrarily and
// the stale price/link wins by record order. Core title tokens
// strip only closed non-identity vocabulary (sale/deadline/
// timezone garble, size words — size is a variant, pack form —
// form carries it, dates) so duplicate detection is structural,
// never a phrase patch and never price-based: two records are
// duplicates when their core tokens are equal, or one core is a
// subset of the other AND both point at the same product page.
// Distinct products sharing a head noun ("Cat Litter Mat" vs
// "Pet Cooling Mat") are NOT duplicates and stay ambiguous.

const GARBLE_TOKENS = new Set([
  'sale', 'shop', 'buy', 'new', 'best', 'seller', 'limited',
  'offer', 'offers', 'christmas', 'arrival', 'guaranteed', 'ends',
  'ending', 'hurry', 'today', 'only', 'now', 'aedt', 'aest',
  'acdt', 'acst', 'awst', 'utc', 'gmt', 'jan', 'feb', 'mar',
  'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov',
  'dec', 'january', 'february', 'march', 'april', 'june', 'july',
  'august', 'september', 'october', 'november', 'december',
  'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri',
  'sat', 'sun', 'monday', 'tuesday', 'wednesday', 'thursday',
  'friday', 'saturday', 'sunday',
]);
const SIZE_TOKENS = new Set([
  'xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', 'small', 'medium',
  'large',
]);
const CORE_STOP_TOKENS = new Set([
  'the', 'a', 'an', 'for', 'with', 'and', 'of', 'pack', 'single',
  'default', 'variant', 'size', 'twin', 'double',
]);

function coreStem(token: string): string {
  return token.length > 3 && token.endsWith('s')
    ? token.slice(0, -1) : token;
}

/** Title tokens that carry product identity (see header above). */
export function coreTitleTokens(title: string): string[] {
  const cleaned = title.toLowerCase()
    .replace(/\b\d+\s*[- ]?pack\b/g, ' ')
    .replace(/\bpack of \d+\b/g, ' ');
  return [...new Set(
    cleaned.replace(/[^a-z0-9\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter((t) => t.length >= 2
        && !/^\d+$/.test(t)
        && !GARBLE_TOKENS.has(t)
        && !SIZE_TOKENS.has(t)
        && !CORE_STOP_TOKENS.has(t))
      .map(coreStem),
  )];
}

/** True when the title carries sale/deadline garble tokens. */
export function titleHasGarbleTokens(title: string): boolean {
  return title.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .some((t) => GARBLE_TOKENS.has(t));
}

function productPageKey(record: TypedRecord): string | null {
  const url = (record.kind === 'product' ? record.buyUrl : null)
    ?? record.sourceUrl;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** Structural duplicate test (see header); never price-based. */
export function recordsAreDuplicates(
  a: TypedRecord, b: TypedRecord,
): boolean {
  if (a.tenantId !== b.tenantId || a.kind !== b.kind) return false;
  if (recordIdentityId(a) === recordIdentityId(b)) return true;
  const coreA = coreTitleTokens(a.title);
  const coreB = coreTitleTokens(b.title);
  if (!coreA.length || !coreB.length) return false;
  const setA = new Set(coreA);
  const setB = new Set(coreB);
  const aInB = coreA.every((t) => setB.has(t));
  const bInA = coreB.every((t) => setA.has(t));
  if (aInB && bInA) return true;
  if (!aInB && !bInA) return false;
  // Subset titles merge only on the same product page, so a
  // distinct shorter-named product is never swallowed.
  const pageA = productPageKey(a);
  return pageA !== null && pageA === productPageKey(b);
}

/** Group records into duplicate clusters, input order preserved. */
export function duplicateClusters(
  records: TypedRecord[],
): TypedRecord[][] {
  const clusters: TypedRecord[][] = [];
  for (const record of records) {
    const cluster = clusters.find(
      (c) => c.some((r) => recordsAreDuplicates(r, record)));
    if (cluster) cluster.push(record);
    else clusters.push([record]);
  }
  return clusters;
}

/**
 * Which duplicate's title/link/price is authoritative: owner
 * approval, then clean (garble-free) title, then active status,
 * then most recently observed, then a record that actually
 * carries a buy link / image. Record order never decides.
 */
export function recordTrustCompare(
  a: TypedRecord, b: TypedRecord,
): number {
  const rank = (r: TypedRecord) => [
    Number(r.ownerApproved),
    Number(!titleHasGarbleTokens(r.title)),
    r.status === 'active' ? 2 : r.status === 'conflict' ? 1 : 0,
  ];
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] !== rb[i]) return rb[i] - ra[i];
  }
  const byObserved = b.observedAt.localeCompare(a.observedAt);
  if (byObserved !== 0) return byObserved;
  const linkOf = (r: TypedRecord) =>
    Number(r.kind === 'product' && Boolean(r.buyUrl ?? r.sourceUrl));
  if (linkOf(a) !== linkOf(b)) return linkOf(b) - linkOf(a);
  const imageOf = (r: TypedRecord) =>
    Number(r.kind === 'product' && Boolean(r.imageUrl));
  if (imageOf(a) !== imageOf(b)) return imageOf(b) - imageOf(a);
  return a.title.length - b.title.length || a.id.localeCompare(b.id);
}

// ─── Regroup: storage rows -> records with options ───────────────
// The options-regrouping reader. Legacy catalogue rows arrive
// here too (kind product/service, payload null) and regroup
// unchanged: form service|menu => ServiceRecord, else product.

function payloadStr(
  payload: Record<string, unknown> | null, key: string,
): string | null {
  const v = payload?.[key];
  return typeof v === 'string' && v ? v : null;
}

function payloadNum(
  payload: Record<string, unknown> | null, key: string,
): number | null {
  const v = payload?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function payloadBool(
  payload: Record<string, unknown> | null, key: string,
): boolean | null {
  const v = payload?.[key];
  return typeof v === 'boolean' ? v : null;
}

function availabilityOf(value: unknown): Availability {
  return value === 'in-stock' || value === 'out-of-stock' ? value : 'unknown';
}

const PLAN_PERIOD_ORDER: Record<string, number> = {
  monthly: 0, annual: 1, 'one-time': 2,
};

export function regroupTypedRows(rows: TypedRecordRow[]): TypedRecord[] {
  const groups = new Map<string, TypedRecordRow[]>();
  for (const r of rows) {
    const key = `${r.tenantId}|${r.kind}|${r.identityId}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }

  const records: TypedRecord[] = [];
  for (const group of groups.values()) {
    // Title/envelope from the most trustworthy row: owner-approved
    // first, then live (non-stale), then active, then most
    // recently observed. A stale garble row never supplies the
    // title/link while a live row exists (commerce binding jan2).
    const ranked = [...group].sort((a, b) =>
      Number(b.ownerApproved) - Number(a.ownerApproved)
      || Number(b.status !== 'stale') - Number(a.status !== 'stale')
      || Number(b.status === 'active') - Number(a.status === 'active')
      || b.observedAt.localeCompare(a.observedAt));
    const head = ranked[0];
    const live = group.filter((r) => r.status !== 'stale');
    // Options come from live rows only: a stale row is a
    // superseded observation, quarantined here so its price can
    // never re-enter a quote through regrouping. When every row
    // is stale the record is stale whole and grounds nothing.
    const optionRows = live.length ? live : group;
    const envelope: TypedRecordBase = {
      id: typedRecordId(head.tenantId, head.kind, head.identityId),
      tenantId: head.tenantId,
      kind: head.kind,
      title: head.title,
      sourceUrl: head.sourceUrl,
      sourceHash: head.sourceHash,
      sourceKind: head.sourceKind,
      observedAt: group.reduce(
        (max, r) => (r.observedAt > max ? r.observedAt : max), head.observedAt),
      validUntil: head.validUntil,
      // Weakest live option bounds the record's grounding claim.
      confidence: live.length
        ? Math.min(...live.map((r) => r.confidence)) : head.confidence,
      ownerApproved: group.some((r) => r.ownerApproved),
      status: live.length === 0 ? 'stale'
        : live.some((r) => r.status === 'conflict') ? 'conflict' : 'active',
    };
    const identityId = head.identityId;

    switch (head.kind) {
      case 'product': {
        const seenOptions = new Set<string>();
        const options: ProductOption[] = optionRows
          .filter((r) => r.priceCents !== null && r.currency !== null)
          .filter((r) => {
            // Exact duplicate option rows (same form/variant/
            // currency/price from two pages) collapse to one.
            const key = [r.form, (r.variant ?? '').toLowerCase(),
              r.currency, r.priceCents].join('|');
            if (seenOptions.has(key)) return false;
            seenOptions.add(key);
            return true;
          })
          .map((r) => {
            const form = (r.form === 'single' || /^pack[2-9]\d*$/.test(r.form)
              ? r.form : 'single') as ProductOption['form'];
            return {
              optionId: typedOptionId(identityId, form, r.variant),
              form,
              units: formUnits(form as CatalogueForm),
              variant: r.variant,
              priceCents: r.priceCents as number,
              currency: r.currency as string,
              compareAtCents: r.compareAtCents,
              availability: availabilityOf(r.payload?.availability),
            };
          })
          .sort((a, b) => a.units - b.units
            || (a.variant ?? '').localeCompare(b.variant ?? '')
            || a.priceCents - b.priceCents);
        records.push({
          ...envelope, kind: 'product', productId: identityId, options,
          compareAtCents: options.find((o) => o.compareAtCents !== null)
            ?.compareAtCents ?? null,
          availability: availabilityOf(head.payload?.availability),
          // Link/image (commerce-binding + GroupC union) from the most trustworthy live row that
          // actually carries one — a duplicate row without a
          // link must not shadow the product page link.
          imageUrl: ranked
            .map((r) => payloadStr(r.payload, 'imageUrl'))
            .find((v) => v !== null) ?? null,
          buyUrl: ranked
            .map((r) => payloadStr(r.payload, 'buyUrl'))
            .find((v) => v !== null) ?? head.sourceUrl,
          description: payloadStr(head.payload, 'description'),
        });
        break;
      }
      case 'service': {
        const options: ServiceOption[] = optionRows.map((r) => {
          const label = payloadStr(r.payload, 'label') ?? r.variant ?? head.title;
          const basis = r.payload?.priceBasis;
          return {
            optionId: typedOptionId(identityId, r.form, label),
            label,
            priceCents: r.priceCents,
            currency: r.currency,
            priceBasis: (['fixed', 'from', 'per-hour', 'per-session', 'quote-only']
              .includes(basis as string)
              ? basis : r.form === 'menu' ? 'fixed' : 'fixed') as PriceBasis,
          };
        }).sort((a, b) => a.label.localeCompare(b.label));
        records.push({
          ...envelope, kind: 'service', serviceId: identityId, options,
          durationMinutes: payloadNum(head.payload, 'durationMinutes'),
          bookingOptionId: payloadStr(head.payload, 'bookingOptionId'),
          description: payloadStr(head.payload, 'description'),
        });
        break;
      }
      case 'plan': {
        const options: PlanOption[] = optionRows
          .filter((r) => r.priceCents !== null && r.currency !== null
            && r.form in PLAN_PERIOD_ORDER)
          .map((r) => ({
            optionId: typedOptionId(identityId, r.form, null),
            period: r.form as PlanPeriod,
            priceCents: r.priceCents as number,
            currency: r.currency as string,
            caveat: payloadStr(r.payload, 'caveat'),
          }))
          .sort((a, b) => PLAN_PERIOD_ORDER[a.period] - PLAN_PERIOD_ORDER[b.period]);
        const features = head.payload?.features;
        records.push({
          ...envelope, kind: 'plan', planId: identityId, options,
          features: Array.isArray(features)
            ? features.filter((f): f is string => typeof f === 'string') : [],
          trialDays: payloadNum(head.payload, 'trialDays'),
          seatsIncluded: payloadNum(head.payload, 'seatsIncluded'),
          perSeat: payloadBool(head.payload, 'perSeat') ?? false,
        });
        break;
      }
      case 'policy': {
        const p = head.payload;
        const pair = (key: string): [number, number] | null => {
          const v = p?.[key];
          return Array.isArray(v) && v.length === 2
            && v.every((n) => typeof n === 'number')
            ? [v[0], v[1]] as [number, number] : null;
        };
        const topic = (POLICY_TOPICS as readonly string[])
          .includes(head.variant ?? '')
          ? head.variant as PolicyTopic : 'other';
        records.push({
          ...envelope, kind: 'policy', topic,
          freeShipping: payloadBool(p, 'freeShipping'),
          shippingCents: head.priceCents,
          currency: head.currency,
          shippingScope: payloadStr(p, 'shippingScope'),
          dispatchDays: pair('dispatchDays'),
          deliveryDays: pair('deliveryDays'),
          returnWindowDays: payloadNum(p, 'returnWindowDays'),
          exchangeWindowDays: payloadNum(p, 'exchangeWindowDays'),
          conditions: Array.isArray(p?.conditions)
            ? (p.conditions as unknown[])
              .filter((c): c is string => typeof c === 'string') : [],
          sale: (p?.sale && typeof p.sale === 'object')
            ? p.sale as PolicySale : null,
          hours: Array.isArray(p?.hours)
            ? p.hours as PolicyRecord['hours'] : null,
          contact: (p?.contact && typeof p.contact === 'object')
            ? p.contact as PolicyRecord['contact'] : null,
          statement: payloadStr(p, 'statement') ?? head.title,
        });
        break;
      }
      case 'feature': {
        records.push({
          ...envelope, kind: 'feature', featureId: identityId,
          statement: payloadStr(head.payload, 'statement') ?? head.title,
        });
        break;
      }
      case 'booking-option': {
        const p = head.payload;
        const fields = Array.isArray(p?.fields)
          ? (p.fields as unknown[]).filter(
            (f): f is BookingField => typeof f === 'string') : [];
        records.push({
          ...envelope, kind: 'booking-option',
          bookingKind: (payloadStr(p, 'bookingKind') ?? head.variant
            ?? 'appointment') as BookingKind,
          serviceId: payloadStr(p, 'serviceId'),
          fields,
          qualification: payloadStr(p, 'qualification'),
          slotPolicy: (p?.slotPolicy && typeof p.slotPolicy === 'object')
            ? p.slotPolicy as BookingOptionRecord['slotPolicy'] : null,
          feeCents: head.priceCents,
          currency: head.currency,
          confirmation: 'request-only',
        });
        break;
      }
    }
  }
  return records.sort((a, b) =>
    a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
}

// ─── Conflict marking, all kinds (spec §2.7) ─────────────────────
// Generalises markCatalogueConflicts: same tenant+kind+identity+
// form+currency, overlapping variant, different value ⇒ conflict.
// Value is the price when priced; for unpriced kinds (policy,
// booking-option, quote-only service) it is the payload itself —
// two different listed statements for one topic are a conflict
// for the owner, never a silent pick. Owner-approved value
// resolves: disagreeing unapproved rows conflict, approved stays
// active; two approved values disagreeing is an owner data
// error, reported, both stay active.

export interface TypedConflict {
  kind: RecordKind;
  identityId: string;
  title: string;
  form: string;
  currency: string | null;
  /** Disagreeing prices, cheapest first (empty when unpriced). */
  pricesCents: number[];
  rowIds: string[];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function typedRowValueSignature(row: TypedRecordRow): string {
  return row.priceCents !== null
    ? `price:${row.currency}:${row.priceCents}`
    : `payload:${stableStringify(row.payload)}`;
}

export function markTypedConflicts(
  rows: TypedRecordRow[],
): { rows: TypedRecordRow[]; conflicts: TypedConflict[] } {
  const conflictIds = new Set<string>();
  const conflicts: TypedConflict[] = [];
  const groups = new Map<string, TypedRecordRow[]>();
  for (const r of rows) {
    if (r.status === 'stale') continue;
    // Currency splits priced kinds (multi-currency listings are
    // legitimate); for policy/booking the currency is part of
    // the disagreement itself (free vs A$9.95 shipping).
    const currencyKey = r.kind === 'policy' || r.kind === 'booking-option'
      || r.kind === 'feature'
      ? '' : r.currency ?? '';
    const key = `${r.tenantId}|${r.kind}|${r.identityId}|${r.form}|${currencyKey}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  for (const group of groups.values()) {
    const approvedValues = new Set(
      group.filter((r) => r.ownerApproved).map(typedRowValueSignature));
    let groupConflict = false;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (typedRowValueSignature(a) === typedRowValueSignature(b)) continue;
        const variantsOverlap = a.variant === null || b.variant === null
          || a.variant.toLowerCase() === b.variant.toLowerCase();
        if (!variantsOverlap) continue;
        groupConflict = true;
        if (approvedValues.has(typedRowValueSignature(a))
          && !approvedValues.has(typedRowValueSignature(b))) {
          conflictIds.add(b.id);
        } else if (approvedValues.has(typedRowValueSignature(b))
          && !approvedValues.has(typedRowValueSignature(a))) {
          conflictIds.add(a.id);
        } else if (approvedValues.size === 0) {
          conflictIds.add(a.id);
          conflictIds.add(b.id);
        }
      }
    }
    if (groupConflict) {
      conflicts.push({
        kind: group[0].kind,
        identityId: group[0].identityId,
        title: group[0].title,
        form: group[0].form,
        currency: group[0].currency,
        pricesCents: [...new Set(
          group.map((r) => r.priceCents).filter((p): p is number => p !== null),
        )].sort((x, y) => x - y),
        rowIds: group.map((r) => r.id),
      });
    }
  }
  return {
    rows: rows.map((r) => ({
      ...r,
      status: (r.status === 'stale' ? 'stale'
        : conflictIds.has(r.id) ? 'conflict' : 'active') as RecordStatus,
    })),
    conflicts,
  };
}
