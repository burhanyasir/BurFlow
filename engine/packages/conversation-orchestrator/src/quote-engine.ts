// Quote engine wiring — Phase 2 SHADOW (2026-12-30).
//
// Permanent-hal contract (hidden_files/3vest-permanent-solution):
// LLM plans (intent / product / qty), the SERVER writes facts.
// A quantity/price turn has exactly three legal outcomes —
//   quote    catalogue rows -> cheapest exact combination, equation
//            + total slot ALWAYS present in the composed answer;
//   clarify  duplicate/conflicting rows or ambiguous product —
//            ask, never guess a canonical price;
//   handoff  no rows / no exact combination — team confirms,
//            never fall through to a single-price answer.
// There is no fourth outcome and no constructor that produces a
// single-price answer to a quantity ask: `answer` strings are only
// built inside composeQuantityTurn, and the quote branch cannot
// return without its total slot filled (asserted before return).
//
// SHADOW MODE: nothing here is wired into the live reply path yet.
// shadowCompareQuantityTurn computes the catalogue outcome beside
// the legacy answer, classifies the diff for logging, and returns
// the LEGACY answer as the one to send. The Phase 0 fail-closed
// guard (separate slice) owns blocking legacy single-price replies;
// this module only observes and classifies — no duplicate guard.
//
// Phase 1 interface assumed (parallel worktree, tenant_catalogue):
//   quoteFromCatalogue(rows, qty) -> cheapest exact combination in
//   integer cents, conflict rows excluded, equation parts returned.
// It is injected as `quoteFn`; the default adapter below runs the
// existing answer-core quoteCheapest over catalogue rows so shadow
// + golden tests run today, and Phase 1's function drops in
// without touching the contract. Generic core: rows are per-tenant
// typed data, no business/product name is hardcoded anywhere here.

import { formatCents, quoteCheapest } from './answer-core';

// ─── Catalogue row / quote shapes (Phase 1 contract) ────────────

export type CatalogueRowStatus = 'active' | 'conflict' | 'stale';

export interface CatalogueRow {
  productId: string;
  tenantId?: string;
  title: string;
  /** 'single' | 'pack' | 'service' | vertical-specific form. */
  form: string;
  /** Units this row delivers (1 = single, 2 = 2-pack). */
  size: number;
  priceCents: number;
  currency: string;
  variant?: string;
  status: CatalogueRowStatus;
  /** Owner-approved price: resolves a conflict group (Phase 3). */
  approvedByOwner?: boolean;
}

export interface CatalogueQuotePart {
  row: CatalogueRow;
  count: number;
}

export interface CatalogueQuote {
  qty: number;
  totalCents: number;
  currency: string;
  totalText: string;
  /** "1 × 2-pack A$99.95 + 1 × single A$59.95 = A$159.90" */
  equation: string;
  parts: CatalogueQuotePart[];
}

/** Phase 1's quoteFromCatalogue signature, as assumed here. */
export type QuoteFromCatalogue = (
  rows: CatalogueRow[],
  qty: number,
) => CatalogueQuote | null;

function partLabel(row: CatalogueRow): string {
  return row.size > 1 ? `${row.size}-pack` : row.form || 'single';
}

