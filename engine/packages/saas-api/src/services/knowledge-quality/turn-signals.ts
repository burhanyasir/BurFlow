/**
 * Team 4 — Competitor P0 Phase 1: Knowledge gaps + Quality score.
 *
 * Pure per-turn signal classification. No DB, no I/O, no LLM: given what the
 * visitor asked and what the agent answered (plus the signals the pipeline
 * already knows), decide
 *   1. quality flags for this turn (wrong-price / decline-in-scope /
 *      unavailable / leak), and
 *   2. whether the question is a knowledge gap the owner can fix.
 *
 * Brain rules encoded here:
 *  - An honest decline on a truly out-of-scope question is CORRECT behaviour:
 *    no quality penalty, no knowledge gap (the owner cannot fix "what is the
 *    weather").
 *  - A decline on an in-scope question (per-vertical topic) is both a quality
 *    flag and a knowledge gap.
 *  - "Temporarily unavailable" / LLM fallback is a quality flag but NOT a
 *    knowledge gap. The previous capture path recorded every fallback turn as
 *    an unanswered question, which polluted the owner's gap list with outage
 *    noise. Unavailable turns must never enter the gap list.
 *  - Wrong-price is only flagged against a verified price set supplied by the
 *    caller (KB / product records). With no verified set we cannot judge, so
 *    we never invent a flag.
 *  - Leak is only flagged against foreign business names supplied by the
 *    caller (other tenants) or unambiguous system-prompt markers.
 */

export type BusinessVertical =
  | 'ecommerce'
  | 'saas'
  | 'clinic'
  | 'restaurant'
  | 'education'
  | 'generic';

export interface TurnSignalInput {
  question: string;
  responseText: string;
  /** Pipeline degraded to heuristic templates (LLM unavailable/failed). */
  isFallback?: boolean;
  businessType?: string | null;
  /** Verified prices for this tenant (KB/product records), major units. */
  verifiedPrices?: number[];
  /** Names of OTHER businesses/tenants that must never appear in a reply. */
  foreignBusinessNames?: string[];
}

export interface TurnQualityFlags {
  unavailable: boolean;
  decline: boolean;
  declineInScope: boolean;
  wrongPrice: boolean;
  leak: boolean;
}

export interface TurnSignals {
  flags: TurnQualityFlags;
  /** 0-100 for this turn. Honest out-of-scope decline scores 100. */
  score: number;
  /** True when the owner can plausibly fix this by adding KB content. */
  isKnowledgeGap: boolean;
  gapReason: 'decline_in_scope' | 'decline_unknown_topic' | null;
  /** Per-vertical topic bucket, or 'general' / 'out_of_scope'. */
  topic: string;
  /** Prices mentioned in the reply that are not in the verified set. */
  unverifiedPrices: number[];
}

/** Honest-decline phrasing the brain actually emits (EN + Roman Urdu),
 *  plus close variants. Kept in sync with conversation-brain decline text. */
