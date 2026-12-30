// Pilot policy (Claude critique, Bhai decision 2026-12-30).
// Pilot cohort: commerce-first, UK/Ireland, English. Product stays
// per-vertical; Arabic/Roman Urdu stay in product, out of pilot claim.
// Pure functions: bundle prove-or-suppress, fact-change routing,
// unavailable reason codes, total-price rendering, golden criticality.

export interface FactBundle {
  productId: string;
  priceCents: number | null;
  currency: string | null; // tenant currency symbol/code, never hardcoded
  vatIncluded: boolean | null;
  saleEndsAt: string | null;
  condition: string | null; // e.g. "billed annually"
  proven: { price: boolean; vat: boolean; saleDate: boolean; condition: boolean };
}
export type BundleVerdict =
  | { ok: true; totalText: string }
  | { ok: false; missing: string[]; message: string };

/** #5: price+VAT+sale date+condition are ONE bundle. Any unproven
 *  part suppresses the whole bundle with a plain reason, never a
 *  partial quote the checkout would contradict. */
export function proveBundle(b: FactBundle): BundleVerdict {
  const missing: string[] = [];
  if (!b.proven.price || b.priceCents === null) missing.push('price');
  if (!b.currency) missing.push('currency');
  if (!b.proven.vat || b.vatIncluded === null) missing.push('vat');
  if (b.saleEndsAt !== null && !b.proven.saleDate) missing.push('sale date');
  if (b.condition !== null && !b.proven.condition) missing.push('condition');
  if (missing.length) {
    return { ok: false, missing, message: `I can't confirm the full price yet (${missing.join(', ')} not verified), so I won't quote a partial total. The team can confirm it for you.` };
  }
  const total = `${b.currency}${(b.priceCents! / 100).toFixed(2)}`;
  const vat = b.vatIncluded ? ' including VAT' : ' plus VAT';
  const sale = b.saleEndsAt ? `, sale ends ${b.saleEndsAt}` : '';
  const cond = b.condition ? ` (${b.condition})` : '';
  return { ok: true, totalText: `${total}${vat}${sale}${cond}` };
}

export type FactSource = 'store-api' | 'scan' | 'upload' | 'owner';
export type ChangeAction = 'publish' | 'suppress-and-queue';

/** #6: store's own API/webhook change publishes immediately; scanned
 *  or uploaded content suppresses the old fact at once and queues
 *  the new one for owner approval. Owner edits publish. */
export function onFactChange(source: FactSource): ChangeAction {
  return source === 'store-api' || source === 'owner' ? 'publish' : 'suppress-and-queue';
}

export type UnavailableReason =
  | 'cold-start' | 'provider-429' | 'provider-timeout' | 'provider-down'
  | 'database' | 'quota' | 'restart' | 'unknown'
  // Freeze fast-track 2026-12-30: distinct freeze mechanisms that
  // used to collapse into 'database'/'provider-timeout'/'unknown',
  // making intermittent unavailable un-diagnosable from the ring.
  | 'sync-bridge-circuit' | 'sync-bridge-stall' | 'pool-queue-timeout'
  | 'turn-budget-spent' | 'empty-answer';
export interface UnavailableEvent { reason: UnavailableReason; requestId: string; tenantId: string; at: number }
const unavailableLog: UnavailableEvent[] = [];
export function logUnavailable(e: Omit<UnavailableEvent, 'at'>): UnavailableEvent {
  const ev = { ...e, at: Date.now() };
  unavailableLog.push(ev);
  if (unavailableLog.length > 500) unavailableLog.shift();
  return ev;
}
export function unavailableSnapshot(): UnavailableEvent[] { return [...unavailableLog]; }
export function classifyUnavailable(err: unknown): UnavailableReason {
  const s = String((err as any)?.message || err || '').toLowerCase();
  const status = Number((err as any)?.status || (err as any)?.statusCode || 0);
  if (status === 429 || /rate limit|quota|too many/.test(s)) return /quota/.test(s) ? 'quota' : 'provider-429';
  // Freeze mechanisms first (freeze-dec30): each has a different
  // fix — bridge circuit/stall = sync-bridge conversion or DB
  // health, pool queue = pool size/contention — so they must not
  // collapse into generic 'database'. Message shapes are the
  // exact strings pg-database.ts / pg-pool.ts throw.
  if (/circuit open/.test(s)) return 'sync-bridge-circuit';
  if (/queue wait/.test(s)) return 'pool-queue-timeout';
  if (/database (operation|initialization) timed out/.test(s)) return 'sync-bridge-stall';
  // Database before timeout: a pool-acquire timeout is a DB failure,
  // not a provider timeout, and the fix differs.
  if (/database|postgres|sqlite|pool|db /.test(s)) return 'database';
  if (/timeout|timed out|abort|deadline.*exceeded|budget spent/.test(s)) return 'provider-timeout';
  if (/econnrefused|econnreset|enotfound|fetch failed|network|502|503|upstream/.test(s)) return 'provider-down';
  if (/restart|sigterm|shutting down/.test(s)) return 'restart';
  if (/cold|waking|spin/.test(s)) return 'cold-start';
  return 'unknown';
}

