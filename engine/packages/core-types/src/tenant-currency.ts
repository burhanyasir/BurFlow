/**
 * Tenant currency (slice A, dec30).
 *
 * One canonical home for the currency a tenant's prices are
 * denominated in, so answer templates never hardcode a symbol
 * (the 131 `A$${...}` templates in advanced-sales rendered every
 * tenant — EUR, GBP, USD — in Australian dollars).
 *
 * Resolution order, everywhere:
 *   1. the tenant's explicit currency (tenants.currency, owner-set);
 *   2. the dominant explicit currency detected in THIS tenant's
 *      knowledge (store/KB detection fallback for tenants created
 *      before the field existed);
 *   3. null — callers render a bare '$', faithful to a bare-$
 *      listed price, never an invented 'A$'.
 *
 * Detection is a pure function of the exact knowledge string and
 * is memoised on content in a bounded map: a hit requires
 * byte-identical knowledge, so one tenant's currency can never
 * denominate another tenant's prices.
 */

export type TenantCurrencyCode =
  | 'AUD' | 'USD' | 'EUR' | 'GBP' | 'NZD' | 'CAD' | 'HKD'
  | 'INR' | 'PKR' | 'AED' | 'SAR' | 'JPY' | 'ZAR' | 'CHF' | 'SGD';

interface CurrencyInfo {
  /** Display symbol prefixed to amounts, e.g. 'A$', '€', 'PKR '. */
  symbol: string;
  /** Plural display name, e.g. 'Australian dollars'. */
  name: string;
}

const CURRENCIES: Record<TenantCurrencyCode, CurrencyInfo> = {
  AUD: { symbol: 'A$', name: 'Australian dollars' },
  USD: { symbol: 'US$', name: 'US dollars' },
  EUR: { symbol: '€', name: 'euros' },
  GBP: { symbol: '£', name: 'British pounds' },
  NZD: { symbol: 'NZ$', name: 'New Zealand dollars' },
  CAD: { symbol: 'CA$', name: 'Canadian dollars' },
  HKD: { symbol: 'HK$', name: 'Hong Kong dollars' },
  INR: { symbol: '₹', name: 'Indian rupees' },
  // PKR formats as "PKR ", never "Rs ": Rs is parsed as INR by the
  // grounding verifier (brain11, see advanced-sales SYMBOL_FOR).
  PKR: { symbol: 'PKR ', name: 'Pakistani rupees' },
  AED: { symbol: 'AED ', name: 'UAE dirhams' },
  SAR: { symbol: 'SAR ', name: 'Saudi riyals' },
  JPY: { symbol: '¥', name: 'Japanese yen' },
  ZAR: { symbol: 'R', name: 'South African rand' },
  CHF: { symbol: 'CHF ', name: 'Swiss francs' },
  SGD: { symbol: 'S$', name: 'Singapore dollars' },
};

/** Symbol / alias spellings an owner or a KB may carry. */
const ALIASES: Record<string, TenantCurrencyCode> = {
  'a$': 'AUD', 'au$': 'AUD',
  'us$': 'USD', '$': 'USD',
  '€': 'EUR', 'eur': 'EUR',
  '£': 'GBP',
  'nz$': 'NZD',
  'ca$': 'CAD', 'c$': 'CAD',
  'hk$': 'HKD',
  '₹': 'INR', 'rs': 'INR', 'rs.': 'INR',
  'pkr': 'PKR',
  '¥': 'JPY',
  's$': 'SGD',
};

/**
 * Normalise an owner-supplied / stored currency value to a code.
 * Accepts ISO codes (any case), known symbols and aliases.
 * Anything else — including empty, null, non-strings and invented
 * codes — is null (unset), never a guess.
 */
export function normalizeTenantCurrency(input: unknown): TenantCurrencyCode | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(CURRENCIES, upper)) {
    return upper as TenantCurrencyCode;
  }
  return ALIASES[raw.toLowerCase()] || null;
}

export function isTenantCurrencyCode(input: unknown): input is TenantCurrencyCode {
  return normalizeTenantCurrency(input) !== null;
}

/** Display symbol for a code; '$' when unresolved. */
export function currencySymbolFor(code: TenantCurrencyCode | null | undefined): string {
  return code ? CURRENCIES[code].symbol : '$';
}

/** Plural display name for a code; null when unresolved. */
export function currencyNameFor(code: TenantCurrencyCode | null | undefined): string | null {
  return code ? CURRENCIES[code].name : null;
}

/**
 * Symbol for a currency token found beside an amount in knowledge
 * ("AUD", "A$", "€", "EUR", "$"...). Unknown tokens keep '$' —
 * the amount's own token is never upgraded to another currency.
 */
