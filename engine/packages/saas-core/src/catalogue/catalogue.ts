// Typed catalogue — Phase 1 (2026-12-30).
//
// Permanent fix for the 3-vest class (see
// goals/burflow-customer-ready-upgrade/hidden_files/
// 3vest-permanent-solution-2026-12-30.md): price/pack facts are
// typed rows written at SCAN time, never KB chunk text re-parsed
// per chat turn. This module is pure (no I/O): types, the
// scan-time typed-record parser, conflict marking, and the quote
// function Phase 2 will call. Storage lives in catalogue-store.ts.
//
// Contract Phase 2 relies on:
//   quoteFromCatalogue(rows, qty) -> cheapest EXACT combination of
//   active rows in integer cents, with equation parts; null when
//   no exact combination exists (caller clarifies/hands off — a
//   single price is never a quantity answer). Conflict and stale
//   rows never quote. Duplicate prices for one form are conflict,
//   never a canonical guess.

import { createHash } from 'crypto';
import { normalizeProductKey } from '../services/kb-data-integrity';
import { extractJsonLdText } from '../services/structured-data';

/** 'single' | 'pack2' | 'pack3' | ... | 'service' | 'menu'. */
export type CatalogueForm = 'single' | 'service' | 'menu' | `pack${number}`;

export type CatalogueStatus = 'active' | 'conflict' | 'stale';

export interface CatalogueRow {
  id: string;
  tenantId: string;
  /** Stable product identity (see catalogueProductId). */
  productId: string;
  title: string;
  form: CatalogueForm;
  /** Units one row delivers, derived from form. */
  units: number;
  /** Size/option label with form words stripped ('XS'), or null. */
  variant: string | null;
  priceCents: number;
  currency: string;
  compareAtCents: number | null;
  sourceUrl: string | null;
  /** Scanned product photo (Image: line), or null when the source
   *  record carried none — never invented (groupC jan2: the typed
   *  pipeline dropped this, so cards fell back to letter tiles
   *  beside a catalogue that has photos). Optional so pre-existing
   *  row literals keep compiling; parser/store always populate. */
  imageUrl?: string | null;
  /** Hash of the source record text this row was parsed from. */
  sourceHash: string;
  observedAt: string;
  validUntil: string | null;
  approvedByOwner: boolean;
  status: CatalogueStatus;
  // Phase 1 typed-records envelope (spec §2.1/§2.9), additive:
  // storage keeps approved_by_owner, ownerApproved is its logical
  // alias (row mapper + parser always populate both). Optional in
  // the type so pre-Phase-1 row literals keep compiling; readers
  // that need the envelope use typed-records.ts regrouping.
  ownerApproved?: boolean;
  kind?: 'product' | 'service';
  confidence?: number;
  sourceKind?: string;
}

/** A parsed-but-not-yet-stored row (writer assigns status). */
export type ParsedCatalogueRow = Omit<CatalogueRow, 'status'>;

export function formUnits(form: CatalogueForm): number {
  const m = /^pack(\d+)$/.exec(form);
  return m ? Math.max(1, parseInt(m[1], 10)) : 1;
}

export function isCatalogueForm(value: string): value is CatalogueForm {
  return value === 'single' || value === 'service' || value === 'menu'
    || /^pack[2-9]\d*$/.test(value);
}

/**
 * Product identity for conflict grouping: the house normalised key
 * with marketing prefixes and pack-form words removed, so the
 * duplicate records that broke live quotes land on ONE product:
 * "Sale Dog Cooling Vest" (A$84.95) and "Dog Cooling Vest"
 * (A$59.95) share an identity and conflict instead of arbitrating
 * silently; "Dog Cooling Vest — 2-Pack" (A$49.98 per-unit) shares
 * identity with the 2-pack variant row (A$99.95). Form carries the
 * pack size, so identity must not.
 */