/**
 * Safe client code for an unavailable turn (slice B live wiring).
 * The detailed reason stays internal (logUnavailable + server log);
 * the visitor/widget only ever sees this coarse bucket plus the
 * traceId, so provider/database/quota internals — and anything an
 * upstream error message embedded — never reach the client.
 */
export type UnavailableClientCode =
  | 'rate_limited' | 'timeout' | 'warming_up' | 'temporarily_unavailable';
export function safeUnavailableClientCode(reason: UnavailableReason): UnavailableClientCode {
  switch (reason) {
    case 'provider-429':
    case 'quota':
      return 'rate_limited';
    case 'provider-timeout':
    case 'turn-budget-spent':
      return 'timeout';
    case 'cold-start':
    case 'restart':
      return 'warming_up';
    default:
      return 'temporarily_unavailable';
  }
}

// ─── Fact-change routing, live state (#6) ─────────────────────────
// applyFactChange is the interface producers call when a tenant fact
// changes: store-api/owner publishes at once (and clears any pending
// suppression for that fact); scan/upload suppresses the fact at
// once — guardBundleAnswer then refuses quotes that rely on it —
// and queues the new value for owner approval through the injected
// FactChangeQueue (default: bounded in-memory queue; a durable
// dashboard queue can be injected without touching callers).
// approveFactChange is the owner-approval side of the same seam.

export type BundleFactKey = 'price' | 'vat' | 'sale date' | 'condition';
export interface FactChange {
  tenantId: string;
  factKey: BundleFactKey | string;
  source: FactSource;
  newValue?: string;
  at?: number;
}
export interface QueuedFactChange extends FactChange {
  action: ChangeAction;
  at: number;
}
export interface FactChangeQueue {
  enqueue(change: QueuedFactChange): void | Promise<void>;
}

const FACT_CHANGE_CAP = 1000;
const suppressedFacts = new Map<string, QueuedFactChange>(); // tenantId:factKey
const pendingQueue: QueuedFactChange[] = [];
const defaultFactChangeQueue: FactChangeQueue = {
  enqueue(change) {
    pendingQueue.push(change);
    if (pendingQueue.length > FACT_CHANGE_CAP) pendingQueue.shift();
  },
};

export function applyFactChange(
  change: FactChange,
  queue: FactChangeQueue = defaultFactChangeQueue,
): ChangeAction {
  const action = onFactChange(change.source);
  const key = `${change.tenantId}:${change.factKey}`;
  const entry: QueuedFactChange = { ...change, action, at: change.at ?? Date.now() };
  if (action === 'publish') {
    suppressedFacts.delete(key);
    for (let i = pendingQueue.length - 1; i >= 0; i--) {
      if (pendingQueue[i].tenantId === change.tenantId
        && pendingQueue[i].factKey === change.factKey) pendingQueue.splice(i, 1);
    }
    return action;
  }
  if (suppressedFacts.size >= FACT_CHANGE_CAP && !suppressedFacts.has(key)) {
    const oldest = suppressedFacts.keys().next().value;
    if (oldest) suppressedFacts.delete(oldest);
  }
  suppressedFacts.set(key, entry);
  // Queue failures must never break the producer or un-suppress the
  // fact: suppression above is the safety property, the queue is
  // the owner-approval workflow on top of it.
  try {
    const r = queue.enqueue(entry);
    if (r && typeof (r as Promise<void>).catch === 'function') {
      (r as Promise<void>).catch(() => { /* queue sink logged by owner */ });
    }
  } catch { /* see above */ }
  if (queue !== defaultFactChangeQueue) defaultFactChangeQueue.enqueue(entry);
  return action;
}

