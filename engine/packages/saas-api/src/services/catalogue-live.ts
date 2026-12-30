// Catalogue/quote live wiring (fasttrack basket/catalogue dec30).
//
// Phase 1 typed rows + Phase 2 quote contract existed but had
// no caller: shadow measurement never ran and no answer ever
// came from the catalogue. This is the safe shadow->live gate
// on the widget chat path:
//
// - Only a quantity/price turn naming ONE catalogue product is
//   considered. Mixed baskets (2 vest + 1 hammock) stay with
//   the legacy basket builder, which totals per item and
//   shows ambiguity — a single-product quote must never
//   hijack them.
// - Quote outcome replaces the legacy answer ONLY when the
//   legacy total is missing/wrong/single-price (shadow diff
//   != match). A legacy answer already stating the catalogue
//   total is richer (cards, policy halves) and stays.
// - Conflict clarify replaces the legacy answer ONLY when the
//   legacy answer states money for that product — quoting a
//   conflicted price is the defect; a money-free legacy reply
//   (booking ask, policy half) is not ours to erase.
// - Handoff never overrides: catalogue incompleteness must not
//   degrade a working legacy answer into a team-confirm.
// - Mode: BURFLOW_CATALOGUE_QUOTE_MODE=live (default) |
//   shadow (measure + log, send legacy) | off. Any throw in
//   the caller is fail-open to the legacy answer.

import {
  parseRequestedQuantity,
  shadowCompareQuantityTurn,
  type CatalogueRow as QuoteCatalogueRow,
} from '@conversation-engine/conversation-orchestrator';

/** saas-core tenant_catalogue row shape (structural, no import cycle). */
export interface CatalogueLiveRow {
  productId: string;
  tenantId: string;
  title: string;
  form: string;
  units: number;
  priceCents: number;
  currency: string;
  variant?: string | null;
  status: 'active' | 'conflict' | 'stale';
  approvedByOwner?: boolean;
}

export type CatalogueQuoteMode = 'live' | 'shadow' | 'off';

export function catalogueQuoteMode(
  env: NodeJS.ProcessEnv = process.env,
): CatalogueQuoteMode {
  const raw = String(env.BURFLOW_CATALOGUE_QUOTE_MODE || 'live')
    .trim().toLowerCase();
  return raw === 'shadow' || raw === 'off' ? raw : 'live';
}

const STOP = new Set([
  'the', 'a', 'an', 'for', 'with', 'and', 'of', 'pack', 'single',
  'default', 'variant', 'size',
]);

function stem(token: string): string {
  return token.length > 3 && token.endsWith('s')
    ? token.slice(0, -1) : token;
}

function tokens(text: string): string[] {
  return String(text || '').toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length >= 2 && !STOP.has(t))
    .map(stem);
}

interface ProductMatch {
  productId: string;
  title: string;
  hits: number;
  coverage: number;
}

function matchProducts(
  message: string,
  rows: CatalogueLiveRow[],
): ProductMatch[] {
  const msgTokens = new Set(tokens(message));
  const byProduct = new Map<string, CatalogueLiveRow[]>();
  for (const r of rows) {
    byProduct.set(r.productId, [...(byProduct.get(r.productId) || []), r]);
  }
  const matches: ProductMatch[] = [];
  for (const [productId, productRows] of byProduct) {
    const idTokens = [...new Set(tokens(productId))];
    if (!idTokens.length) continue;
    const hits = idTokens.filter((t) => msgTokens.has(t)).length;
    const head = idTokens[idTokens.length - 1];
    // Head noun named, or at least two distinctive tokens —
    // a lone modifier ("cooling") never binds a product.
    // Exception (consultant class): a generic service-form
    // head ("strategy consultation" asked as "strategy
    // session") binds on its one distinctive token; the
    // tie check below still refuses shared tokens.
    const GENERIC_HEAD = new Set([
      'consultation', 'call', 'checkup', 'treatment', 'session',
      'lesson', 'class', 'visit', 'appointment', 'review',
      'audit', 'advisory', 'assessment', 'service',
    ]);
    const genericHeadBind = GENERIC_HEAD.has(head) && hits >= 1
      && idTokens.some((t) => t !== head && msgTokens.has(t));
    if (!msgTokens.has(head) && hits < 2 && !genericHeadBind) continue;
    if (hits === 0) continue;
    matches.push({
      productId,
      title: productRows[0].title,
      hits,
      coverage: hits / idTokens.length,
    });
  }
  return matches.sort((a, b) =>
    b.hits - a.hits || b.coverage - a.coverage);
}