export function catalogueProductId(title: string): string {
  let key = normalizeProductKey(title);
  key = key.replace(/^(sale|shop|buy|new|best seller|limited offer)\s+/, '');
  key = key.replace(/\b\d+\s*pack\b/g, ' ').replace(/\bpack of \d+\b/g, ' ')
    .replace(/\b(twin|double|single)\b/g, ' ');
  return key.replace(/\s+/g, ' ').trim() || normalizeProductKey(title);
}

// ─── Scan-time parser ────────────────────────────────────────────
//
// Reuses the typed-record shape the scan pipeline already emits
// ("Product:/Variant:/Price:" lines — Shopify feed formatter,
// JSON-LD extractor and Whop page records all produce it; the
// chat-time compactTypedRecordBlocks reader consumes the same
// shape). Heads cover every business type: Product/Item ->
// commerce forms, Service/Treatment/Course -> 'service',
// Dish -> 'menu'. JSON-LD goes through the existing
// extractJsonLdText, which emits Product: blocks, then this same
// parser — one record grammar, no second price parser to drift.

const HEAD_RE = /^(Product|Service|Dish|Course|Treatment|Item):\s*(.+)$/i;

// Currency identity is validated, never minted (hunt-1853 H4):
// a 3-letter token beside a price is a currency ONLY if it is a
// real ISO 4217 code — "Price: was 84.95" / "Price: per 59.95"
// used to become quotable rows in currencies WAS/PER. Known
// symbols map to their code; a bare '$' proves no currency
// (AUD/USD/NZD/CAD catalogues all list it), so it resolves via
// the tenant currency hint or the row is skipped+counted, same
// as a bare number. Keep this list identical to quote-engine.ts.
export const ISO_4217_CODES: ReadonlySet<string> = new Set((
  'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND '
  + 'BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK '
  + 'DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ '
  + 'GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR '
  + 'KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK '
  + 'MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB '
  + 'PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD '
  + 'SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS '
  + 'UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG'
).split(' '));

const PRICE_TOKEN = String.raw`A\$|US\$|NZ\$|CA\$|HK\$|S\$|€|£|₹|¥|\$|[A-Za-z]{3}`;
const PRICE_RE = new RegExp(
  String.raw`Price:\s*(?:(${PRICE_TOKEN})\s*)?(\d[\d.,]*)(?:\s+([A-Za-z]{3})(?![A-Za-z]))?`, 'i');
const COMPARE_RE = new RegExp(
  String.raw`Compare[- ]at(?: price)?:\s*(?:(${PRICE_TOKEN})\s*)?(\d[\d.,]*)(?:\s+([A-Za-z]{3})(?![A-Za-z]))?`, 'i');
const SYMBOL_TO_CODE: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD', 'HK$': 'HKD',
  'S$': 'SGD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY',
};

/**
 * Resolve the currency a price token pair claims, or null when it
 * claims none we can honour (caller skips+counts the row):
 *  - known symbol -> its ISO code; bare '$' -> tenant hint;
 *  - 3-letter prefix -> the code only if ISO 4217, else null
 *    (a was/per price must not fall back to the hint either —
 *    the number is not a current price);
 *  - suffix code ("59.95 AUD") denominates when no prefix does,
 *    and must agree with a prefix; an all-caps non-ISO suffix is
 *    a claimed-but-unknown currency (null), a lowercase non-ISO
 *    suffix is prose ("59.95 per unit") and is ignored;
 *  - no token at all -> tenant hint.
 */
export function resolvePriceCurrency(
  prefixToken: string | undefined,
  suffixToken: string | undefined,
  currencyHint: string | undefined,
): string | null {
  let currency: string | null = null;
  if (prefixToken) {
    const symbol = SYMBOL_TO_CODE[prefixToken.toUpperCase()];
    if (symbol) currency = symbol;
    else if (prefixToken === '$') currency = currencyHint ?? null;
    else if (ISO_4217_CODES.has(prefixToken.toUpperCase())) {
      currency = prefixToken.toUpperCase();
    } else return null;
  }
  if (suffixToken) {
    const upper = suffixToken.toUpperCase();
    if (ISO_4217_CODES.has(upper)) {
      if (currency && currency !== upper) return null;
      currency = upper;
    } else if (suffixToken === upper) {
      return null;
    }
  }
  return currency ?? currencyHint ?? null;
}