export function suppressedFactKeys(tenantId: string): string[] {
  const prefix = `${tenantId}:`;
  return [...suppressedFacts.keys()]
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
}

export function pendingFactChanges(tenantId?: string): QueuedFactChange[] {
  return pendingQueue.filter((c) => !tenantId || c.tenantId === tenantId);
}

/** Owner approved the queued fact: publish it, lift suppression. */
export function approveFactChange(tenantId: string, factKey: string): boolean {
  const key = `${tenantId}:${factKey}`;
  const had = suppressedFacts.delete(key);
  let queued = false;
  for (let i = pendingQueue.length - 1; i >= 0; i--) {
    if (pendingQueue[i].tenantId === tenantId && pendingQueue[i].factKey === factKey) {
      pendingQueue.splice(i, 1);
      queued = true;
    }
  }
  return had || queued;
}

export function clearFactChangesForTest(): void {
  suppressedFacts.clear();
  pendingQueue.length = 0;
}

// ─── Bundle prove-or-suppress on the live answer path (#5) ────────
// guardBundleAnswer runs on the final visitor answer. A quoted
// price is one bundle with the VAT treatment, sale date and
// condition the answer asserts (or the visitor asked about): every
// asserted part must be proven in the tenant's own knowledge, with
// the same polarity, or the WHOLE quote is suppressed — never a
// partial total checkout would contradict. Parts neither asserted
// nor asked are not claimed, so a plain proven price on a non-VAT
// tenant still answers; tenants that must always state VAT set
// requireVat (businessProfile.requireVatBundle) and then an
// unproven/unstated VAT treatment suppresses too. Facts under
// scan/upload suppression (applyFactChange) suppress likewise.

export interface BundleGuardInput {
  answer: string;
  question?: string;
  kb: string;
  requireVat?: boolean;
  suppressedFacts?: string[];
}
export type BundleGuardVerdict =
  | { ok: true; answer: string }
  | { ok: false; missing: string[]; message: string };

const MONEY_RE = /(A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP|PKR|Rs\.?)\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{1,2}|\d+)/gi;
const MONTH_RE = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';

function moneyAmounts(text: string): { currency: string; value: number }[] {
  return [...String(text || '').matchAll(MONEY_RE)].map((m) => ({
    currency: m[1],
    value: Number(m[2].replace(/,/g, '')),
  }));
}
/** VAT/GST/tax polarity stated in a text: true=included, false=plus/excluded, null=unstated. */
function vatPolarity(text: string): boolean | null {
  const s = String(text || '').toLowerCase();
  if (/(including|incl\.?|inclusive of|with)\s+(vat|gst|tax)\b|(vat|gst|tax)\s+(is\s+)?included|prices?\s+include\s+(vat|gst|tax)/.test(s)) return true;
  if (/(plus|excluding|excl\.?|exclusive of|before)\s+(vat|gst|tax)\b|(vat|gst|tax)\s+(is\s+)?(added|excluded|on top)|prices?\s+exclude\s+(vat|gst|tax)/.test(s)) return false;
  return null;
}
function saleDateIn(text: string): string | null {
  const m = String(text || '').match(
    new RegExp(`\\b(?:sale|offer|discount|promo)[^.?!]{0,40}?\\b(\\d{1,2})\\s+(${MONTH_RE})\\b|\\b(?:sale|offer|discount|promo)[^.?!]{0,40}?\\b(${MONTH_RE})\\s+(\\d{1,2})\\b`, 'i'),
  );
  if (!m) return null;
  const day = m[1] || m[4];
  const month = (m[2] || m[3] || '').slice(0, 3).toLowerCase();
  return day && month ? `${Number(day)} ${month}` : null;
}
function dateProvenInKb(date: string, kb: string): boolean {
  const [day, month] = date.split(' ');
  const s = String(kb || '').toLowerCase();
  const monthNum = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    .indexOf(month) + 1;
  const iso = monthNum > 0
    ? new RegExp(`\\b\\d{4}-${String(monthNum).padStart(2, '0')}-${String(Number(day)).padStart(2, '0')}\\b`)
    : null;
  return new RegExp(`\\b${day}\\s+${month}`).test(s)
    || new RegExp(`\\b${month}[a-z]*\\s+${day}\\b`).test(s)
    || (iso !== null && iso.test(s));
}