// ─── Currency identity (hunt-1853 H3/H5) ─────────────────────────
//
// Claim/row identity is (currency, cents), never cents alone.
// Symbols and ISO codes canonicalise to one ISO code so an A$ row
// binds an "AUD 59.95" claim and rejects "US$59.95" at the same
// cents. A bare '$' canonicalises to itself: it proves no
// currency, so it binds only a bare-$ row, never an A$/US$ row.
// Unknown 3-letter tokens (WAS/PER-style inventions) canonicalise
// to null and never bind or quote. Keep the ISO list identical
// to saas-core catalogue.ts.
const ISO_4217_CODES: ReadonlySet<string> = new Set((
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

const SYMBOL_TO_CODE: Record<string, string> = {
  'A$': 'AUD', 'US$': 'USD', 'NZ$': 'NZD', 'CA$': 'CAD', 'HK$': 'HKD',
  'S$': 'SGD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY',
  'RS': 'INR', 'RS.': 'INR',
};

/** Canonical currency for a symbol/ISO token; null = unrecognised. */
export function canonicalMoneyCurrency(
  token: string | null | undefined,
): string | null {
  if (!token) return null;
  const raw = String(token).trim();
  if (raw === '$') return '$';
  const symbol = SYMBOL_TO_CODE[raw.toUpperCase()];
  if (symbol) return symbol;
  const upper = raw.toUpperCase();
  return ISO_4217_CODES.has(upper) ? upper : null;
}

/**
 * Mixed-row ambiguity over the rows a quote could actually use:
 * more than one product, tenant (defined vs missing counts as
 * mixed — ownership of the missing one is unproven), or canonical
 * currency, or an unrecognised currency. Returns a detail tag or
 * null when the rows are one product/tenant/currency.
 */
function mixedRowsDetail(rows: CatalogueRow[]): string | null {
  if (new Set(rows.map((r) => r.productId)).size > 1) return 'mixed-product';
  const tenants = new Set(rows.map((r) => r.tenantId ?? null));
  if (tenants.size > 1) return 'mixed-tenant';
  const currencies = new Set(rows.map((r) => canonicalMoneyCurrency(r.currency)));
  if (currencies.has(null)) return 'unknown-currency';
  if (currencies.size > 1) return 'mixed-currency';
  return null;
}

/**
 * Default adapter until Phase 1 lands: active rows only, cheapest
 * exact combination via answer-core quoteCheapest (integer cents).
 * Conflict/stale rows never reach the quote.
 */
export const quoteFromCatalogueAdapter: QuoteFromCatalogue = (rows, qty) => {
  // Owner approval resolves a form: when one price for a
  // form+size+currency is approved, unapproved rows at other
  // prices for that form never quote (cheapest-wins would
  // resurrect the wrong duplicate the owner just rejected).
  const approvedPriceByForm = new Map<string, number>();
  for (const r of rows) {
    if (r.status === 'active' && r.approvedByOwner) {
      approvedPriceByForm.set(
        `${r.form}|${r.size}|${canonicalMoneyCurrency(r.currency)}`,
        r.priceCents);
    }
  }
  const active = rows.filter((r) => r.status === 'active'
    && (!approvedPriceByForm.has(
        `${r.form}|${r.size}|${canonicalMoneyCurrency(r.currency)}`)
      || approvedPriceByForm.get(
        `${r.form}|${r.size}|${canonicalMoneyCurrency(r.currency)}`)
        === r.priceCents)
    && Number.isInteger(r.priceCents) && r.priceCents >= 0
    && Number.isInteger(r.size) && r.size >= 1 && r.size <= qty);
  if (!active.length) return null;
  // H5: mixed tenant/product/currency rows null the quote in any
  // row order — quoteCheapest would otherwise take the first
  // row's currency and silently drop the other forms, and a
  // cross-tenant pack would quote as this tenant's price.
  if (mixedRowsDetail(active)) return null;
  const quote = quoteCheapest(
    active.map((r) => ({
      size: r.size, priceCents: r.priceCents, currency: r.currency, label: r.title,
    })),
    qty,
  );
  if (!quote) return null;
  const grouped = new Map<string, CatalogueQuotePart>();
  for (const part of quote.parts) {
    const row = active.find((r) => r.size === part.size
      && r.priceCents === part.priceCents && r.currency === part.currency);
    if (!row) return null; // quote part with no source row: refuse
    const key = `${row.productId}|${row.form}|${row.size}|${row.priceCents}`;
    const g = grouped.get(key) || { row, count: 0 };
    g.count++;
    grouped.set(key, g);
  }
  const parts = [...grouped.values()].sort((a, b) => b.row.size - a.row.size);
  // Display currency: catalogue rows carry ISO codes (AUD),
  // visitors read symbols (A$159.90, never AUD159.90). Unknown
  // codes keep "CODE amount" with a space.
  const SYMBOL: Record<string, string> = {
    AUD: 'A$', USD: 'US$', NZD: 'NZ$', CAD: 'CA$', HKD: 'HK$',
    SGD: 'S$', EUR: '€', GBP: '£', INR: '₹', JPY: '¥',
  };
  const display = (currency: string, cents: number) => {
    const code = canonicalMoneyCurrency(currency);
    const symbol = code ? SYMBOL[code] : undefined;
    return symbol ? formatCents(symbol, cents)
      : `${currency} ${(cents / 100).toFixed(2)}`;
  };
  const totalText = display(quote.currency, quote.totalCents);
  const equation = `${parts.map((p) => `${p.count} × ${partLabel(p.row)} ${display(p.row.currency, p.row.priceCents)}`).join(' + ')} = ${totalText}`;
  return {
    qty, totalCents: quote.totalCents, currency: quote.currency,
    totalText, equation, parts,
  };
};

// ─── Quantity turn contract ─────────────────────────────────────

export type QuantityTurnOutcome =
  | {
      kind: 'quote';
      qty: number;
      quote: CatalogueQuote;
      /** Total slot: always quote.totalText, always inside answer. */
      totalSlot: string;
      answer: string;
    }
  | {
      kind: 'clarify';
      qty: number;
      reason: 'conflict' | 'ambiguous-product' | 'ambiguous-tenant' | 'ambiguous-currency';
      /** Forms/products in conflict, for the owner card / log. */
      detail: string[];
      answer: string;
    }
  | {
      kind: 'handoff';
      qty: number;
      reason: 'no-catalogue-rows' | 'no-exact-combination';
      detail: string[];
      answer: string;
    };

export interface ComposeQuantityTurnInput {
  /** Planned quantity (LLM plan or parseRequestedQuantity at wiring). */
  qty: number;
  /** This tenant's catalogue rows only — knowledge never mixes. */
  rows: CatalogueRow[];
  /** Planned product; rows for other products are ignored. */
  productId?: string;
  /** Planned tenant; rows not proven to be this tenant's are ignored. */
  tenantId?: string;
  /** Planned currency (symbol or ISO); rows in other currencies are ignored. */
  currency?: string;
  productTitle?: string;
  language?: 'en' | 'roman-urdu' | string;
  quoteFn?: QuoteFromCatalogue;
}

function clarifyAnswer(language: string, title: string): string {
  return language === 'roman-urdu'
    ? `${title} ki ek se zyada listed price nazar aa rahi hai, is liye main ghalat total nahi dunga — team exact price confirm karke batayegi. Aap size/variant bata dein to main usi par confirm karwa dunga.`
    : `I can see more than one listed price for ${title}, so I won't guess a total — the team will confirm the exact price. Tell me the size/variant and I'll have it confirmed on that basis.`;
}

function handoffAnswer(language: string, title: string, qty: number): string {
  return language === 'roman-urdu'
    ? `${qty} × ${title} ka exact total main listed prices se confirm nahi kar pa raha, is liye andaza nahi lagaunga — team exact total confirm karke batayegi.`
    : `I can't confirm an exact total for ${qty} × ${title} from the listed prices, so I won't estimate — the team will confirm the exact total.`;
}

export function composeQuantityTurn(
  input: ComposeQuantityTurnInput,
): QuantityTurnOutcome {
  const { qty } = input;
  const language = input.language || 'en';
  const quoteFn = input.quoteFn || quoteFromCatalogueAdapter;
  const plannedCurrency = input.currency
    ? canonicalMoneyCurrency(input.currency) : null;
  const rows = input.rows.filter((r) =>
    (!input.productId || r.productId === input.productId)
    && (!input.tenantId || r.tenantId === input.tenantId)
    && (!input.currency
      || (plannedCurrency !== null
        && canonicalMoneyCurrency(r.currency) === plannedCurrency)));
  const title = input.productTitle || rows[0]?.title || 'this item';

  if (!Number.isInteger(qty) || qty < 1) {
    return {
      kind: 'handoff', qty, reason: 'no-exact-combination',
      detail: ['invalid-qty'], answer: handoffAnswer(language, title, Math.max(qty, 1)),
    };
  }
  if (!rows.length) {
    return {
      kind: 'handoff', qty, reason: 'no-catalogue-rows',
      detail: [], answer: handoffAnswer(language, title, qty),
    };
  }
  const productIds = [...new Set(rows.map((r) => r.productId))];
  if (!input.productId && productIds.length > 1) {
    return {
      kind: 'clarify', qty, reason: 'ambiguous-product',
      detail: productIds, answer: clarifyAnswer(language, title),
    };
  }

  const usable = rows.filter((r) => r.size >= 1 && r.size <= qty);

  // H5: mixed tenant/currency among the rows this qty could use
  // clarifies in any row order — never an order-dependent quote,
  // never another tenant's row, never a silently dropped form.
  // (Product mixing is handled above; the adapter re-checks all
  // three as defence in depth for direct callers.)
  const tenantIds = [...new Set(usable.map((r) => r.tenantId ?? null))];
  if (tenantIds.length > 1) {
    return {
      kind: 'clarify', qty, reason: 'ambiguous-tenant',
      detail: tenantIds.map((t) => t ?? 'unknown-tenant'),
      answer: clarifyAnswer(language, title),
    };
  }
  const currencies = [...new Set(
    usable.filter((r) => r.status === 'active')
      .map((r) => canonicalMoneyCurrency(r.currency)))];
  if (currencies.length > 1 || currencies.includes(null)) {
    return {
      kind: 'clarify', qty, reason: 'ambiguous-currency',
      detail: currencies.map((c) => c ?? 'unknown-currency'),
      answer: clarifyAnswer(language, title),
    };
  }

  // Duplicate/conflict: two active prices for the same form+size,
  // or a row already marked conflict that this qty would need.
  // That form is out of the quote and the turn clarifies — a
  // canonical guess is exactly the 84.95/49.98 defect class.
  const conflictDetail: string[] = [];
  const priceByForm = new Map<string, Set<number>>();
  const formKeyOfPriceKey = new Map<string, string>();
  const approvedByForm = new Map<string, Set<number>>();
  for (const r of usable) {
    const formKey = `${r.form}|${r.size}|${canonicalMoneyCurrency(r.currency)}`;
    if (r.status === 'active' && r.approvedByOwner) {
      const set = approvedByForm.get(formKey) || new Set<number>();
      set.add(r.priceCents);
      approvedByForm.set(formKey, set);
    }
  }
  for (const r of usable) {
    const formKey = `${r.form}|${r.size}|${canonicalMoneyCurrency(r.currency)}`;
    // A conflict row beside exactly one owner-approved price
    // for its form is resolved truth, not a clarify: Phase 1
    // keeps the disagreeing row conflict-status for audit, and
    // clarifying forever would make owner approval useless.
    if (r.status === 'conflict'
      && approvedByForm.get(formKey)?.size !== 1) {
      conflictDetail.push(`${partLabel(r)}:${r.priceCents}`);
    }
    if (r.status !== 'active') continue;
    const key = `${r.form}|${r.size}|${r.variant || ''}|${canonicalMoneyCurrency(r.currency)}`;
    const set = priceByForm.get(key) || new Set<number>();
    set.add(r.priceCents);
    priceByForm.set(key, set);
    formKeyOfPriceKey.set(key, formKey);
  }
  for (const [key, prices] of priceByForm) {
    if (prices.size <= 1) continue;
    const formKey = formKeyOfPriceKey.get(key) || key;
    // Duplicate active prices with one approved price resolve
    // to the approved one (adapter filters the rest out).
    if (approvedByForm.get(formKey)?.size === 1) continue;
    conflictDetail.push(`${key}:${[...prices].sort((a, b) => a - b).join('/')}`);
  }
  if (conflictDetail.length) {
    return {
      kind: 'clarify', qty, reason: 'conflict',
      detail: conflictDetail, answer: clarifyAnswer(language, title),
    };
  }

  const quote = quoteFn(rows, qty);
  // A quoteFn (Phase 1 drop-in included) must not smuggle mixed
  // tenant/product/currency parts past the checks above.
  if (quote && mixedRowsDetail(quote.parts.map((p) => p.row))) {
    return {
      kind: 'clarify', qty, reason: 'conflict',
      detail: ['quote-mixed-rows'], answer: clarifyAnswer(language, title),
    };
  }
  if (!quote) {
    return {
      kind: 'handoff', qty, reason: 'no-exact-combination',
      detail: usable.map((r) => `${partLabel(r)}:${r.priceCents}`),
      answer: handoffAnswer(language, title, qty),
    };
  }

  const answer = language === 'roman-urdu'
    ? `${qty} × ${title} ka total ${quote.totalText} hoga: ${quote.equation}.`
    : `The total for ${qty} × ${title} is ${quote.totalText}: ${quote.equation}.`;
  // Type-level contract, runtime-asserted: a quote outcome without
  // its total slot inside the answer is unrepresentable — if a
  // future composer breaks it, fail closed to handoff, never send
  // a quantity answer missing its total.
  if (!answer.includes(quote.totalText) || !answer.includes(quote.equation)) {
    return {
      kind: 'handoff', qty, reason: 'no-exact-combination',
      detail: ['total-slot-missing'], answer: handoffAnswer(language, title, qty),
    };
  }
  return { kind: 'quote', qty, quote, totalSlot: quote.totalText, answer };
}

// ─── Verifier claim-binding (first slice) ───────────────────────
//
// Every money number in an answer must bind to a catalogue row
// price or to the server-computed quote total. An unbound number
// strips its sentence; if stripping removes everything (or the
// sentence carrying the total), the answer blocks. Pure function —
// wiring decides what block falls back to (clarify/handoff, never
// the unbound answer).

export interface MoneyClaim {
  text: string;
  cents: number;
  currency: string;
  boundTo: 'catalogue-row' | 'quote-total' | null;
  sentence: string;
}

export interface ClaimBindingResult {
  action: 'pass' | 'strip' | 'block';
  claims: MoneyClaim[];
  unbound: MoneyClaim[];
  /** Sentences whose stated equation arithmetic does not hold. */
  equationFailures: string[];
  /** Answer after stripping unbound sentences; null when blocked. */
  answer: string | null;
}

// One money grammar (H3): symbol prefix, validated ISO-code
// prefix ("AUD 999.95") and suffix ("59.95 AUD"), symbol suffix
// ("59,95 €"), and a range's bare upper end ("A$59.95 to 184.95"
// — the 184.95 inherits the range currency and is a claim).
// ISO tokens must be uppercase in the answer: lowercase 3-letter
// prose ("was", "per") is not a currency claim. Amounts include
// thousands separators and the European decimal comma.
const AMOUNT = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+,\d{2}(?!\d)|\d+\.\d{1,2}|\d+`;
const SYMBOL_PREFIX_RE = new RegExp(
  String.raw`(A\$|US\$|NZ\$|CA\$|HK\$|S\$|Rs\.?|\$|€|£|₹|¥)\s?(${AMOUNT})`, 'gi');
const ISO_PREFIX_RE = new RegExp(
  String.raw`(?<![A-Za-z])([A-Z]{3})(?![A-Za-z])\s?(${AMOUNT})`, 'g');
const SUFFIX_RE = new RegExp(
  String.raw`(${AMOUNT})\s?([A-Z]{3}(?![A-Za-z])|€|£|₹|¥)`, 'g');
const RANGE_UPPER_RE = new RegExp(
  String.raw`^\s*(?:to|–|—|-)\s*(${AMOUNT})(?![\d.,])`, 'i');

function amountToCents(raw: string): number | null {
  const s = /^\d+,\d{2}$/.test(raw) ? raw.replace(',', '.') : raw.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const cents = Math.round(n * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

interface ClaimSpan { text: string; cents: number; currency: string; start: number; end: number }

function claimSpansIn(text: string): ClaimSpan[] {
  const src = String(text || '');
  const spans: ClaimSpan[] = [];
  const push = (m: RegExpMatchArray, token: string, amount: string) => {
    const currency = canonicalMoneyCurrency(token);
    const cents = amountToCents(amount);
    if (!currency || cents === null || m.index === undefined) return;
    spans.push({ text: m[0], cents, currency, start: m.index, end: m.index + m[0].length });
  };
  for (const m of src.matchAll(SYMBOL_PREFIX_RE)) push(m, m[1], m[2]);
  for (const m of src.matchAll(ISO_PREFIX_RE)) {
    if (ISO_4217_CODES.has(m[1])) push(m, m[1], m[2]);
  }
  for (const m of src.matchAll(SUFFIX_RE)) {
    if (/^[A-Z]{3}$/.test(m[2]) && !ISO_4217_CODES.has(m[2])) continue;
    push(m, m[2], m[1]);
  }
  // Drop overlaps (e.g. an amount matched as both suffix claim and
  // part of a prefix claim), keeping the earliest/longest span.
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const claims: ClaimSpan[] = [];
  for (const s of spans) {
    if (claims.some((c) => s.start < c.end && c.start < s.end)) continue;
    claims.push(s);
  }
  // Range upper ends: a bare amount after to/–/—/- following a
  // claim is a second claim in the range's currency, unless it
  // already carries its own currency token (then it is claimed).
  const ranged: ClaimSpan[] = [];
  for (const c of [...claims]) {
    const m = RANGE_UPPER_RE.exec(src.slice(c.end));
    if (!m) continue;
    const start = c.end + m[0].indexOf(m[1]);
    const end = start + m[1].length;
    if (claims.some((o) => start < o.end && o.start < end)) continue;
    const cents = amountToCents(m[1]);
    if (cents === null) continue;
    ranged.push({ text: m[1], cents, currency: c.currency, start, end });
  }
  return [...claims, ...ranged].sort((a, b) => a.start - b.start);
}

export function moneyClaimsIn(text: string): Array<{ text: string; cents: number; currency: string }> {
  return claimSpansIn(text).map(({ text: t, cents, currency }) => ({ text: t, cents, currency }));
}

/**
 * Value of one side of a stated equation in cents, or null when
 * the side is not a verifiable money expression. Terms split on
 * spaced +/- (so "2-pack" is not an operator); each term must
 * carry exactly one claim, optionally multiplied ("2 × A$59.95",
 * "1 × 2-pack A$99.95", "A$59.95 × 3"). All claims must share
 * one currency.
 */
function equationSideCents(side: string): { cents: number; currency: string } | null {
  const terms = side.split(/\s+([+-])\s+/);
  let total = 0;
  let currency: string | null = null;
  let sign = 1;
  for (const term of terms) {
    if (term === '+' || term === '-') { sign = term === '-' ? -1 : 1; continue; }
    const claims = claimSpansIn(term);
    if (claims.length !== 1) return null;
    const claim = claims[0];
    if (currency && claim.currency !== currency) return null;
    currency = claim.currency;
    const before = term.slice(0, claim.start);
    const after = term.slice(claim.end);
    const mult = /(\d+(?:\.\d+)?)\s*[×x*]\s*$/.exec(before.trimEnd())
      || /(\d+(?:\.\d+)?)\s*[×x*][^=]*$/.exec(before)
      || /^[×x*]\s*(\d+(?:\.\d+)?)/.exec(after.trimStart());
    const count = mult ? Number(mult[1]) : 1;
    if (!Number.isFinite(count) || count <= 0) return null;
    const termCents = count * claim.cents;
    if (!Number.isInteger(termCents)) return null;
    total += sign * termCents;
    sign = 1;
  }
  return currency ? { cents: total, currency } : null;
}

/**
 * A sentence stating an equation ("A$99.95 + A$59.95 = A$99.95")
 * must arithmetically hold — operands binding to rows is not
 * enough when the stated total is wrong. Only checked when both
 * sides carry money claims; a side with an operator that cannot
 * be verified fails closed.
 */
function equationHolds(sentence: string): boolean {
  const eq = sentence.indexOf('=');
  if (eq < 0) return true;
  // The equation proper starts after the last clause boundary
  // before '=' — composed answers state the total first, then
  // the equation after a colon ("...is A$159.90: 1 × 2-pack
  // A$99.95 + 1 × single A$59.95 = A$159.90").
  const lhsRaw = sentence.slice(0, eq);
  const cut = Math.max(
    lhsRaw.lastIndexOf(':'), lhsRaw.lastIndexOf(';'), lhsRaw.lastIndexOf('('));
  const lhs = cut >= 0 ? lhsRaw.slice(cut + 1) : lhsRaw;
  const rhsRaw = sentence.slice(eq + 1);
  const rhsCut = [rhsRaw.indexOf(')'), rhsRaw.indexOf(';')]
    .filter((i) => i > 0).sort((a, b) => a - b)[0];
  const rhs = rhsCut !== undefined ? rhsRaw.slice(0, rhsCut) : rhsRaw;
  if (!claimSpansIn(lhs).length || !claimSpansIn(rhs).length) return true;
  const left = equationSideCents(lhs);
  const right = equationSideCents(rhs);
  if (!left || !right) return false;
  return left.currency === right.currency && left.cents === right.cents;
}

export function bindMoneyClaims(
  answer: string,
  binding: { rows: CatalogueRow[]; quote?: CatalogueQuote | null },
): ClaimBindingResult {
  // Binding identity is (canonical currency, cents): a US$ claim
  // never binds an A$ row or quote total at the same cents.
  const rowKeys = new Set(
    binding.rows.filter((r) => r.status === 'active')
      .map((r) => {
        const c = canonicalMoneyCurrency(r.currency);
        return c ? `${c}|${r.priceCents}` : null;
      })
      .filter((k): k is string => k !== null),
  );
  const quoteCurrency = binding.quote
    ? canonicalMoneyCurrency(binding.quote.currency) : null;
  const quoteKey = binding.quote && quoteCurrency
    ? `${quoteCurrency}|${binding.quote.totalCents}` : null;
  const sentences = String(answer || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const claims: MoneyClaim[] = [];
  const kept: string[] = [];
  const equationFailures: string[] = [];
  let strippedTotalSentence = false;
  for (const sentence of sentences) {
    const sentenceClaims = moneyClaimsIn(sentence).map((c): MoneyClaim => ({
      ...c,
      sentence,
      boundTo: quoteKey && `${c.currency}|${c.cents}` === quoteKey
        ? 'quote-total'
        : rowKeys.has(`${c.currency}|${c.cents}`) ? 'catalogue-row' : null,
    }));
    claims.push(...sentenceClaims);
    const equationOk = equationHolds(sentence);
    if (!equationOk) equationFailures.push(sentence);
    if (!equationOk || sentenceClaims.some((c) => !c.boundTo)) {
      if (binding.quote && sentence.includes(binding.quote.totalText)) {
        strippedTotalSentence = true;
      }
      continue; // strip the whole sentence, never just the number
    }
    kept.push(sentence);
  }
  const unbound = claims.filter((c) => !c.boundTo);
  if (!unbound.length && !equationFailures.length) {
    return { action: 'pass', claims, unbound, equationFailures, answer };
  }
  if (!kept.length || strippedTotalSentence) {
    return { action: 'block', claims, unbound, equationFailures, answer: null };
  }
  return { action: 'strip', claims, unbound, equationFailures, answer: kept.join(' ') };
}

// ─── Shadow compare (observe only; legacy answer still sends) ───

export type ShadowDiff =
  | 'match'
  | 'legacy-single-price'
  | 'legacy-wrong-total'
  | 'legacy-missing-total'
  | 'catalogue-clarify'
  | 'catalogue-handoff';

export interface ShadowCompareResult {
  outcome: QuantityTurnOutcome;
  diff: ShadowDiff;
  legacyTotalCents: number | null;
  catalogueTotalCents: number | null;
  /** Shadow mode: always the legacy answer, unchanged. */
  answerToSend: string;
  /** Structured log record for the wiring point to emit. */
  logRecord: Record<string, unknown>;
  /** Fixship2042 shadow gates: measured, never enforced. */
  gates: ShadowGateMeasurement;
}

/**
 * Shadow gate measurement (fixship2042): the three gates the
 * live wiring will enforce — catalogue coverage, clarify, and
 * verifier claim-binding — measured on every shadow turn so
 * the go-live decision rests on rates, not anecdotes. Pure
 * observation: nothing here changes answerToSend.
 */
export interface ShadowGateMeasurement {
  coverage: {
    rowsTotal: number;
    rowsActive: number;
    rowsConflict: number;
    rowsStale: number;
    /** Active / total rows (0 when no rows). */
    activeRatio: number;
    productCount: number;
    /** Unit sizes the active rows offer, ascending. */
    formsAvailable: number[];
    /** Active rows can compose exactly `qty` units. */
    exactQtyCovered: boolean;
  };
  clarify: {
    needed: boolean;
    reason: string | null;
    detailCount: number;
  };
  verifier: {
    catalogue: {
      action: ClaimBindingResult['action'];
      unboundCount: number;
      equationFailureCount: number;
    };
    legacy: {
      action: ClaimBindingResult['action'];
      unboundCount: number;
      equationFailureCount: number;
    };
  };
}

function measureShadowGates(
  input: ComposeQuantityTurnInput,
  outcome: QuantityTurnOutcome,
  legacyAnswer: string,
): ShadowGateMeasurement {
  const rows = input.rows.filter((r) =>
    (!input.productId || r.productId === input.productId)
    && (!input.tenantId || r.tenantId === input.tenantId));
  const active = rows.filter((r) => r.status === 'active');
  const formsAvailable = [...new Set(
    active.map((r) => r.size).filter((s) => Number.isInteger(s) && s >= 1),
  )].sort((a, b) => a - b);
  // Exact-qty coverage over active form sizes (unbounded reuse
  // of a form, same composition the quote engine performs).
  const reachable = new Array<boolean>(Math.max(input.qty, 0) + 1).fill(false);
  if (reachable.length) reachable[0] = true;
  for (let n = 1; n < reachable.length; n++) {
    reachable[n] = formsAvailable.some(
      (s) => s <= n && reachable[n - s]);
  }
  const quote = outcome.kind === 'quote' ? outcome.quote : null;
  const catalogueBinding = bindMoneyClaims(
    outcome.answer, { rows, quote });
  const legacyBinding = bindMoneyClaims(
    legacyAnswer, { rows, quote });
  return {
    coverage: {
      rowsTotal: rows.length,
      rowsActive: active.length,
      rowsConflict: rows.filter((r) => r.status === 'conflict').length,
      rowsStale: rows.filter((r) => r.status === 'stale').length,
      activeRatio: rows.length ? active.length / rows.length : 0,
      productCount: new Set(rows.map((r) => r.productId)).size,
      formsAvailable,
      exactQtyCovered: input.qty >= 1 && !!reachable[input.qty],
    },
    clarify: {
      needed: outcome.kind === 'clarify',
      reason: outcome.kind === 'clarify' ? outcome.reason : null,
      detailCount: outcome.kind === 'quote' ? 0 : outcome.detail.length,
    },
    verifier: {
      catalogue: {
        action: catalogueBinding.action,
        unboundCount: catalogueBinding.unbound.length,
        equationFailureCount: catalogueBinding.equationFailures.length,
      },
      legacy: {
        action: legacyBinding.action,
        unboundCount: legacyBinding.unbound.length,
        equationFailureCount: legacyBinding.equationFailures.length,
      },
    },
  };
}

export interface ShadowGateSummary {
  total: number;
  outcomes: { quote: number; clarify: number; handoff: number };
  diffs: Record<ShadowDiff, number>;
  clarifyRate: number;
  handoffRate: number;
  exactCoverageRate: number;
  meanActiveRatio: number;
  verifierCataloguePassRate: number;
  verifierLegacyPassRate: number;
  legacyUnboundTurns: number;
}

/** Aggregate shadow gate measurements into go-live rates. */
export function summarizeShadowGateMeasurements(
  results: ShadowCompareResult[],
): ShadowGateSummary {
  const total = results.length;
  const rate = (n: number) => (total ? n / total : 0);
  const diffs: Record<ShadowDiff, number> = {
    match: 0, 'legacy-single-price': 0, 'legacy-wrong-total': 0,
    'legacy-missing-total': 0, 'catalogue-clarify': 0,
    'catalogue-handoff': 0,
  };
  for (const r of results) diffs[r.diff]++;
  return {
    total,
    outcomes: {
      quote: results.filter((r) => r.outcome.kind === 'quote').length,
      clarify: results.filter((r) => r.outcome.kind === 'clarify').length,
      handoff: results.filter((r) => r.outcome.kind === 'handoff').length,
    },
    diffs,
    clarifyRate: rate(results.filter((r) => r.gates.clarify.needed).length),
    handoffRate: rate(
      results.filter((r) => r.outcome.kind === 'handoff').length),
    exactCoverageRate: rate(
      results.filter((r) => r.gates.coverage.exactQtyCovered).length),
    meanActiveRatio: total
      ? results.reduce((sum, r) => sum + r.gates.coverage.activeRatio, 0)
        / total
      : 0,
    verifierCataloguePassRate: rate(results.filter(
      (r) => r.gates.verifier.catalogue.action === 'pass').length),
    verifierLegacyPassRate: rate(results.filter(
      (r) => r.gates.verifier.legacy.action === 'pass').length),
    legacyUnboundTurns: results.filter(
      (r) => r.gates.verifier.legacy.unboundCount > 0).length,
  };
}

function legacyTotalCents(answer: string): number | null {
  const money = String.raw`(?:(?:A\$|US\$|NZ\$|CA\$|HK\$|S\$|\$|€|£|₹|¥)\s?\d[\d,]*(?:\.\d{1,2})?|[A-Z]{3}\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s[A-Z]{3}(?![A-Za-z]))`;
  // Try each shape until one yields a real money claim: the
  // first pattern alone matched "total for 3" as a money token
  // ("for" + 3) and returned null without trying the composed
  // "The total for 3 vests is A$159.90" shape, misclassifying
  // matches as legacy-single-price in shadow measurement.
  const patterns = [
    new RegExp(String.raw`(?:total(?: is| of|:)?\s*|total\s+)(${money})`, 'i'),
    new RegExp(String.raw`\btotal\b[^.!?]{0,40}?\bis\s+(${money})`, 'i'),
    new RegExp(String.raw`(${money})\s*(?:in total|total)`, 'i'),
  ];
  for (const pattern of patterns) {
    const m = String(answer || '').match(pattern);
    if (!m) continue;
    const claims = moneyClaimsIn(m[1]);
    if (claims.length) return claims[0].cents;
  }
  return null;
}

export function shadowCompareQuantityTurn(input: ComposeQuantityTurnInput & {
  message: string;
  legacyAnswer: string;
  log?: (record: Record<string, unknown>) => void;
}): ShadowCompareResult {
  const outcome = composeQuantityTurn(input);
  const legacyTotal = legacyTotalCents(input.legacyAnswer);
  const catalogueTotal = outcome.kind === 'quote' ? outcome.quote.totalCents : null;
  let diff: ShadowDiff;
  if (outcome.kind === 'clarify') diff = 'catalogue-clarify';
  else if (outcome.kind === 'handoff') diff = 'catalogue-handoff';
  else if (legacyTotal === catalogueTotal) diff = 'match';
  else if (legacyTotal !== null) diff = 'legacy-wrong-total';
  else {
    // No total in the legacy answer: if it still quotes a price on
    // a qty>=2 ask, that is the single-price defect class.
    const claims = moneyClaimsIn(input.legacyAnswer);
    diff = input.qty >= 2 && claims.length ? 'legacy-single-price' : 'legacy-missing-total';
  }
  const gates = measureShadowGates(input, outcome, input.legacyAnswer);
  const logRecord: Record<string, unknown> = {
    event: 'quote-engine-shadow',
    message: input.message,
    qty: input.qty,
    productId: input.productId || null,
    outcome: outcome.kind,
    reason: outcome.kind === 'quote' ? null : outcome.reason,
    diff,
    legacyTotalCents: legacyTotal,
    catalogueTotalCents: catalogueTotal,
    catalogueAnswer: outcome.answer,
    gates,
  };
  try { input.log?.(logRecord); } catch { /* shadow never breaks a reply */ }
  return {
    outcome, diff,
    legacyTotalCents: legacyTotal,
    catalogueTotalCents: catalogueTotal,
    answerToSend: input.legacyAnswer,
    logRecord,
    gates,
  };
}