/** Exact decimal-string -> integer cents; never via float. */
export function decimalToCents(raw: string): number | null {
  let s = String(raw || '').trim();
  // European decimal comma ("59,95"); other commas are thousands.
  if (/^\d+,\d{2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = parseInt(m[1], 10) * 100
    + (m[2] ? parseInt(m[2].padEnd(2, '0'), 10) : 0);
  return Number.isSafeInteger(cents) ? cents : null;
}

function packFormOf(label: string): CatalogueForm | null {
  const m = label.match(/\b(\d+)[- ]?pack\b/i) || label.match(/\bpack of (\d+)\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    return n >= 2 ? (`pack${n}` as CatalogueForm) : 'single';
  }
  if (/\b(twin|double)[- ]pack\b/i.test(label)) return 'pack2';
  return null;
}

/** Variant label minus form words: "XS / 2-Pack" -> "XS". */
function cleanVariant(label: string): string | null {
  const cleaned = label
    .replace(/\b\d+[- ]?pack\b/gi, ' ')
    .replace(/\bpack of \d+\b/gi, ' ')
    .replace(/\b(twin|double)[- ]pack\b/gi, ' ')
    .replace(/\b(single|default|default title)\b/gi, ' ')
    .replace(/[/|·-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

export interface ParseCatalogueOptions {
  tenantId: string;
  /** Tenant currency for bare-number prices; no hint = skip row. */
  currencyHint?: string;
  sourceUrl?: string;
  observedAt?: string;
  validUntil?: string | null;
  /**
   * Typed-records provenance (spec §2.1/§2.8). Defaults:
   * labelled-record shape — sourceKind 'page-text', confidence
   * 0.9. Feed/JSON-LD callers pass 0.95 with their sourceKind.
   */
  sourceKind?: string;
  confidence?: number;
}

export interface ParseCatalogueResult {
  rows: ParsedCatalogueRow[];
  /** Priced records dropped (no currency, range-only, bad price). */
  skipped: number;
}

function rowId(parts: Array<string | number | null>): string {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

export function parseCatalogueRecords(
  text: string,
  opts: ParseCatalogueOptions,
): ParseCatalogueResult {
  const observedAt = opts.observedAt ?? new Date().toISOString();
  const hint = opts.currencyHint?.trim().toUpperCase();
  const currencyHint = hint && ISO_4217_CODES.has(hint) ? hint : undefined;
  const rows: ParsedCatalogueRow[] = [];
  let skipped = 0;

  const blocks = String(text || '')
    .split(/(?=^(?:Product|Service|Dish|Course|Treatment|Item):\s)/im)
    .filter((b) => HEAD_RE.test(b.trim().split('\n')[0] || ''));

  for (const block of blocks) {
    const head = block.trim().split('\n')[0].match(HEAD_RE);
    if (!head) continue;
    const kind = head[1].toLowerCase();
    const title = head[2].trim().slice(0, 300);
    if (!title) continue;
    const productId = catalogueProductId(title);
    const url = block.match(/^URL:\s*(\S+)$/im)?.[1]?.trim() || opts.sourceUrl || null;
    // GroupC jan2: carry the scanned photo through the typed
    // record. The scan emitters (JSON-LD / Shopify feed) already
    // write a labelled Image: line; this parser ignored it, the
    // store wrote no payload, regroup read imageUrl:null and the
    // card rendered a letter placeholder. Same acceptance shape
    // as the legacy card parser: absolute / protocol-relative /
    // site-relative (resolved against the record URL); placeholder
    // / spacer / data URIs are catalogue junk, never a photo.
    const imageRaw = block.match(
      /^Image:\s*((?:https?:)?\/\/\S+|\/(?![/\\])[^\s"'<>]+)/im)?.[1]?.trim() || '';
    let imageUrl: string | null = null;
    if (imageRaw
      && !/placeholder|spacer|blank\.(?:png|gif|jpe?g)|1x1/i.test(imageRaw)) {
      if (imageRaw.startsWith('//')) imageUrl = `https:${imageRaw}`;
      else if (/^https?:\/\//i.test(imageRaw)) imageUrl = imageRaw;
      else if (url) {
        try { imageUrl = new URL(imageRaw, url).href; } catch { imageUrl = null; }
      }
    }
    const sourceHash = createHash('sha256').update(block.trim()).digest('hex');
    const baseForm: CatalogueForm = kind === 'dish' ? 'menu'
      : kind === 'product' || kind === 'item' ? 'single' : 'service';

    const emit = (
      form: CatalogueForm,
      variant: string | null,
      priceToken: string | undefined,
      priceRaw: string,
      priceSuffix: string | undefined,
      compareRaw: string | undefined,
      compareToken: string | undefined,
      compareSuffix: string | undefined,
    ): void => {
      const currency = resolvePriceCurrency(priceToken, priceSuffix, currencyHint);
      const priceCents = decimalToCents(priceRaw);
      if (!currency || priceCents === null || priceCents <= 0) { skipped++; return; }
      const compareCurrency = compareRaw
        ? resolvePriceCurrency(compareToken, compareSuffix, currencyHint) : null;
      const compareAtCents = compareRaw && compareCurrency === currency
        ? decimalToCents(compareRaw) : null;
      rows.push({
        id: rowId([opts.tenantId, productId, form, variant, currency, priceCents, url]),
        tenantId: opts.tenantId,
        productId,
        title,
        form,
        units: formUnits(form),
        variant,
        priceCents,
        currency,
        // A compare-at at/below the price is not a was-price.
        compareAtCents: compareAtCents !== null && compareAtCents > priceCents
          ? compareAtCents : null,
        sourceUrl: url,
        imageUrl,
        sourceHash,
        observedAt,
        validUntil: opts.validUntil ?? null,
        approvedByOwner: false,
        ownerApproved: false,
        kind: form === 'service' || form === 'menu' ? 'service' : 'product',
        confidence: opts.confidence ?? 0.9,
        sourceKind: opts.sourceKind ?? 'page-text',
      });
    };

    let variantRows = 0;
    for (const line of block.split('\n')) {
      const variant = line.match(/Variant:\s*([^|]+?)\s*(?:\||$)/i);
      if (!variant) continue;
      const price = line.match(PRICE_RE);
      if (!price) continue;
      const compare = line.match(COMPARE_RE);
      // Variant label wins for form; a pack named only in the
      // title ("Vest 2-Pack", variant Default) is the form.
      const form = baseForm !== 'single' ? baseForm
        : packFormOf(variant[1]) ?? packFormOf(title) ?? 'single';
      emit(form, cleanVariant(variant[1]), price[1], price[2], price[3],
        compare?.[2], compare?.[1], compare?.[3]);
      variantRows++;
    }
    if (variantRows > 0) continue;

    // Headline-only record. A range headline is not a quotable
    // price — skipped, never the low end quoted as settled.
    const headline = block.match(new RegExp(
      String.raw`^Price:\s*(?:(${PRICE_TOKEN})\s*)?(\d[\d.,]*)(?:\s+([A-Za-z]{3}))?\s*$`, 'im'));
    if (headline) {
      const form = baseForm !== 'single' ? baseForm
        : packFormOf(title) ?? 'single';
      const compare = block.match(COMPARE_RE);
      emit(form, null, headline[1], headline[2], headline[3],
        compare?.[2], compare?.[1], compare?.[3]);
    } else if (/^Price:/im.test(block)) {
      skipped++;
    }
  }
  return { rows, skipped };
}

/**
 * JSON-LD structured prices -> catalogue rows, via the existing
 * extractJsonLdText (schema.org Product/Offer -> Product: blocks)
 * and the same typed-record parser. Scan time only.
 */
export function parseCatalogueJsonLd(
  html: string,
  opts: ParseCatalogueOptions,
): ParseCatalogueResult {
  // JSON-LD Offer with price+currency: confidence 0.95 (§2.8).
  return parseCatalogueRecords(extractJsonLdText(html), {
    sourceKind: 'json-ld',
    confidence: 0.95,
    ...opts,
  });
}

// ─── Conflict marking ────────────────────────────────────────────

export interface CatalogueConflict {
  productId: string;
  title: string;
  form: CatalogueForm;
  currency: string;
  /** The disagreeing prices, cheapest first. */
  pricesCents: number[];
  rowIds: string[];
}

/**
 * Two rows conflict when they claim the same product+form+currency
 * at different prices AND their variants overlap (same variant, or
 * either is variant-less). Size variants at genuinely different
 * prices (XS 59.95 / XL 64.95) do not conflict; a variant-less
 * duplicate ("Sale ... 84.95") conflicts with every sized row of
 * that form — that is exactly the live duplicate shape.
 * Owner-approved rows are resolved truth: they stay active and
 * only the disagreeing unapproved rows are marked conflict.
 */
export function markCatalogueConflicts<T extends ParsedCatalogueRow & { status?: CatalogueStatus }>(
  rows: T[],
): { rows: Array<T & { status: CatalogueStatus }>; conflicts: CatalogueConflict[] } {
  const conflictIds = new Set<string>();
  const conflicts: CatalogueConflict[] = [];
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const key = `${r.tenantId}|${r.productId}|${r.form}|${r.currency}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  for (const group of groups.values()) {
    const approvedPrices = new Set(
      group.filter((r) => r.approvedByOwner).map((r) => r.priceCents));
    let groupConflict = false;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (a.priceCents === b.priceCents) continue;
        const variantsOverlap = a.variant === null || b.variant === null
          || a.variant.toLowerCase() === b.variant.toLowerCase();
        if (!variantsOverlap) continue;
        groupConflict = true;
        // Approved row wins its price; the other side conflicts.
        if (approvedPrices.has(a.priceCents) && !approvedPrices.has(b.priceCents)) {
          conflictIds.add(b.id);
        } else if (approvedPrices.has(b.priceCents) && !approvedPrices.has(a.priceCents)) {
          conflictIds.add(a.id);
        } else if (approvedPrices.size === 0) {
          conflictIds.add(a.id);
          conflictIds.add(b.id);
        }
        // Two approved rows disagreeing: owner data error, both
        // stay active and the conflict is still reported below.
      }
    }
    if (groupConflict) {
      conflicts.push({
        productId: group[0].productId,
        title: group[0].title,
        form: group[0].form,
        currency: group[0].currency,
        pricesCents: [...new Set(group.map((r) => r.priceCents))].sort((x, y) => x - y),
        rowIds: group.map((r) => r.id),
      });
    }
  }
  return {
    rows: rows.map((r) => ({
      ...r,
      status: (r.status === 'stale' ? 'stale'
        : conflictIds.has(r.id) ? 'conflict' : 'active') as CatalogueStatus,
    })),
    conflicts,
  };
}

// ─── Quote ───────────────────────────────────────────────────────

export interface CatalogueQuotePart {
  rowId: string;
  title: string;
  form: CatalogueForm;
  variant: string | null;
  unitsEach: number;
  count: number;
  priceCentsEach: number;
  subtotalCents: number;
}

export interface CatalogueQuote {
  productId: string;
  qty: number;
  totalCents: number;
  currency: string;
  parts: CatalogueQuotePart[];
  /** "A$99.95 + A$59.95 = A$159.90" — verifier-bindable. */
  equation: string;
  totalText: string;
}

const CURRENCY_SYMBOL: Record<string, string> = {
  AUD: 'A$', USD: 'US$', NZD: 'NZ$', CAD: 'CA$', HKD: 'HK$',
  SGD: 'S$', EUR: '€', GBP: '£', INR: '₹', JPY: '¥',
};

export function formatCatalogueCents(currency: string, cents: number): string {
  const symbol = CURRENCY_SYMBOL[currency];
  const amount = (cents / 100).toFixed(2);
  return symbol ? `${symbol}${amount}` : `${currency} ${amount}`;
}

export interface QuoteOptions {
  /** Restrict to one product; required when rows span products. */
  productId?: string;
  currency?: string;
  /** Bind a size/option: variant-less rows still qualify. */
  variant?: string;
  /** Rows past validUntil are excluded as of this instant. */
  now?: string;
}

/**
 * Cheapest EXACT combination of active catalogue rows for `qty`
 * units, integer cents. Conflict/stale/expired rows never quote.
 * Returns null when no exact combination exists or the rows are
 * ambiguous across products/currencies — Phase 2 clarifies or
 * hands off; it never falls back to a single price.
 */
export function quoteFromCatalogue(
  rows: CatalogueRow[],
  qty: number,
  opts: QuoteOptions = {},
): CatalogueQuote | null {
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) return null;
  const now = opts.now ?? new Date().toISOString();
  const usable = rows.filter((r) => r.status === 'active'
    // A row denominated in a non-ISO "currency" (legacy WAS/PER
    // rows minted before H4 validation) never quotes.
    && ISO_4217_CODES.has(r.currency)
    && Number.isInteger(r.priceCents) && r.priceCents >= 0
    && r.units >= 1 && r.units <= qty
    && (!r.validUntil || r.validUntil >= now)
    && (!opts.productId || r.productId === opts.productId)
    && (!opts.currency || r.currency === opts.currency)
    && (!opts.variant || r.variant === null
      || r.variant.toLowerCase() === opts.variant.toLowerCase()));
  if (!usable.length) return null;
  // Ambiguity is a clarify, not a guess: one product, one
  // currency, one tenant per quote.
  if (new Set(usable.map((r) => r.productId)).size > 1) return null;
  if (new Set(usable.map((r) => r.currency)).size > 1) return null;
  if (new Set(usable.map((r) => r.tenantId)).size > 1) return null;

  // Cheapest active row per unit-size (same-price duplicates and
  // size variants collapse; conflict rows already excluded, so a
  // cheaper duplicate here is a genuinely listed form).
  const byUnits = new Map<number, CatalogueRow>();
  for (const r of usable) {
    const cur = byUnits.get(r.units);
    if (!cur || r.priceCents < cur.priceCents) byUnits.set(r.units, r);
  }
  const forms = [...byUnits.values()].sort((a, b) => b.units - a.units);

  const best: Array<{ cost: number; parts: CatalogueRow[] } | null> =
    Array.from({ length: qty + 1 }, () => null);
  best[0] = { cost: 0, parts: [] };
  for (let n = 1; n <= qty; n++) {
    for (const f of forms) {
      const prev = best[n - f.units];
      if (!prev) continue;
      const cand = { cost: prev.cost + f.priceCents, parts: [...prev.parts, f] };
      if (!best[n] || cand.cost < best[n]!.cost
        || (cand.cost === best[n]!.cost && cand.parts.length < best[n]!.parts.length)) {
        best[n] = cand;
      }
    }
  }
  const combo = best[qty];
  if (!combo) return null;

  const grouped = new Map<string, CatalogueQuotePart>();
  for (const r of combo.parts) {
    const g = grouped.get(r.id) || {
      rowId: r.id, title: r.title, form: r.form, variant: r.variant,
      unitsEach: r.units, count: 0, priceCentsEach: r.priceCents, subtotalCents: 0,
    };
    g.count++;
    g.subtotalCents += r.priceCents;
    grouped.set(r.id, g);
  }
  const parts = [...grouped.values()].sort((a, b) => b.unitsEach - a.unitsEach);
  const currency = usable[0].currency;
  const totalText = formatCatalogueCents(currency, combo.cost);
  const equation = parts.length === 1 && parts[0].count === 1
    ? totalText
    : `${parts.map((p) => p.count > 1
        ? `${p.count} × ${formatCatalogueCents(currency, p.priceCentsEach)}`
        : formatCatalogueCents(currency, p.priceCentsEach)).join(' + ')} = ${totalText}`;
  return {
    productId: usable[0].productId,
    qty,
    totalCents: combo.cost,
    currency,
    parts,
    equation,
    totalText,
  };
}