const MONEY_RE = /(?:A\$|US\$|NZ\$|CA\$|HK\$|S\$|\$|€|£|₹|¥)\s?\d|\b[A-Z]{3}\s?\d[\d,]*(?:\.\d{1,2})?\b|\d[\d,]*(?:\.\d{1,2})?\s?[A-Z]{3}\b/;
const PRICE_ASK_RE = /\b(price|cost|how much|kitna|kitne|rate|charges?|fee)\b/i;
const CONJUNCTION_RE = /\b(and|aur|plus)\b|\+/i;

export interface CatalogueLiveDecision {
  answer: string;
  applied: boolean;
  mode: CatalogueQuoteMode;
  outcomeKind: 'quote' | 'clarify' | 'handoff' | 'none';
  reason: string;
  logRecord: Record<string, unknown> | null;
}

export function decideCatalogueLiveAnswer(input: {
  message: string;
  legacyAnswer: string;
  tenantId: string;
  rows: CatalogueLiveRow[];
  mode?: CatalogueQuoteMode;
  log?: (record: Record<string, unknown>) => void;
}): CatalogueLiveDecision {
  const mode = input.mode ?? catalogueQuoteMode();
  const legacy = input.legacyAnswer;
  const none = (reason: string): CatalogueLiveDecision => ({
    answer: legacy, applied: false, mode,
    outcomeKind: 'none', reason, logRecord: null,
  });
  if (mode === 'off') return none('mode-off');

  // Tenant isolation at the gate too: rows not proven to be
  // this tenant's never quote, whatever the caller loaded.
  const rows = (input.rows || []).filter(
    (r) => r.tenantId === input.tenantId && r.status !== 'stale');
  if (!rows.length) return none('no-catalogue-rows');

  const qty = parseRequestedQuantity(input.message)
    ?? (PRICE_ASK_RE.test(input.message) ? 1 : null);
  if (!qty || qty < 1 || qty > 1000) return none('not-a-quantity-or-price-turn');

  const matches = matchProducts(input.message, rows);
  if (!matches.length) return none('no-product-match');
  // Mixed basket: two named products + a conjunction stays
  // with the legacy basket builder (per-item totals,
  // ambiguity notes, cross-currency clarify).
  if (matches.length >= 2 && CONJUNCTION_RE.test(input.message)
    && matches[1].hits >= 1) {
    return none('mixed-basket-legacy');
  }
  const best = matches[0];
  const tied = matches.filter(
    (m) => m.hits === best.hits && m.coverage === best.coverage);
  if (tied.length > 1) return none('ambiguous-product-match');

  const quoteRows: QuoteCatalogueRow[] = rows.map((r) => ({
    productId: r.productId,
    tenantId: r.tenantId,
    title: r.title,
    form: r.form,
    size: r.units,
    priceCents: r.priceCents,
    currency: r.currency,
    variant: r.variant || undefined,
    status: r.status,
    approvedByOwner: r.approvedByOwner === true,
  }));
  const language = /\b(kitna|kitne|hoga|chahiye|aur)\b/i.test(input.message)
    ? 'roman-urdu' : 'en';
  const shadow = shadowCompareQuantityTurn({
    qty,
    rows: quoteRows,
    productId: best.productId,
    tenantId: input.tenantId,
    productTitle: best.title,
    language,
    message: input.message,
    legacyAnswer: legacy,
    log: input.log,
  });
  const outcome = shadow.outcome;
  const base = {
    mode,
    outcomeKind: outcome.kind,
    logRecord: shadow.logRecord,
  } as const;

  if (mode === 'shadow') {
    return { ...base, answer: legacy, applied: false, reason: 'shadow-only' };
  }
  if (outcome.kind === 'quote') {
    if (shadow.diff === 'match') {
      return { ...base, answer: legacy, applied: false, reason: 'legacy-total-matches' };
    }
    return {
      ...base, answer: outcome.answer, applied: true,
      reason: `catalogue-quote-over-${shadow.diff}`,
    };
  }
  if (outcome.kind === 'clarify') {
    if (!MONEY_RE.test(legacy)) {
      return { ...base, answer: legacy, applied: false, reason: 'clarify-legacy-money-free' };
    }
    return {
      ...base, answer: outcome.answer, applied: true,
      reason: 'catalogue-conflict-clarify-over-legacy-money',
    };
  }
  return { ...base, answer: legacy, applied: false, reason: 'handoff-never-overrides' };
}
