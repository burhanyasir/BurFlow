// Answer core (Claude plan sections A+B, 2026-12-30).
//
// One typed place for the exactness-critical answer primitives the
// facet chain kept re-deriving in floats and phrase patches:
//   1. pack rows + cheapest-exact-combination quote in integer cents
//      (quote only what checkout charges: a qty-3 ask with a listed
//      2-pack + single is pack+single, never unit x qty, and never an
//      invented exact-qty pack that is not listed);
//   2. number-check verifier primitives (a derived total is grounded
//      only when its equation operands are listed, not when any two
//      unrelated KB numbers happen to sum to it);
//   3. intent+product classification before facet matching;
//   4. decline logging + clarify/template before a canned decline;
//   6. annual plan row (monthly + annual + caveat on ONE record, the
//      renderer prints the caveat from the record, never appends a
//      contradictory "not listed" beside a listed annual price);
//   8. greeting route (salam/AoA/hi...) with no KB retrieval;
//   9. answer cache key (tenant + KB version/hash + locale +
//      normalized question);
//  10. Roman Urdu query rewrite + reciprocal-rank fusion for dual
//      (original + rewritten) retrieval;
//  11. session slots (last product / quantity / locale) so follow-ups
//      resolve against state instead of re-binding from scratch;
//  15. verifier measurement (false-block / false-pass counts).
//
// Pure functions, no I/O except the decline log sink (injectable).

// ─── 1. Money in cents + pack quote ──────────────────────────────

export interface PackRow {
  /** Units this row delivers (1 = single). */
  size: number;
  priceCents: number;
  currency: string;
  label: string;
}

export interface Quote {
  qty: number;
  totalCents: number;
  currency: string;
  /** Rows used, largest first. */
  parts: PackRow[];
  /** "A$99.95 + A$59.95 = A$159.90" — the equation a verifier accepts. */
  equation: string;
  totalText: string;
}