export function currencySymbolForToken(token: string | null | undefined): string {
  if (!token) return '$';
  const code = normalizeTenantCurrency(token.replace(/\.$/, ''));
  // A bare '$' beside an amount stays '$': it is not evidence of USD
  // specifically (AUD/NZD/CAD catalogues list bare $ too), and the
  // tenant/dominant resolution denominates derived totals.
  if (token.trim() === '$') return '$';
  return code ? CURRENCIES[code].symbol : '$';
}

// Detection counts explicit currency mentions. Bare '$' is not
// counted: it is shared by AUD/USD/NZD/CAD/HKD/SGD catalogues and
// proves none of them.
const DETECT_RE = /\b(AUD|USD|EUR|GBP|NZD|CAD|HKD|INR|PKR|AED|SAR|JPY|ZAR|CHF|SGD)\b|A\$|US\$|NZ\$|CA\$|HK\$|S\$|€|£|₹|¥/g;

// Lat0432: entry-array LRU, NOT a Map keyed by the knowledge
// string. Callers hand in freshly-joined 46k-164k corpora, so a
// Map hit paid four giant-key hash/equality passes
// (has/get/delete/set refresh) per call — 17.1% of sampled CPU
// on the profile corpus despite a 6033/6039 hit rate. Here a
// length check rejects most entries without touching content
// and at most one === compare runs per call (pointer-fast when
// the caller reuses the same string object, as the brain now
// does). A hit still requires byte-identical knowledge, so one
// tenant's currency can never denominate another's prices.
const detectCache: Array<{ kb: string; code: TenantCurrencyCode | null }> = [];
const DETECT_CACHE_MAX = 16;
const DETECT_CACHE_MIN_CHARS = 1000;

/**
 * Dominant explicit currency in a tenant's knowledge, or null.
 * Sole explicit currency wins; otherwise a clear majority
 * (>=2 mentions and >2x the runner-up) — one stray US$ gift-card
 * line beside a wall of A$ must not re-denominate the catalogue,
 * and a genuinely mixed catalogue resolves to null rather than
 * guessing a neighbour's currency.
 */
export function detectCurrencyFromKnowledge(knowledge: string): TenantCurrencyCode | null {
  const kb = knowledge || '';
  if (!kb) return null;
  const cacheable = kb.length >= DETECT_CACHE_MIN_CHARS;
  if (cacheable) {
    for (let i = 0; i < detectCache.length; i++) {
      const entry = detectCache[i];
      if (entry.kb.length === kb.length && entry.kb === kb) {
        // Refresh eviction order (array move, no key compare).
        if (i > 0) {
          detectCache.splice(i, 1);
          detectCache.unshift(entry);
        }
        return entry.code;
      }
    }
  }
  const counts = new Map<TenantCurrencyCode, number>();
  for (const m of kb.matchAll(DETECT_RE)) {
    const code = normalizeTenantCurrency(m[1] || m[0]);
    if (code) counts.set(code, (counts.get(code) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const detected = ranked.length === 1 ? ranked[0][0]
    : ranked.length > 1 && ranked[0][1] >= 2 && ranked[0][1] > ranked[1][1] * 2
      ? ranked[0][0]
      : null;
  if (cacheable) {
    detectCache.unshift({ kb, code: detected });
    if (detectCache.length > DETECT_CACHE_MAX) {
      detectCache.length = DETECT_CACHE_MAX;
    }
  }
  return detected;
}

/**
 * Resolve a tenant's currency: explicit field first, then KB/store
 * detection, then null. An invalid explicit value is ignored (the
 * detection fallback still applies) rather than crashing a turn.
 */
export function resolveTenantCurrency(
  explicit: unknown,
  knowledge?: string,
): TenantCurrencyCode | null {
  return normalizeTenantCurrency(explicit)
    ?? (knowledge ? detectCurrencyFromKnowledge(knowledge) : null);
}

/**
 * Display symbol for answer templates: explicit tenant currency,
 * else KB detection, else bare '$'. This is the one call template
 * code makes — `A$` must never be hardcoded beside an amount again.
 */
export function tenantCurrencySymbol(explicit: unknown, knowledge?: string): string {
  return currencySymbolFor(resolveTenantCurrency(explicit, knowledge));
}

/** Format an amount (already-rendered figure text) in a currency. */
export function formatTenantMoney(
  explicit: unknown,
  figure: string | number,
  knowledge?: string,
): string {
  return `${tenantCurrencySymbol(explicit, knowledge)}${figure}`;
}