export function guardBundleAnswer(input: BundleGuardInput): BundleGuardVerdict {
  const answer = String(input.answer || '');
  const amounts = moneyAmounts(answer);
  const kb = String(input.kb || '');
  const question = String(input.question || '');
  const suppressed = new Set(input.suppressedFacts || []);
  // A sale date asserted on its own is still a bundle part: an
  // unproven/stale date never ships, money quoted or not.
  const saleOnly = saleDateIn(answer);
  if (!amounts.length) {
    if (saleOnly && (!dateProvenInKb(saleOnly, kb) || suppressed.has('sale date'))) {
      return {
        ok: false, missing: ['sale date'],
        message: "I can't confirm the full price yet (sale date not verified), so I won't quote a partial total. The team can confirm it for you.",
      };
    }
    return { ok: true, answer }; // no quote, no bundle
  }

  // Price: numeric grounding of the amount itself is already owned
  // by the exact path + verifyNumericClaims (derived savings/totals
  // are legitimate unlisted amounts); the bundle gate suppresses
  // the price part only while a scan/upload fact change has it
  // suppressed pending owner approval.
  const priceProven = !suppressed.has('price');

  // VAT: in the bundle when asserted, asked, or tenant-required.
  const answerVat = vatPolarity(answer);
  const kbVat = vatPolarity(kb);
  const vatAsked = /\b(vat|gst|tax)\b/i.test(question);
  const vatInBundle = answerVat !== null || vatAsked || input.requireVat === true;
  const vatProven = !vatInBundle
    || (answerVat !== null && kbVat !== null && answerVat === kbVat && !suppressed.has('vat'));

  // Sale date: in the bundle when the answer asserts one.
  const sale = saleDateIn(answer);
  const saleProven = sale === null
    || (dateProvenInKb(sale, kb) && !suppressed.has('sale date'));

  // Condition: billed annually/monthly asserted in the answer must
  // be a condition the tenant knowledge itself states.
  const conditionMatch = answer.match(/\b(billed annually|annual billing|billed yearly|billed monthly|monthly billing)\b/i);
  const condition = conditionMatch ? conditionMatch[1].toLowerCase() : null;
  const conditionProven = condition === null
    || ((/annual|yearly/.test(condition)
      ? /\b(annual|annually|yearly|per year|\/year)\b/i.test(kb)
      : /\b(monthly|per month|\/month)\b/i.test(kb))
      && !suppressed.has('condition'));

  const verdict = proveBundle({
    productId: 'live-answer',
    priceCents: Math.round(amounts[0].value * 100),
    currency: amounts[0].currency,
    // Not-in-bundle parts are passed as proven/unstated so
    // proveBundle judges exactly the asserted bundle.
    vatIncluded: vatInBundle ? answerVat : true,
    saleEndsAt: sale,
    condition,
    proven: {
      price: priceProven,
      vat: vatProven,
      saleDate: saleProven,
      condition: conditionProven,
    },
  });
  if (verdict.ok) return { ok: true, answer };
  return { ok: false, missing: verdict.missing, message: verdict.message };
}

/** Golden eval criticality (#20): a wrong-product price IS a wrong
 *  price for the customer. Any price mismatch = critical failure. */
export type GoldenSeverity = 'critical' | 'major' | 'minor';
export function goldenSeverity(kind: string): GoldenSeverity {
  if (/price|total|wrong-product|invented|leak|sale-date/.test(kind)) return 'critical';
  if (/decline|unavailable|policy|booking/.test(kind)) return 'major';
  return 'minor';
}
/** Rule of three: 0 failures in n critical cases => true rate could
 *  still be up to ~3/n. Report it, never claim zero. */
export function criticalUpperBound(n: number): number {
  return n > 0 ? Math.min(1, 3 / n) : 1;
}

export const PILOT = {
  cohort: 'commerce-first', markets: ['UK', 'Ireland'], language: 'en',
  languagesClaim: 26, arabicRomanUrdu: 'in-product, beta, out of pilot claim',
  appointment: 'in product per-vertical, out of pilot cohort',
} as const;