/** Parse a money string to integer cents; null for ranges/multi. */
export function moneyToCents(price: string | null | undefined): number | null {
  if (!price) return null;
  const amounts = [...String(price).matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{1,2}|\d+)/g)];
  if (amounts.length !== 1) return null;
  const n = Number(amounts[0][1].replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function formatCents(currency: string, cents: number): string {
  return `${currency}${(cents / 100).toFixed(2)}`;
}

/**
 * Cheapest EXACT combination of listed rows for `qty` units, in
 * cents. Rows are the tenant's listed forms only (single, 2-pack
 * variant, titled pack card...). Returns null when no exact
 * combination exists (e.g. pack-only product, qty not divisible) —
 * the caller words the ceil/pack-only case honestly instead of this
 * function inventing a single or an exact-qty pack.
 * Tie-break: fewer rows, then larger rows first (deterministic).
 */
export function quoteCheapest(rows: PackRow[], qty: number): Quote | null {
  if (!Number.isInteger(qty) || qty < 1 || qty > 100) return null;
  const usable = rows.filter((r) => r.size >= 1 && r.size <= qty
    && Number.isInteger(r.priceCents) && r.priceCents >= 0);
  if (!usable.length) return null;
  const currency = usable[0].currency;
  const sameCurrency = usable.filter((r) => r.currency === currency);
  // Cheapest row per size (duplicate records: canonical winner is the
  // caller's job; here a pricier duplicate of the same size can never
  // be the cheapest quote).
  const bySize = new Map<number, PackRow>();
  for (const r of sameCurrency) {
    const cur = bySize.get(r.size);
    if (!cur || r.priceCents < cur.priceCents) bySize.set(r.size, r);
  }
  const forms = [...bySize.values()].sort((a, b) => b.size - a.size);
  const best: Array<{ cost: number; parts: PackRow[] } | null> =
    Array.from({ length: qty + 1 }, () => null);
  best[0] = { cost: 0, parts: [] };
  for (let n = 1; n <= qty; n++) {
    for (const f of forms) {
      const prev = best[n - f.size];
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
  const parts = [...combo.parts].sort((a, b) => b.size - a.size);
  const totalText = formatCents(currency, combo.cost);
  const grouped = new Map<number, { row: PackRow; count: number }>();
  for (const p of parts) {
    const g = grouped.get(p.size) || { row: p, count: 0 };
    g.count++;
    grouped.set(p.size, g);
  }
  const groups = [...grouped.values()].sort((a, b) => b.row.size - a.row.size);
  const equation = parts.length === 1
    ? totalText
    : groups.length === 1 && groups[0].count > 1
      ? `${groups[0].count} × ${formatCents(currency, groups[0].row.priceCents)} = ${totalText}`
      : `${parts.map((p) => formatCents(currency, p.priceCents)).join(' + ')} = ${totalText}`;
  return { qty, totalCents: combo.cost, currency, parts, equation, totalText };
}

// ─── 2/15. Number-check verifier ─────────────────────────────────

export function numbersInText(text: string): number[] {
  const out: number[] = [];
  for (const m of String(text || '').matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+/g)) {
    const n = Number(m[0].replace(/,/g, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/**
 * A derived amount is grounded ONLY when the reply shows its
 * equation and every operand is itself listed (KB or visitor), or
 * the amount equals a code-computed quote total. The old rule (any
 * sum/difference/product of any two KB numbers) let an invented
 * bundle total pass because two unrelated rows summed to it, and
 * let unit x qty pass beside a cheaper listed pack.
 */
export function derivedAmountGrounded(
  amount: number,
  reply: string,
  listedNumbers: Set<number>,
  quoteTotalsCents: number[] = [],
  sentence = '',
): boolean {
  if (quoteTotalsCents.some((c) => Math.abs(c / 100 - amount) < 0.005)) return true;
  // Calendar arithmetic on a listed amount (29 x 12 = 348 yearly at
  // the monthly rate; 470 / 12 monthly equivalent) is not a tenant
  // fact invention.
  for (const x of listedNumbers) {
    if (Math.abs(x * 12 - amount) < 0.011 || Math.abs(x / 12 - amount) < 0.011) return true;
  }
  // Sentence-scoped derivation: sum/difference of listed (or
  // calendar-derived) operands where the sentence itself states at
  // least one operand ("$278/year, saving $70 against $348" states
  // 278 and 348). An invented total whose operands appear nowhere
  // in the sentence ("bundle is A$159.90") stays blocked.
  if (sentence) {
    const inSentence = new Set(numbersInText(sentence));
    const operandPool = new Set<number>(listedNumbers);
    for (const x of listedNumbers) { operandPool.add(Math.round(x * 12 * 100) / 100); }
    for (const x of operandPool) {
      for (const y of operandPool) {
        if (Math.abs(x + y - amount) < 0.011 || Math.abs(Math.abs(x - y) - amount) < 0.011) {
          if (inSentence.has(x) || inSentence.has(y)) return true;
        }
      }
    }
  }
  // Equations in the reply: "99.95 + 59.95 = 159.90", "3 × 59.95 = 179.85",
  // "470 - 278 = 192", "29 × 12 = 348" (12 = calendar constant).
  const eqRe = /([\d,]+(?:\.\d+)?)\s*([+\-×x*\/])\s*([\d,]+(?:\.\d+)?)\s*=\s*(?:A\$|US\$|NZ\$|CA\$|\$|€|£)?\s*([\d,]+(?:\.\d+)?)/g;
  for (const m of String(reply || '').matchAll(eqRe)) {
    const a = Number(m[1].replace(/,/g, ''));
    const b = Number(m[3].replace(/,/g, ''));
    const result = Number(m[4].replace(/,/g, ''));
    if (Math.abs(result - amount) > 0.005) continue;
    const computed = m[2] === '+' ? a + b
      : m[2] === '-' ? Math.abs(a - b)
        : m[2] === '/' ? (b === 0 ? NaN : a / b)
          : a * b;
    if (Math.abs(computed - amount) > 0.011) continue;
    const operandListed = (x: number) => listedNumbers.has(x) || x === 12 || x === 100;
    if (operandListed(a) && operandListed(b)) return true;
  }
  // Multi-operand sum: "99.95 + 99.95 + 59.95 = 259.85".
  const sumRe = /((?:[\d,]+(?:\.\d+)?\s*\+\s*){2,}[\d,]+(?:\.\d+)?)\s*=\s*(?:A\$|US\$|NZ\$|CA\$|\$|€|£)?\s*([\d,]+(?:\.\d+)?)/g;
  for (const m of String(reply || '').matchAll(sumRe)) {
    const result = Number(m[2].replace(/,/g, ''));
    if (Math.abs(result - amount) > 0.005) continue;
    const operands = m[1].split('+').map((s) => Number(s.trim().replace(/,/g, '')));
    if (operands.every((x) => listedNumbers.has(x))
      && Math.abs(operands.reduce((s, x) => s + x, 0) - amount) < 0.011) return true;
  }
  return false;
}

export interface VerifierCase {
  reply: string;
  kb: string;
  visitorMessage?: string;
  /** Expected: true = reply should ship, false = should be blocked. */
  shouldPass: boolean;
  label?: string;
}

export interface VerifierMeasurement {
  total: number;
  falseBlock: number;
  falsePass: number;
  correct: number;
  failures: Array<{ label: string; kind: 'false-block' | 'false-pass'; unverified: string[] }>;
}

/** Measure a verifier function against labelled cases (problem 15). */
export function measureVerifier(
  verify: (reply: string, kb: string, visitorMessage?: string) =>
    { ok: boolean; unverified: string[] },
  cases: VerifierCase[],
): VerifierMeasurement {
  const out: VerifierMeasurement = { total: cases.length, falseBlock: 0, falsePass: 0, correct: 0, failures: [] };
  for (const c of cases) {
    const r = verify(c.reply, c.kb, c.visitorMessage || '');
    if (r.ok === c.shouldPass) out.correct++;
    else if (c.shouldPass) {
      out.falseBlock++;
      out.failures.push({ label: c.label || c.reply.slice(0, 60), kind: 'false-block', unverified: r.unverified });
    } else {
      out.falsePass++;
      out.failures.push({ label: c.label || c.reply.slice(0, 60), kind: 'false-pass', unverified: r.unverified });
    }
  }
  return out;
}

// ─── 3. Intent + product first ───────────────────────────────────

export type AnswerIntent =
  | 'greeting' | 'quantity-total' | 'price' | 'plan-pricing'
  | 'policy-date' | 'shipping' | 'returns' | 'features' | 'how-it-works'
  | 'booking' | 'general';

export interface IntentDecision {
  intent: AnswerIntent;
  /** Product words the visitor named (lowercase), empty if none. */
  productTerms: string[];
  quantity: number | null;
}

const QTY_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5,
  panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};

export function parseQuantityWord(message: string): number | null {
  const m = ` ${String(message || '').toLowerCase()} `;
  const digit = m.match(/\b(\d{1,2})\b/);
  if (digit) {
    const n = parseInt(digit[1], 10);
    if (n >= 1 && n <= 100) return n;
  }
  for (const [word, n] of Object.entries(QTY_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(m)) return n;
  }
  return null;
}

const INTENT_STOP = new Set([
  'how', 'much', 'what', 'price', 'cost', 'the', 'for', 'and', 'please',
  'total', 'kitna', 'kitne', 'kitni', 'hoga', 'hogi', 'hai', 'ka', 'ki',
  'ke', 'pack', 'single', 'is', 'are', 'does', 'do', 'you', 'your',
]);

/**
 * Classify intent + named product BEFORE any facet pattern runs, so
 * a facet word inside a differently-intended question ("features
 * included?", "how does it work?") cannot hijack the turn. Facet
 * composers receive this decision and only fire on their own intent.
 */
export function classifyIntent(message: string): IntentDecision {
  const raw = String(message || '').trim();
  const m = ` ${raw.toLowerCase().replace(/\s+/g, ' ')} `;
  const quantity = parseQuantityWord(raw);
  const productTerms = [...new Set(m.replace(/[^a-z ]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3 && !INTENT_STOP.has(w)
      && !(w in QTY_WORDS) && !/^\d+$/.test(w)))];

  if (greetingReply(raw)) return { intent: 'greeting', productTerms: [], quantity: null };
  if (/\b(book|schedule|reserve|appointment|demo)\b/.test(m)
    && /\b(book|schedule|reserve|chahiye|karna|karo|want|like)\b/.test(m)
    && !/\b(how|kaise|kese)\b[^.?!]{0,20}\b(work|works|hota|hoti)\b/.test(m)) {
    return { intent: 'booking', productTerms, quantity };
  }
  if (quantity !== null && quantity >= 2
    && /\b(total|kitna|kitne|kitni|price|cost|hoga|hogi|pack|how much|qeemat|keemat)\b/.test(m)) {
    return { intent: 'quantity-total', productTerms, quantity };
  }
  if (quantity !== null && quantity >= 2 && productTerms.length > 0
    && raw.replace(/[^a-z0-9 ]/gi, '').trim().split(/\s+/).length <= 4) {
    // Bare "3 vests?" / "teen vest?" — a quantity ask with the price
    // word omitted; never a general/LLM turn.
    return { intent: 'quantity-total', productTerms, quantity };
  }
  if (/\b(annual|annually|yearly|salana|monthly|per month|pricing plans?|plan prices?)\b/.test(m)
    && /\b(plan|price|pricing|cost|kitna|kitni|bachat|saving|annual|yearly|monthly|salana)\b/.test(m)) {
    return { intent: 'plan-pricing', productTerms, quantity };
  }
  if (/\b(sale|offer|discount|promo)\b[^.?!]{0,40}\b(end|ends|ending|expire|expiry|khatam|last date|till|until|kab tak)\b/.test(m)
    || /\b(kab|when)\b[^.?!]{0,30}\b(khatam|end|expire)\b/.test(m)) {
    return { intent: 'policy-date', productTerms, quantity };
  }
  if (/\b(features?|included|include|kya kya milta|kya milta)\b/.test(m)
    && !/\b(price|cost|kitna|qeemat)\b/.test(m)) {
    return { intent: 'features', productTerms, quantity };
  }
  if (/\b(how does|how do|how it works?|kaise kaam|kese kaam|kaam kaise)\b/.test(m)) {
    return { intent: 'how-it-works', productTerms, quantity };
  }
  if (/\b(shipping|delivery|dispatch|deliver|bhejte|pohnchega|milega)\b/.test(m)
    && !/\b(price|cost|kitna|charges?)\b[^.?!]{0,20}\b(shipping|delivery)\b/.test(m)) {
    return { intent: 'shipping', productTerms, quantity };
  }
  if (/\b(return|refund|exchange|wapis|wapsi|galat size|wrong size)\b/.test(m)) {
    return { intent: 'returns', productTerms, quantity };
  }
  if (/\b(how much|price|cost|qeemat|keemat|rate|kitna|kitni|kitne)\b/.test(m)) {
    return { intent: 'price', productTerms, quantity };
  }
  return { intent: 'general', productTerms, quantity };
}

// ─── 4. Decline logging + clarify/template first ─────────────────

export interface DeclineEvent {
  tenantId: string;
  intent: AnswerIntent;
  /** Short reason code, never visitor PII beyond the question shape. */
  reason: string;
  at: number;
}

const declineLog: DeclineEvent[] = [];
const DECLINE_LOG_MAX = 500;
let declineSink: ((e: DeclineEvent) => void) | null = null;

export function setDeclineSink(sink: ((e: DeclineEvent) => void) | null): void {
  declineSink = sink;
}

export function logDecline(e: Omit<DeclineEvent, 'at'>): DeclineEvent {
  const event = { ...e, at: Date.now() };
  declineLog.push(event);
  if (declineLog.length > DECLINE_LOG_MAX) declineLog.shift();
  try { declineSink?.(event); } catch { /* logging never breaks a turn */ }
  return event;
}

export function declineLogSnapshot(): DeclineEvent[] {
  return [...declineLog];
}

export function declineLogClear(): void {
  declineLog.length = 0;
}

/**
 * Before a canned decline: if the visitor named a product/topic the
 * tenant lists, ask a clarifying question naming the real options;
 * else a template that names what CAN be answered. A bare canned
 * decline is the last resort, and every use is logged.
 */
export function clarifyBeforeDecline(opts: {
  message: string;
  listedOptions: string[];
  language?: string;
}): string | null {
  const options = [...new Set(opts.listedOptions.filter(Boolean))].slice(0, 4);
  if (!options.length) return null;
  const ru = opts.language === 'roman-urdu';
  const list = options.join(', ');
  return ru
    ? `Is baray mein exact tafseel yahan listed nahi hai, lekin ye options listed hain: ${list}. Aap in mein se kis ke baray mein janna chahenge, ya team se confirm kar dun?`
    : `I don't have that exact detail listed here, but these are listed: ${list}. Which one would you like to know about, or shall I check with the team?`;
}

// ─── 6. Annual plan row + renderer ───────────────────────────────

export interface AnnualPlanRow {
  name: string;
  monthlyCents: number;
  /** Listed annual price in cents, null when not listed. */
  annualCents: number | null;
  /** Caveat AS LISTED (e.g. "billed annually"), null when none. */
  caveat: string | null;
}

/**
 * Render one plan row. The caveat comes from the record; when an
 * annual price IS listed the renderer never appends a contradictory
 * "annual not listed / confirm with the team" line, and when it is
 * NOT listed it says so beside the monthly-rate arithmetic only.
 */
export function renderAnnualPlanRow(row: AnnualPlanRow, language = 'en'): string {
  const ru = language === 'roman-urdu';
  const monthly = formatCents('$', row.monthlyCents).replace(/\.00$/, '');
  if (row.annualCents !== null && row.monthlyCents > 0) {
    const annual = formatCents('$', row.annualCents).replace(/\.00$/, '');
    const savingCents = row.monthlyCents * 12 - row.annualCents;
    const saving = formatCents('$', savingCents).replace(/\.00$/, '');
    const caveat = row.caveat ? ` (${row.caveat})` : '';
    return ru
      ? `${row.name} plan: monthly ${monthly}/month, annual ${annual}/year${caveat} — saal ki saving ${saving} hogi.`
      : `${row.name} plan: ${monthly}/month monthly, ${annual}/year annual${caveat} — an annual saving of ${saving} a year.`;
  }
  const yearAtMonthly = formatCents('$', row.monthlyCents * 12).replace(/\.00$/, '');
  return ru
    ? `${row.name} plan ki annual price yahan listed nahi hai, is liye main discount invent nahi karunga. Listed price ${monthly}/month hai, yani monthly rate par 12 mahine ${yearAtMonthly} bante hain.`
    : `An annual price for the ${row.name} plan is not listed here, so I won't invent a discount. The listed price is ${monthly}/month, which is ${yearAtMonthly} over 12 months at the monthly rate.`;
}

// ─── 8. Greeting route (no KB) ───────────────────────────────────

const SALAM_RE = /^(?:assalam(?:u| o)?\s?alaikum|asalam o alaikum|sala+a*m|aoa|walaikum assalam|wa alaikum assalam)(?:\s+(?:bhai|bro|yaar|yar|ji|janab))?[\s.!?]*$/i;
const GREETING_RE = /^(?:hi+|hello+|hey+|howdy|hiya|heya|hallo|hola|good (?:morning|afternoon|evening|day)|yo+|sup|wassup|what'?s up|namaste|adaab|adab)(?:\s+(?:there|bhai|bro|yaar|yar|ji|team|everyone|all))?[\s.!?]*$/i;
const GREETING_HAAL_RE = /^(?:assalam(?:u| o)?\s?alaikum|sala+a*m|aoa|hi+|hello+|hey+)[\s,!.]*(?:kya haal(?: hai)?|kaise ho|kaisay ho|kese ho|how are you|how is it going|umeed hai aap theek honge)?[\s.!?]*$/i;

/**
 * Whole-message greeting -> template reply, no retrieval, no KB.
 * A greeting PLUS a real question returns null (the question owns
 * the turn; the caller may strip the greeting prefix).
 */
export function greetingReply(message: string, companyName?: string): string | null {
  const text = String(message || '').trim();
  if (!text || text.length > 60) return null;
  const about = companyName ? ` ${companyName} ke baray mein` : '';
  if (SALAM_RE.test(text) || (GREETING_HAAL_RE.test(text) && /assalam|sala+a*m|aoa/i.test(text))) {
    return `Wa alaikum assalam! Main theek hoon, shukriya. Aap sunayein,${about} kya janna chahenge?`;
  }
  if (GREETING_RE.test(text) || GREETING_HAAL_RE.test(text)) {
    return companyName
      ? `Hi! Welcome to ${companyName}. How can I help you today?`
      : 'Hi! How can I help you today?';
  }
  return null;
}

export function isGreetingOnly(message: string): boolean {
  return greetingReply(message) !== null;
}

// ─── 9. Consistency: cache key ───────────────────────────────────

export function normalizeQuestion(message: string): string {
  return String(message || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[?!.,;:'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashText(text: string): string {
  // FNV-1a 32-bit, hex — stronger spread than the old djb2 base36.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

/**
 * Answer cache key: tenant + KB version (or KB content hash when no
 * version is supplied) + locale + normalized question. A cached
 * reply can never cross tenants, survive a KB change, or serve the
 * wrong language; punctuation/case variants share one entry.
 */
export function answerCacheKey(opts: {
  tenantId: string;
  kbVersion?: string;
  kbContent?: string;
  locale?: string;
  question: string;
  /** Session context fingerprint for follow-up turns; omit = stateless. */
  contextKey?: string;
}): string {
  const kbPart = opts.kbVersion
    ? `v:${opts.kbVersion}`
    : `h:${hashText(opts.kbContent || '')}`;
  return [
    opts.tenantId,
    kbPart,
    (opts.locale || 'en').toLowerCase(),
    normalizeQuestion(opts.question),
    opts.contextKey || '',
  ].join('|');
}

// ─── 10. Roman Urdu rewrite + RRF ────────────────────────────────

/** Roman Urdu -> English search terms (retrieval rewrite, not reply). */
const RU_REWRITE: Record<string, string> = {
  qeemat: 'price', keemat: 'price', kitna: 'how much price', kitne: 'how many price',
  kitni: 'how much price', paisa: 'price money', paise: 'price money',
  wapis: 'return refund', wapsi: 'return refund', galat: 'wrong',
  size: 'size', bhejte: 'shipping delivery dispatch', bhej: 'shipping delivery',
  milega: 'delivery shipping', milegi: 'delivery shipping',
  pohnchega: 'delivery shipping', ayega: 'delivery', aayega: 'delivery',
  din: 'days', dino: 'days', ghante: 'hours', haftay: 'weeks', mahine: 'months',
  saal: 'year annual', salana: 'annual yearly', bachat: 'saving discount',
  sasta: 'cheap cheapest price', mehnga: 'expensive price',
  khula: 'open hours', khulti: 'open hours', band: 'closed hours',
  kab: 'when date', khatam: 'ends expiry date', sale: 'sale discount offer',
  kutta: 'dog', kutte: 'dog', billi: 'cat', garmi: 'heat hot summer cooling',
  thanda: 'cool cooling', garam: 'hot warm', pani: 'water',
  khana: 'food menu', dawa: 'medicine', dard: 'pain',
  booking: 'booking appointment reserve', book: 'booking appointment',
  chahiye: 'want need', batao: 'tell', bataein: 'tell', dikhao: 'show list',
  konsa: 'which', kaunsa: 'which', kahan: 'where location',
  kaise: 'how', kese: 'how', istemal: 'use how to use',
  guarantee: 'guarantee warranty', warranty: 'warranty guarantee',
  muft: 'free', free: 'free shipping', charges: 'charges price fee',
  delivery: 'delivery shipping dispatch', shipping: 'shipping delivery',
  total: 'total price', hoga: 'price total', hogi: 'price total',
  lun: 'buy order', loon: 'buy order', lena: 'buy order',
  dost: 'friend', doston: 'friends', log: 'people', logon: 'people',
  features: 'features included', shamil: 'included features',
  kaam: 'work how it works', karega: 'work', karta: 'work',
  dashboard: 'dashboard analytics visitor', leads: 'leads capture',
  plan: 'plan pricing', plans: 'plans pricing', rates: 'price pricing',
};

export function isRomanUrdu(message: string): boolean {
  const words = String(message || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/);
  const ruWords = new Set(['hai', 'hain', 'kya', 'ka', 'ki', 'ke', 'mein', 'aur',
    'nahi', 'chahiye', 'batao', 'kitna', 'kitne', 'kitni', 'hoga', 'hogi', 'kaise',
    'kese', 'qeemat', 'keemat', 'wapis', 'kab', 'kahan', 'konsa', 'kaunsa', 'lun',
    'bhi', 'to', 'se', 'par', 'wala', 'wali', 'mera', 'meri', 'aap', 'yeh', 'ye']);
  return words.filter((w) => ruWords.has(w)).length >= 2
    || words.some((w) => w in RU_REWRITE && ruWords.has(w));
}

/**
 * Rewrite a Roman Urdu query into English search terms, keeping the
 * visitor's own product words. Returns null when no rewrite applies
 * (pure English query — single search is enough).
 */
export function romanUrduRewrite(message: string): string | null {
  const words = String(message || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const out: string[] = [];
  let rewrote = false;
  for (const w of words) {
    if (RU_REWRITE[w]) {
      out.push(...RU_REWRITE[w].split(' '));
      rewrote = true;
    } else if (!/^(hai|hain|kya|ka|ki|ke|mein|aur|nahi|bhi|to|se|par|mera|meri|aap|yeh|ye|wala|wali|bhai|yr|yar|yaar)$/.test(w)) {
      out.push(w);
    }
  }
  if (!rewrote) return null;
  const query = [...new Set(out)].join(' ').trim();
  return query && query !== words.join(' ') ? query : null;
}

/** Reciprocal-rank fusion of ranked id lists (dual-search merge). */
export function rrfFuse<T>(rankings: T[][], k = 60, keyOf: (item: T) => string = (x) => String(x)): T[] {
  const score = new Map<string, { item: T; score: number; first: number }>();
  let order = 0;
  for (const ranking of rankings) {
    ranking.forEach((item, idx) => {
      const key = keyOf(item);
      const cur = score.get(key);
      const add = 1 / (k + idx + 1);
      if (cur) cur.score += add;
      else score.set(key, { item, score: add, first: order++ });
    });
  }
  return [...score.values()]
    .sort((a, b) => b.score - a.score || a.first - b.first)
    .map((x) => x.item);
}

// ─── 11. Session state ───────────────────────────────────────────

export interface SessionSlots {
  /** Last product the visitor named, lowercase terms. */
  productTerms: string[];
  quantity: number | null;
  locale: string | null;
  lastIntent: AnswerIntent | null;
}

export function emptySessionSlots(): SessionSlots {
  return { productTerms: [], quantity: null, locale: null, lastIntent: null };
}

/** Fold one visitor turn into the session slots (pure). */
export function updateSessionSlots(
  slots: SessionSlots,
  message: string,
  locale?: string,
): SessionSlots {
  const decision = classifyIntent(message);
  return {
    productTerms: decision.productTerms.length ? decision.productTerms : slots.productTerms,
    quantity: decision.quantity ?? slots.quantity,
    locale: locale || slots.locale,
    lastIntent: decision.intent === 'greeting' ? slots.lastIntent : decision.intent,
  };
}

/** Derive slots from stored history turns (oldest first). */
export function sessionSlotsFromHistory(
  turns: Array<{ message?: string }>,
  locale?: string,
): SessionSlots {
  let slots = emptySessionSlots();
  for (const t of turns || []) {
    if (t.message) slots = updateSessionSlots(slots, t.message, locale);
  }
  return slots;
}

const FOLLOW_UP_RE = /^\s*(aur|and|plus|us ka|uska|is ka|iska|yeh wala|ye wala|wo wala|same|wahi|phir|to phir|then|what about)\b/i;

/**
 * Resolve a follow-up ("aur 3 ka total?", "us ka price?") against
 * session slots: returns the effective query with the remembered
 * product terms appended, or null when the turn stands alone.
 */
export function resolveFollowUp(message: string, slots: SessionSlots): string | null {
  const text = String(message || '').trim();
  if (!text || !slots.productTerms.length) return null;
  const decision = classifyIntent(text);
  const pronounOnly = /\b(us|is|yeh|ye|wo|it|that|this)\b/i.test(text)
    && decision.productTerms.length === 0;
  if (!FOLLOW_UP_RE.test(text) && !pronounOnly) return null;
  if (decision.productTerms.some((t) => slots.productTerms.includes(t))) return null;
  return `${text} ${slots.productTerms.join(' ')}`;
}

/** Cache context fingerprint: follow-ups never share a stateless entry. */
export function sessionContextKey(slots: SessionSlots): string {
  if (!slots.productTerms.length && slots.quantity === null) return '';
  return hashText(`${slots.productTerms.join(' ')}|${slots.quantity ?? ''}|${slots.lastIntent ?? ''}`);
}
