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

/**
 * Default adapter until Phase 1 lands: active rows only, cheapest
 * exact combination via answer-core quoteCheapest (integer cents).
 * Conflict/stale rows never reach the quote.
 */
export const quoteFromCatalogueAdapter: QuoteFromCatalogue = (rows, qty) => {
  const active = rows.filter((r) => r.status === 'active'
    && Number.isInteger(r.priceCents) && r.priceCents >= 0
    && Number.isInteger(r.size) && r.size >= 1);
  if (!active.length) return null;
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
  const equation = `${parts.map((p) => `${p.count} × ${partLabel(p.row)} ${formatCents(p.row.currency, p.row.priceCents)}`).join(' + ')} = ${quote.totalText}`;
  return {
    qty, totalCents: quote.totalCents, currency: quote.currency,
    totalText: quote.totalText, equation, parts,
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
      reason: 'conflict' | 'ambiguous-product';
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
  const rows = input.productId
    ? input.rows.filter((r) => r.productId === input.productId)
    : input.rows;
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

  // Duplicate/conflict: two active prices for the same form+size,
  // or a row already marked conflict that this qty would need.
  // That form is out of the quote and the turn clarifies — a
  // canonical guess is exactly the 84.95/49.98 defect class.
  const usable = rows.filter((r) => r.size >= 1 && r.size <= qty);
  const conflictDetail: string[] = [];
  const priceByForm = new Map<string, Set<number>>();
  for (const r of usable) {
    if (r.status === 'conflict') conflictDetail.push(`${partLabel(r)}:${r.priceCents}`);
    if (r.status !== 'active') continue;
    const key = `${r.form}|${r.size}|${r.variant || ''}|${r.currency}`;
    const set = priceByForm.get(key) || new Set<number>();
    set.add(r.priceCents);
    priceByForm.set(key, set);
  }
  for (const [key, prices] of priceByForm) {
    if (prices.size > 1) conflictDetail.push(`${key}:${[...prices].sort((a, b) => a - b).join('/')}`);
  }
  if (conflictDetail.length) {
    return {
      kind: 'clarify', qty, reason: 'conflict',
      detail: conflictDetail, answer: clarifyAnswer(language, title),
    };
  }

  const quote = quoteFn(rows, qty);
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
  /** Answer after stripping unbound sentences; null when blocked. */
  answer: string | null;
}

const MONEY_RE = /(A\$|US\$|NZ\$|CA\$|HK\$|PKR|INR|Rs\.?|\$|€|£)\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{1,2}|\d+)/g;

export function moneyClaimsIn(text: string): Array<{ text: string; cents: number; currency: string }> {
  const out: Array<{ text: string; cents: number; currency: string }> = [];
  for (const m of String(text || '').matchAll(MONEY_RE)) {
    const cents = Math.round(Number(m[2].replace(/,/g, '')) * 100);
    if (Number.isFinite(cents)) out.push({ text: m[0], cents, currency: m[1] });
  }
  return out;
}

export function bindMoneyClaims(
  answer: string,
  binding: { rows: CatalogueRow[]; quote?: CatalogueQuote | null },
): ClaimBindingResult {
  const rowCents = new Set(
    binding.rows.filter((r) => r.status === 'active').map((r) => r.priceCents),
  );
  const sentences = String(answer || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const claims: MoneyClaim[] = [];
  const kept: string[] = [];
  let strippedTotalSentence = false;
  for (const sentence of sentences) {
    const sentenceClaims = moneyClaimsIn(sentence).map((c): MoneyClaim => ({
      ...c,
      sentence,
      boundTo: binding.quote && c.cents === binding.quote.totalCents
        ? 'quote-total'
        : rowCents.has(c.cents) ? 'catalogue-row' : null,
    }));
    claims.push(...sentenceClaims);
    if (sentenceClaims.some((c) => !c.boundTo)) {
      if (binding.quote && sentence.includes(binding.quote.totalText)) {
        strippedTotalSentence = true;
      }
      continue; // strip the whole sentence, never just the number
    }
    kept.push(sentence);
  }
  const unbound = claims.filter((c) => !c.boundTo);
  if (!unbound.length) return { action: 'pass', claims, unbound, answer };
  if (!kept.length || strippedTotalSentence) {
    return { action: 'block', claims, unbound, answer: null };
  }
  return { action: 'strip', claims, unbound, answer: kept.join(' ') };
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
}

function legacyTotalCents(answer: string): number | null {
  const m = String(answer || '').match(
    /(?:total(?: is| of|:)?\s*|total\s+)((?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?)/i,
  ) || String(answer || '').match(
    /((?:A\$|US\$|NZ\$|CA\$|HK\$|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?)\s*(?:in total|total)/i,
  );
  if (!m) return null;
  const claims = moneyClaimsIn(m[1]);
  return claims.length ? claims[0].cents : null;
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
  };
  try { input.log?.(logRecord); } catch { /* shadow never breaks a reply */ }
  return {
    outcome, diff,
    legacyTotalCents: legacyTotal,
    catalogueTotalCents: catalogueTotal,
    answerToSend: input.legacyAnswer,
    logRecord,
  };
}
