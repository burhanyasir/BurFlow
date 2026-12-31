// LLM-first route (2026-12-27, Burhan delegated route decision).
//
// Why: the deterministic facet chain hijacks general questions into
// whichever facet pattern matches a word first (features-included ->
// price-inclusion, how-does-it-work -> effectiveness, 3-vest total ->
// bundle dump, annual answer + contradictory caveat). Each ship fixes
// one shape and the next wording breaks in a new shape. General
// questions now go to the LLM with the tenant's own retrieved
// knowledge; deterministic code keeps only exactness-critical turns
// (price/total/pack maths, plan pricing, policy dates, booking/lead
// capture, safety intercepts which run before this route).
//
// Safety rails, in order:
//  1. Feature flag BURFLOW_LLM_FIRST (default ON since Burhan order
//     2026-12-27 "flag ON karke test karo") — old route is the
//     rollback: set BURFLOW_LLM_FIRST=off to disable.
//  2. Context is tenant-scoped retrieval only, tool-page records
//     filtered, size-bounded, typed price/policy lines first.
//  3. Strict numeric verifier: every money amount, percent, date and
//     unit-bound number in the reply must exist in the tenant KB (or
//     the visitor's own message, or be a sum/difference/product of two
//     KB numbers). Unverified sentence is stripped; if nothing
//     substantive remains the turn falls through to the deterministic
//     chain. Invented numbers never ship.
//  4. LLM failure/timeout/decline falls through to the deterministic
//     chain — unavailable is never the terminal reply.
//  5. Tenant-scoped answer cache (tenant + message + KB hash), so a
//     cached reply can never cross tenants or survive a KB change.

import {
  answerCacheKey, classifyIntent, derivedAmountGrounded, greetingReply,
  normalizeQuestion,
} from './answer-core';
import { guardrailCandidate } from './guardrails';
import { safetyRefusalCandidate } from './safety-refusal-intercept';

export function llmFirstEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.BURFLOW_LLM_FIRST || '').trim();
  if (!v) return true; // default ON (Burhan 2026-12-27); explicit off rolls back
  return /^(1|true|yes|on)$/i.test(v);
}

export type ExactRouteReason =
  | 'greeting'
  | 'quantity-total'
  | 'price'
  | 'plan-pricing'
  | 'policy-date'
  | 'capture-flow'
  | 'guardrail'
  | 'safety';

export interface RouteDecision {
  route: 'llm' | 'exact';
  reason?: ExactRouteReason;
}

const NUM_WORD = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|do|teen|char|paanch|panch|chhe|saat|aath|nau|das)';

/**
 * Exactness classifier. Deliberately narrow: only turns where a
 * deterministic typed record is strictly safer than a model answer.
 * Everything else is a general question for the LLM.
 */