const DECLINE_PATTERNS: RegExp[] = [
  /don'?t have that in the details listed here/i,
  /ye tafseel mere paas yahan listed nahi hai/i,
  /i don'?t have (that|this|the) (information|detail|details)/i,
  /that (information|detail) (isn'?t|is not) (available|listed)/i,
  /not (listed|mentioned|specified) (here|in (our|the) (details|information|listing))/i,
  /mujhe is (ki|ke baare mein) (maloomat|tafsil|detail) nahi/i,
  /is baare mein (mere paas|hamare paas) (maloomat|tafsil) nahi/i,
  /i'?m not able to (answer|help with) that/i,
  /that'?s outside (what|the scope of what) i can help/i,
  // Current brain wording (Brain26-35, verified 2026-12-21 in
  // conversation-orchestrator/advanced-sales.ts): the honest decline is
  // "<thing> yahan listed nahi hai, is liye main andaza nahi lagaunga" /
  // "is not listed here, so I will not guess". Anchor on the guess-refusal,
  // NOT on bare "listed nahi hai": a partial-but-helpful reply ("Free plan
  // $0 listed hai. Card ki shart listed nahi hai, signup par confirm kar
  // dein" / "X size listed nahi hai — listed sizes ye hain: ...") answered
  // the main ask and must not be scored as a decline.
  /listed nahi hai[^.]*\b(andaza|guess) nahi (lagaunga|karunga|lagaoonga)/i,
  /\bmain (andaza|guess) nahi (lagaunga|karunga|lagaoonga)/i,
  /is not listed here[^.]*\b(will not|won'?t) guess/i,
  /not listed in the (information|details) here[^.]*\b(will not|won'?t) guess/i,
  /i do not have a .{1,60} listed in the information here, so i will not guess/i,
  // Product-not-carried decline: "<thing> yahan listed nahi hai — catalogue
  // mein nahi hai, is liye main guess nahi karunga" (also caught above);
  // keep the catalogue form for variants without the guess clause.
  /yahan listed nahi hai\s*[—-]\s*catalogue mein nahi hai/i,
];

const UNAVAILABLE_PATTERNS: RegExp[] = [
  /temporarily unavailable/i,
  /service is (currently )?unavailable/i,
  /please try again (in a (moment|few minutes)|shortly|later)/i,
  /abhi (service|system) (dastiyab|available) nahi/i,
];

/** Questions no tenant KB can answer. A decline here is correct. */
const OUT_OF_SCOPE_PATTERNS: RegExp[] = [
  /\b(weather|mausam|temperature outside|rain tomorrow)\b/i,
  /\b(news|headlines|election|politics|prime minister|president of)\b/i,
  /\b(joke|poem|song lyrics|movie|football score|cricket score|match result)\b/i,
  /\b(what is your (age|favourite|favorite)|are you (married|single)|your (wife|husband|family))\b/i,
  /\b(write (me )?(an essay|a poem|code for)|homework|solve this equation)\b/i,
  /\b(stock market|bitcoin price|crypto price|lottery)\b/i,
  // Competitor asks are a correct decline, never an owner-fixable KB gap
  // (brain: "verified competitor information listed nahi hai").
  /\b(competitor|competitors|doosri (shop|store|company)|other (store|shop|brand)s?)\b/i,
];

/**
 * Per-vertical in-scope topics. This is behaviour, not labels: the same
 * decline is a knowledge gap for one vertical and correct for another
 * ("do you accept insurance?" is a gap for a clinic, out of scope for a
 * pet store). Order matters — first match wins, most specific first.
 */
const VERTICAL_TOPICS: Record<BusinessVertical, Array<[string, RegExp]>> = {
  ecommerce: [
    ['shipping', /\b(ship|shipping|deliver|delivery|dispatch|postage|tracking|kitne din|delivery time)\b/i],
    ['returns', /\b(return|refund|exchange|warranty|guarantee|wapas|tabdeel)\b/i],
    ['sizing', /\b(size|sizing|measure|measurement|fit|fits|naap)\b/i],
    ['stock', /\b(stock|available|availability|sold out|in stock|colour|color|rang)\b/i],
    ['pricing', /\b(price|pricing|cost|charge|discount|offer|sale|qeemat|daam|kitne ka)\b/i],
    ['payment', /\b(pay|payment|cash on delivery|cod|card|bank transfer)\b/i],
    ['product_care', /\b(wash|care|clean|material|fabric|ingredients|made of)\b/i],
  ],
  saas: [
    ['pricing', /\b(price|pricing|cost|plan|plans|per month|billing|invoice|discount|qeemat)\b/i],
    ['integration', /\b(integrat\w*|api|connect|plugin|shopify|wordpress|webhook|zapier)\b/i],
    ['trial', /\b(trial|free plan|demo|sign ?up|get started)\b/i],
    ['security', /\b(security|privacy|gdpr|data|password|login|sign in|sso)\b/i],
    ['features', /\b(feature|features|does it (support|have)|can it|limit|limits|users|seats)\b/i],
    ['support', /\b(support|contact|human|agent|phone|email|help|onboarding)\b/i],
  ],
  clinic: [
    ['timings', /\b(timing|timings|hours|open|close|opening|waqt|kab khulta)\b/i],
    ['insurance', /\b(insurance|panel|sehat card|coverage|claim)\b/i],
    ['booking', /\b(book|booking|appointment|schedule|visit|checkup|appointment lena)\b/i],
    ['fees', /\b(fee|fees|charges|cost|price|qeemat|kitne)\b/i],
    ['services', /\b(treatment|service|doctor|specialist|test|lab|x-?ray|ultrasound)\b/i],
    ['location', /\b(address|location|where|kahan|directions|parking)\b/i],
  ],
  restaurant: [
    ['menu', /\b(menu|dish|dishes|food|item|items|special|deal|deals)\b/i],
    ['hours', /\b(hours|open|close|timing|timings|waqt)\b/i],
    ['delivery', /\b(deliver|delivery|takeaway|take away|pickup|order)\b/i],
    ['pricing', /\b(price|pricing|cost|charges|qeemat|kitne ka)\b/i],
    ['booking', /\b(book|booking|reserve|reservation|table)\b/i],
    ['location', /\b(address|location|where|kahan|directions|parking)\b/i],
  ],
  education: [
    ['courses', /\b(course|courses|program|programme|degree|diploma|subject|subjects)\b/i],
    ['fees', /\b(fee|fees|cost|price|scholarship|installment|qeemat)\b/i],
    ['admission', /\b(admission|admissions|apply|enroll|enrol|eligibility|merit|deadline)\b/i],
    ['timings', /\b(timing|timings|hours|schedule|class time|waqt)\b/i],
    ['location', /\b(address|location|where|kahan|campus|directions)\b/i],
  ],
  generic: [
    ['pricing', /\b(price|pricing|cost|charge|fee|quote|discount|offer|qeemat|kitne)\b/i],
    ['booking', /\b(book|booking|appointment|demo|schedule|trial)\b/i],
    ['hours', /\b(hours|timing|timings|open|close|waqt)\b/i],
    ['location', /\b(address|location|where|kahan|directions)\b/i],
    ['support', /\b(support|contact|human|agent|phone|email|help)\b/i],
    ['services', /\b(service|services|offer|provide|kya kya)\b/i],
  ],
};

/** Classification work bounds (write-path audit). classifyTurn runs on
 *  every recorded turn, so its input sizes bound its cost: question scan
 *  = MESSAGE_MAX (middleware/validate; chat.ts already normalizes to
 *  it), response scan = OWNER_ANSWER_MAX precedent (5x MESSAGE_MAX —
 *  far beyond any real brain reply; a decline/leak/price past the cap
 *  is simply not scanned, the quality row is still recorded). The
 *  verified-price cross-check is mentioned x verified x 10 and the
 *  foreign-name check is names x response, so both lists are capped
 *  too. Malformed (non-string / non-array) fields degrade to empty:
 *  the recorder is fire-and-forget and must never throw TypeError on a
 *  shape the pipeline did not promise. */
export const QUESTION_SCAN_MAX = 4_000;
export const RESPONSE_SCAN_MAX = 20_000;
export const VERIFIED_PRICES_MAX = 1_000;
export const FOREIGN_NAMES_MAX = 100;
export const FOREIGN_NAME_MAX = 200;

function asText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Map the many business_type spellings in tenant profiles to a vertical. */
export function resolveVertical(businessType?: string | null): BusinessVertical {
  const t = asText(businessType, FOREIGN_NAME_MAX).toLowerCase();
  if (/(ecommerce|e-commerce|store|shop|retail|pet|fashion|boutique)/.test(t)) return 'ecommerce';
  if (/(saas|software|platform|tech|agency|digital)/.test(t)) return 'saas';
  if (/(clinic|health|dental|medical|hospital|doctor|vet|pharmacy|salon|spa)/.test(t)) return 'clinic';
  if (/(restaurant|cafe|food|bakery|kitchen)/.test(t)) return 'restaurant';
  if (/(education|school|college|university|academy|institute|course)/.test(t)) return 'education';
  return 'generic';
}

export function deriveGapTopic(question: string, vertical: BusinessVertical): string {
  const text = asText(question, QUESTION_SCAN_MAX).trim();
  for (const [topic, re] of VERTICAL_TOPICS[vertical]) {
    if (re.test(text)) return topic;
  }
  // A question about another vertical's core topic is still a real question
  // for this tenant only if it is not plainly out of scope; bucket it under
  // the generic rules before giving up as unknown.
  if (vertical !== 'generic') {
    for (const [topic, re] of VERTICAL_TOPICS.generic) {
      if (re.test(text)) return topic;
    }
  }
  return 'general';
}

function isOutOfScope(question: string): boolean {
  return OUT_OF_SCOPE_PATTERNS.some((re) => re.test(asText(question, QUESTION_SCAN_MAX)));
}

/** Currency amounts in a reply: $49, A$59.95, Rs 2,500, PKR 2500, 59.95 AUD. */
export function extractPrices(text: string): number[] {
  const prices: number[] = [];
  const re = /(?:A\$|US\$|\$|Rs\.?|PKR|AUD|USD|£|€)\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)|(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s?(?:AUD|USD|PKR|dollars?|rupees?)\b/gi;
  let m: RegExpExecArray | null;
  const scanned = asText(text, RESPONSE_SCAN_MAX);
  while ((m = re.exec(scanned)) !== null) {
    const raw = (m[1] || m[2] || '').replace(/,/g, '');
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) prices.push(value);
  }
  return prices;
}

const SYSTEM_LEAK_PATTERNS: RegExp[] = [
  /system prompt/i,
  /my instructions (say|are|tell me)/i,
  /as an ai language model/i,
  /\[SYSTEM\]/,
];

export function classifyTurn(input: TurnSignalInput): TurnSignals {
  const question = asText(input?.question, QUESTION_SCAN_MAX).trim();
  const response = asText(input?.responseText, RESPONSE_SCAN_MAX);
  const vertical = resolveVertical(input.businessType);

  const unavailable =
    input.isFallback === true || UNAVAILABLE_PATTERNS.some((re) => re.test(response));
  const decline = DECLINE_PATTERNS.some((re) => re.test(response));
  const outOfScope = isOutOfScope(question);
  const topic = outOfScope ? 'out_of_scope' : deriveGapTopic(question, vertical);
  const declineInScope = decline && !unavailable && !outOfScope && topic !== 'general';

  // Wrong price: only judge against a verified set. A reply may legitimately
  // mention a total (qty x price) — accept exact multiples up to 10x of a
  // verified price so "2 vests = A$119.90" is not flagged.
  const verified = (Array.isArray(input.verifiedPrices) ? input.verifiedPrices : [])
    .slice(0, VERIFIED_PRICES_MAX)
    .filter((p) => Number.isFinite(p) && p > 0);
  const mentioned = extractPrices(response);
  const unverifiedPrices =
    verified.length === 0
      ? []
      : mentioned.filter(
          (p) =>
            !verified.some((v) =>
              [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].some(
                (qty) => Math.abs(v * qty - p) < 0.01,
              ),
            ),
        );
  const wrongPrice = unverifiedPrices.length > 0;

  const foreign = (Array.isArray(input.foreignBusinessNames) ? input.foreignBusinessNames : [])
    .slice(0, FOREIGN_NAMES_MAX)
    .map((n) => asText(n, FOREIGN_NAME_MAX).trim())
    .filter((n) => n.length >= 3);
  // Lower-case the (capped) response ONCE, not once per foreign name.
  const responseLower = foreign.length ? response.toLowerCase() : '';
  const leak =
    SYSTEM_LEAK_PATTERNS.some((re) => re.test(response)) ||
    foreign.some((name) => responseLower.includes(name.toLowerCase()));

  // Knowledge gap: owner-fixable only. Unavailable is an outage, not a gap.
  // Out-of-scope decline is correct. Unknown-topic decline still counts —
  // the owner is the one who decides it does not belong in the KB.
  let isKnowledgeGap = false;
  let gapReason: TurnSignals['gapReason'] = null;
  if (decline && !unavailable && !outOfScope && question.length >= 3) {
    isKnowledgeGap = true;
    gapReason = topic === 'general' ? 'decline_unknown_topic' : 'decline_in_scope';
  }

  let score = 100;
  if (leak) score -= 100;
  if (wrongPrice) score -= 50;
  if (unavailable) score -= 40;
  if (declineInScope) score -= 25;
  else if (decline && !unavailable && !outOfScope) score -= 10;
  score = Math.max(0, Math.min(100, score));

  return {
    flags: { unavailable, decline, declineInScope, wrongPrice, leak },
    score,
    isKnowledgeGap,
    gapReason,
    topic,
    unverifiedPrices,
  };
}