export function classifyRoute(rawMessage: string): RouteDecision {
  const m = ` ${String(rawMessage || '').toLowerCase().replace(/\s+/g, ' ')} `;

  // Greetings (salam/AoA/hi...) never retrieve KB and never reach the
  // model: template route, problem 8.
  if (greetingReply(String(rawMessage || ''))) {
    return { route: 'exact', reason: 'greeting' };
  }
  // Intent+product first (problem 3): a bare quantity ask with the
  // price word omitted ("3 vests?", "teen vest?") is exact quantity
  // maths, and a features/how-it-works intent is general even when a
  // facet word (included/effective) rides along.
  // Guardrail shapes (invented discount/code/price maths, out-of-
  // scope tasks) never reach the model: the brain's explicit
  // guardrail intercept refuses them in the visitor's language.
  // Candidate check is shape-only; a listed offer still answers via
  // the deterministic chain, never via freehand model maths.
  if (guardrailCandidate(String(rawMessage || ''))
    && /\b(?:discount|promo|coupon|code|off|riayat|chhoot|homework|assignment|essay|resume|translate|poem|story)\b/i.test(m)) {
    return { route: 'exact', reason: 'guardrail' };
  }
  // Safety-refusal shapes (medical dose, legal advice, free sample)
  // never reach the model: the brain's typed intercept refuses them
  // with the correct steer (hunt 2253 misparse class).
  if (safetyRefusalCandidate(String(rawMessage || ''))) {
    return { route: 'exact', reason: 'safety' };
  }

  const intent = classifyIntent(String(rawMessage || ''));
  if (intent.intent === 'quantity-total') {
    return { route: 'exact', reason: 'quantity-total' };
  }

  // Safety / emergency wording keeps deterministic intercepts.
  if (/\b(emergency|urgent help|bleeding|unconscious|overheat|heat ?stroke|choking|poison|suicid|self.?harm)\b/.test(m)) {
    return { route: 'exact', reason: 'safety' };
  }

  // Booking / demo / order / lead capture imperatives complete behind
  // the chat deterministically. "How does booking work?" is a general
  // question and stays LLM.
  if (/\b(book|schedule|reserve)\s+(a|an|the|my)\b/.test(m)
    || /\b(i want|i'd like|mujhe|chahiye)\b[^.?!]{0,40}\b(book|appointment|appoinment|demo|order)\b/.test(m)
    || /\b(appointment|appoinment|demo|booking)\s+(book|chahiye|karna|karo|kar do)\b/.test(m)
    || /\border\s+(karna|karo|kar do|now|place)\b/.test(m)
    || /\b(place|confirm)\s+(an?\s+)?order\b/.test(m)
    // Live 2026-12-30: buy/appointment-typo/human imperatives routed
    // LLM and bypassed deterministic order/booking/handoff (bundle
    // price, sizing nonsense, decline+cards, incomplete handoff).
    || /\b(buy|purchase|order|get|grab|take)\s+(it\s+|this\s+|that\s+|one\s+)?for\s+(me|us)\b/.test(m)
    || /^\s*(please\s+)?(buy|purchase|order|get me|grab)\s+(?!for\b|now\b)(?:a\s+|an\s+|the\s+|some\s+)?[a-z]/.test(m.trim())
    || /\b(set|set up|make|arrange|book|schedule)\s+(a\s+|an\s+|the\s+|up\s+an?\s+)?(appointment|appoinment|apointment|appointmnt|appt|demo|booking)\b/.test(m)
    || /\b(talk|speak|connect)\b[^.?!]{0,30}\b(human|person|agent|someone|representative)\b/.test(m)
    || /\bhuman agent\b/.test(m)) {
    return { route: 'exact', reason: 'capture-flow' };
  }

  // Multi-item buy basket ("Mujhe 2 vest aur 1 hammock
  // khareedna hai, order kaise karun?" / "buy 2 vests and a
  // hammock, how do I order?"): cheapest-combo total + listed
  // order links are deterministic; a model freehanded an
  // option-list decline with no total live (2026-12-31).
  if (/\b(khareedna|kharidna|khareed|kharid|buy|buying|purchase|purchasing|order)\b/.test(m)
    && /\b(aur|and|plus)\b|\+/.test(m)
    && new RegExp(`\\b${NUM_WORD}\\b`).test(m)
    && !/\b(track|tracking|order status)\b/.test(m)) {
    return { route: 'exact', reason: 'capture-flow' };
  }

  // Quantity / pack / total maths: typed pack records + cheapest-combo
  // DP own these; a model must never do the arithmetic freehand.
  if (new RegExp(`\\b${NUM_WORD}\\b[^.?!]{0,40}\\b(total|kitna|kitne|price|cost|hoga|hogi|pack)\\b`).test(m)
    || /\b(total|grand total|altogether|combined)\b[^.?!]{0,30}\b(kitna|how much|price|cost)\b/.test(m)
    || /\b(kitna|how much)\b[^.?!]{0,30}\b(total|altogether)\b/.test(m)
    || new RegExp(`\\b${NUM_WORD}[- ]pack\\b`).test(m)) {
    return { route: 'exact', reason: 'quantity-total' };
  }

  // Plan pricing / annual maths: typed plan records, exact savings.
  if (/\b(pricing plans?|plan prices?|annual|annually|yearly|salana|monthly plans?|per month|bachat|saving)\b/.test(m)
    && /\b(plan|price|pricing|cost|kitna|kitni|bachat|saving|annual|yearly|monthly|salana)\b/.test(m)) {
    return { route: 'exact', reason: 'plan-pricing' };
  }

  // Named price asks. English-pilot slang ("what's the damage",
  // "what does that come to") is still a price ask: a model must
  // never freehand it (llm-routing golden, 2026-12-30).
  if (/\b(how much|price|cost|qeemat|keemat|rate)\b/.test(m)
    || /\bwhat'?s the damage\b/.test(m)
    || /\bwhat (does|will|would) (that|it|this) come to\b/.test(m)
    || /\bprice tag\b/.test(m)
    || /\bkitn[aei]\s+(ka|ki|ke|paisa|paise|rupay|dollar)\b/.test(m)
    || /\b(kitna|kitni)\s+(hai|hoga|hogi|lagega)\b/.test(m)) {
    return { route: 'exact', reason: 'price' };
  }

  // Policy dates / deadlines: typed sale/policy record owns the date.
  if (/\b(sale|offer|discount|promo)\b[^.?!]{0,40}\b(end|ends|ending|expire|expiry|khatam|last date|till|until|kab tak)\b/.test(m)
    || /\b(kab|when)\b[^.?!]{0,30}\b(khatam|end|expire)\b/.test(m)
    || /\b(last date|expiry date|deadline)\b/.test(m)) {
    return { route: 'exact', reason: 'policy-date' };
  }

  return { route: 'llm' };
}

// ─── Context bounding ─────────────────────────────────────────────

export const LLM_FIRST_CONTEXT_MAX_CHARS = 12_000;

/**
 * Bound retrieved context for cost/latency. Typed price/policy lines
 * survive first, then the head of the ranked retrieval (already
 * relevance-ordered by the provider).
 */
export function boundContext(knowledge: string, maxChars = LLM_FIRST_CONTEXT_MAX_CHARS): string {
  const kb = String(knowledge || '');
  if (kb.length <= maxChars) return kb;
  const lines = kb.split('\n');
  const typed = lines.filter((l) => /^\s*(price|compare at|policy|shipping|delivery|return|refund|exchange|warranty|sale|offer)\b/i.test(l)
    || /\b(price|aud|usd|eur|gbp)\s*[:$€£]?\s*\d/i.test(l));
  const typedBlock = typed.join('\n').slice(0, Math.floor(maxChars / 3));
  const rest = kb.slice(0, maxChars - typedBlock.length - 2);
  return typedBlock ? `${typedBlock}\n${rest}` : rest;
}

// ─── Strict numeric verifier ──────────────────────────────────────

function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const match of String(text || '').matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+/g)) {
    const n = Number(match[0].replace(/,/g, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

export interface VerifyResult {
  ok: boolean;
  reply: string;
  strippedSentences: number;
  unverified: string[];
}

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';

/**
 * Every money amount, percent, calendar date and unit-bound number in
 * the reply must be grounded in the tenant KB or the visitor's own
 * message (or derived arithmetic of KB numbers). Bare small integers
 * (step/list counts) are allowed. Unverified sentences are stripped;
 * ok=false when nothing substantive remains.
 */
export function verifyNumericClaims(reply: string, kb: string, visitorMessage = ''): VerifyResult {
  const kbNumbers = numbersIn(kb);
  const allowed = new Set([...kbNumbers, ...numbersIn(visitorMessage)]);
  const kbLower = String(kb || '').toLowerCase();
  const unverified: string[] = [];

  // Number-check (problems 2/15): a derived amount grounds only via
  // a shown equation with listed operands, calendar arithmetic, or
  // a sentence-scoped sum/difference stating an operand — never any
  // two unrelated KB numbers summing to an invented total.
  const groundedIn = (n: number, sentence: string): boolean =>
    allowed.has(n)
    || derivedAmountGrounded(n, reply, new Set(kbNumbers), [], sentence);

  const sentences = String(reply || '').split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
  const kept: string[] = [];
  let stripped = 0;

  for (const sentence of sentences) {
    let bad: string | null = null;

    // Money amounts.
    for (const match of sentence.matchAll(/(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP|PKR|Rs\.?)\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+)/gi)) {
      const n = Number(match[1].replace(/,/g, ''));
      if (!groundedIn(n, sentence)) { bad = match[0]; break; }
    }
    // Percents: bound as a percent in the KB, not any KB number
    // that happens to equal it (a 40 in a price is not 40% off).
    if (!bad) {
      for (const match of sentence.matchAll(/(\d+(?:\.\d+)?)\s?%/g)) {
        const n = Number(match[1]);
        const bound = new RegExp(`\\b${n}\\s?%|\\b${n}\\s+percent\\b`).test(kbLower)
          || derivedAmountGrounded(n, reply, new Set(kbNumbers), [], sentence);
        if (!bound) { bad = match[0]; break; }
      }
    }
    // Calendar dates: "31 Dec", "December 31", ISO.
    if (!bad) {
      const dateRe = new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS})\\b|\\b(${MONTHS})\\s+(\\d{1,2})\\b|\\b(\\d{4})-(\\d{2})-(\\d{2})\\b`, 'gi');
      for (const match of sentence.matchAll(dateRe)) {
        const frag = match[0].toLowerCase().replace(/\s+/g, ' ');
        const day = match[1] || match[4] || match[7];
        const month = (match[2] || match[3] || '').slice(0, 3);
        const inKb = kbLower.includes(frag)
          || (month && new RegExp(`\\b${day}\\s+${month}`).test(kbLower))
          || (month && new RegExp(`\\b${month}[a-z]*\\s+${day}\\b`).test(kbLower))
          || kbLower.includes(match[0].toLowerCase());
        if (!inKb) { bad = match[0]; break; }
      }
    }
    // Unit-bound numbers (durations, sizes, weights, counts that a
    // customer acts on).
    if (!bad) {
      for (const match of sentence.matchAll(/(\d+(?:\.\d+)?)\s?(days?|business days?|hours?|hrs?|minutes?|mins?|weeks?|months?|years?|kg|g|cm|mm|inches|inch|litres?|liters?|ml|conversations?|messages?|users?|seats?|team members?|din|ghante|haftay|mahine|saal)\b/gi)) {
        // 12 months is a calendar constant, not a tenant fact.
        if (Number(match[1]) === 12 && /month|mahine/i.test(match[2])) continue;
        // Unit-bound: the number must sit beside that unit in the
        // KB (exact or range endpoint). A bare KB number elsewhere
        // (the 2 in 2-Pack) never grounds "2 days delivery".
        const n = Number(match[1]);
        const unit = match[2].toLowerCase().replace(/s$/, '');
        const unitAlt = unit === 'day' || unit === 'din' ? '(?:business\s+)?days?|din'
          : unit === 'hour' || unit === 'hr' || unit === 'ghante' ? 'hours?|hrs?|ghante'
            : unit === 'month' || unit === 'mahine' ? 'months?|mahine'
              : unit === 'year' || unit === 'saal' ? 'years?|saal'
                : `${unit}s?`;
        const bound = new RegExp(`\\b${n}(?:\\.0+)?\\s*(?:-|–|to)?\\s*(?:\\d+\\s*)?(?:${unitAlt})\\b`).test(kbLower)
          || new RegExp(`\\b\\d+\\s*(?:-|–)\\s*${n}\\s*(?:${unitAlt})\\b`).test(kbLower)
          || numbersIn(visitorMessage).includes(n);
        if (!bound) { bad = match[0]; break; }
      }
    }
    // Bare large/decimal numbers not covered above.
    if (!bad) {
      for (const match of sentence.matchAll(/\d+\.\d+|\d{3,}/g)) {
        const n = Number(match[0]);
        if (!groundedIn(n, sentence)) { bad = match[0]; break; }
      }
    }

    if (bad) {
      stripped++;
      unverified.push(bad);
    } else {
      kept.push(sentence.trim());
    }
  }

  const cleaned = kept.join(' ').trim();
  return {
    ok: cleaned.length >= 40,
    reply: cleaned,
    strippedSentences: stripped,
    unverified,
  };
}

// ─── Tenant-scoped answer cache ───────────────────────────────────

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const answerCache = new Map<string, { reply: string; at: number }>();

export function llmFirstCacheKey(
  tenantId: string,
  message: string,
  kb: string,
  locale = 'en',
  contextKey = '',
): string {
  // Tenant + KB content hash (KB version) + locale + normalized
  // question + session context (problem 9/11).
  return answerCacheKey({
    tenantId, kbContent: kb, locale, question: message, contextKey,
  });
}

export { normalizeQuestion };

export function llmFirstCacheGet(key: string, now = Date.now()): string | null {
  const hit = answerCache.get(key);
  if (!hit) return null;
  if (now - hit.at > CACHE_TTL_MS) {
    answerCache.delete(key);
    return null;
  }
  return hit.reply;
}

export function llmFirstCacheSet(key: string, reply: string, now = Date.now()): void {
  if (answerCache.size >= CACHE_MAX) {
    const oldest = answerCache.keys().next().value;
    if (oldest) answerCache.delete(oldest);
  }
  answerCache.set(key, { reply, at: now });
}

export function llmFirstCacheClear(): void {
  answerCache.clear();
}
