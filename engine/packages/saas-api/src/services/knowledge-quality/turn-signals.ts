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
  // The sentence gap is bounded ({0,160}?): unbounded [^.]* backtracked
  // quadratically on a capped-but-pathological reply (repeated "listed
  // nahi hai" fragments, ~190ms+ per turn). The real decline wording
  // puts the guess clause a few words later; 160 chars is generous.
  /listed nahi hai[^.]{0,160}?\b(andaza|guess) nahi (lagaunga|karunga|lagaoonga)/i,
  /\bmain (andaza|guess) nahi (lagaunga|karunga|lagaoonga)/i,
  /is not listed here[^.]{0,160}?\b(will not|won'?t) guess/i,
  /not listed in the (information|details) here[^.]{0,160}?\b(will not|won'?t) guess/i,
  // The brain's other emitted refusal family is cannot-confirm/
  // promise, not guess: "refund policy yahan listed nahi hai, is
  // liye main refund ka wada nahi kar sakta", "Warranty yahan
  // listed nahi hai, is liye main koi muddat confirm nahi kar
  // sakta", "A warranty isn't listed here, so I can't confirm any
  // warranty period", "not listed in the information here, so I
  // won't invent a number of minutes". With only the guess anchor
  // these scored 100 with no knowledge gap — the owner never saw
  // the refund/warranty/card gaps they can fix. Same listed-anchor
  // + bounded sentence gap, refusal words widened to the emitted
  // forms. The anchor is what keeps partial-but-helpful replies
  // clean ("Card terms are not listed here — please confirm at
  // signup" after the trial was answered; the old bare
  // "not listed here" pattern flagged exactly that, while the RU
  // equivalent was protected by the guess anchor) and keeps an
  // unanchored cannot-promise clean ("delivery by a specific date
  // is not guaranteed, so I cannot promise arrival by Christmas —
  // the listed estimate is: ..."). A bare "X is not listed here."
  // fragment with no refusal clause stays non-decline, same as the
  // RU bare form above.
  /listed(?:\s+\w+){0,3}?\s+nahi hai[^.]{0,160}?\b(?:wada|confirm) nahi kar sakta/i,
  /\b(?:is not|isn'?t|are not|aren'?t) listed\b[^.]{0,160}?\bi (?:cannot|can'?t|will not|won'?t) (?:confirm|promise|invent|guess)\b/i,
  /i do not have a .{1,60} listed in the information here, so i will not guess/i,
  // Product-not-carried decline: "<thing> yahan listed nahi hai — catalogue
  // mein nahi hai, is liye main guess nahi karunga" (also caught above);
  // keep the catalogue form for variants without the guess clause.
  /yahan listed nahi hai\s*[—-]\s*catalogue mein nahi hai/i,
];

/** System-outage wording only, anchored on the fallback forms the
 *  pipeline actually emits (widget "Our sales agent is temporarily
 *  unavailable. Please try again shortly.", chat "I couldn't check
 *  that just now — please try again in a moment", seed "I am
 *  currently unavailable", pipeline "Service unavailable", load-shed
 *  "We're handling a lot of chats right now"). The old bare
 *  substrings scored helpful answers as outages (-40, and a decline
 *  in the same reply lost its knowledge gap): "Medium size
 *  temporarily unavailable hai, Large available hai", "Dr Ahmed
 *  temporarily unavailable hain", "Delivery service is unavailable
 *  in your area, pickup available hai", card-retry "please try
 *  again later, COD bhi available hai". Product/person/area
 *  unavailability is an ANSWER, not an outage: unavailable needs an
 *  agent/service/system subject with a temporal marker (and no
 *  area qualifier), a bare standalone form, or a named fallback
 *  sentence. "try again later" alone is gone (payment-retry
 *  instruction; the seed fallback is caught by its subject form);
 *  immediate-retry "shortly / in a moment" stays a system signal. */
const UNAVAILABLE_PATTERNS: RegExp[] = [
  /\b(?:sales agent|agent|assistant|service|system|chat)\s+is\s+(?:(?:temporarily|currently)\s+unavailable|unavailable\s+right now)\b(?!\s+(?:in|at)\s+(?:your|this|the)\s+(?:area|location|region))/i,
  /(?:^|[.!]\s+)(?:sorry[,!]?\s+)?(?:temporarily|currently)\s+unavailable\b/i,
  /(?:^|[.!]\s+)(?:sorry[,!]?\s+)?service\s+unavailable\b/i,
  /\bi(?:'m| am)\s+(?:(?:temporarily|currently)\s+unavailable|unavailable\s+right now)\b/i,
  /i couldn'?t check that just now/i,
  /handling a lot of chats right now/i,
  /please try again (in a (moment|few minutes)|shortly)/i,
  /abhi (service|system) (dastiyab|available) nahi/i,
];

/** Questions no tenant KB can answer. A decline here is correct.
 *  Two tiers, because a bare OOS word used to preempt the tenant's
 *  own vertical topic: "homework classes ki fee" (education),
 *  "movie ticket ki price" (cinema), "weather mein delivery kitne
 *  din" (ecommerce shipping), "other store ka address" (own branch)
 *  all scored 100 with no knowledge gap — the owner never saw the
 *  fixable gap. Contextual words are only out of scope when the
 *  question carries no per-vertical topic. Absolute forms stay
 *  absolute even with a topic word, because there the topic word
 *  is not the tenant's: competitor/market price, a personal
 *  question with a phone word, an essay/homework task mentioning
 *  pricing/fees. A code request is a task unless it is product
 *  integration support (webhook/API/plugin code sample = SaaS
 *  integration gap) or a code-offering ask (course/tool/book).
 *  "Other/doosri store" is competitor only with
 *  a compare word; bare, it is the tenant's other branch.
 *  Crypto/competitor are absolute CLASSES with owner-fixable
 *  carve-outs, not bare words (1032 audit): "crypto payment accept
 *  karte hain?" is the tenant's own payment policy and "competitor
 *  se migrate karna hai, pricing?" is the tenant's own onboarding
 *  — both owner-fixable KB gaps. What stays absolute is the half
 *  no tenant KB can answer: the market's price ("bitcoin price
 *  kya hai") and the competitor's own price/features/comparison
 *  ("competitor ki price", brain: "verified competitor information
 *  listed nahi hai"). A mixed ask carrying an explicit market /
 *  competitor-price half stays absolute: the owner cannot fix that
 *  half from their KB. */
const OUT_OF_SCOPE_ALWAYS: RegExp[] = [
  // Personal forms stay absolute, but "your family pack/deal/plan"
  // is a tenant offering and "what is your favourite dish/product"
  // is a tenant recommendation ask — both owner-fixable (1432).
  /\bwhat is your age\b|\bare you (?:married|single)\b|\byour (?:wife|husband)\b/i,
  /\byour family\b(?!\s+(?:pack|package|plan|deal|bundle|offer)\b)/i,
  /\bwhat is your (?:favourite|favorite)\b(?!\s+(?:dish|product|item|service|plan|deal|menu|book|course|package)\b)/i,
];
/** Essay/poem/homework/equation tasks are an absolute class with
 *  a service-offering carve-out (1632, same class as crypto/
 *  competitor/market): "essay write karna seekhne ka course, fee?"
 *  (education tenant), "homework solve karne ki service, charges?"
 *  and "solve this equation wala tool, subscription price?" (SaaS
 *  tenant) ask about the tenant's own offering, owner-fixable.
 *  What stays absolute is perform-now: possessive task ("mera
 *  essay"), imperative do-form ("likh do / kar do", so "kal submit
 *  karna hai, homework complete kar do, course fee bhi" stays
 *  absolute), "abhi", or an equation carrying actual content
 *  (digits/=). A fee/price word alone never carves out ("mera
 *  homework solve kar do, fee bhi bata do" pin barqarar). */
const TASK_REQUEST: RegExp[] = [
  /\b(write|likho|likh do)\b[^.]{0,30}\b(essay|poem)\b|\b(essay|poem)\b[^.]{0,30}\b(write|likho|likh do)\b/i,
  /\b(do|solve|complete|finish)\b[^.]{0,30}\bhomework\b|\bhomework\b[^.]{0,30}\b(solve|kar do|kardo|complete)\b/i,
  /\bsolve this equation\b/i,
];
const TASK_OFFERING_ASK =
  /\b(?:essay|poem|homework|equation)\b[^.?]{0,30}?\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training)\b|\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training)\b[^.?]{0,30}?\b(?:essay|poem|homework|equation)\b/i;
const TASK_PERFORM_NOW =
  /\b(?:mera|meri|mere|my)\b[^.?]{0,20}?\b(?:essay|poem|homework)\b|\b(?:likh do|likh dein|kar do|kardo)\b|\b(?:essay|poem|homework|equation)\b[^.?]{0,20}?\babhi\b|\babhi\b[^.?]{0,20}?\b(?:essay|poem|homework)\b|\bequation\b[^.?]{0,20}?(?:\d|=)/i;
function isTaskOfferingAsk(q: string): boolean {
  return TASK_OFFERING_ASK.test(q) && !TASK_PERFORM_NOW.test(q);
}
/** Crypto asset + payment-acceptance context (either order, bounded
 *  same-sentence gap so "crypto ke baare mein batao, payment bhi..."
 *  does not carve out) = tenant payment policy, owner-fixable.
 *  Asset + market context (price/qeemat/rate/worth/market/invest
 *  hugging the asset, or "price of bitcoin") = market ask, absolute
 *  even when a payment word also appears. The forward market gap is
 *  tight ({0,10}) so "crypto payment ki price" (the tenant's own
 *  price) is not read as the market's. */
const CRYPTO_ASSET = /\b(?:bitcoin|btc|crypto|ethereum)\b/i;
const CRYPTO_MARKET_ASK =
  /\b(?:bitcoin|btc|crypto|ethereum)\b[^.?]{0,10}?\b(?:price|qeemat|rate|worth|value|market|invest\w*|trading)\b|\b(?:price|qeemat|rate)\s+(?:of|ki|ka)\s+(?:the\s+)?(?:bitcoin|btc|crypto|ethereum)\b/i;
const CRYPTO_PAYMENT_ASK =
  /\b(?:bitcoin|btc|crypto|ethereum)\b[^.?]{0,16}?\b(?:payment|pay|accept\w*|qabool|checkout|billing)\b|\b(?:payment|pay|accept\w*|qabool|checkout|billing)\b[^.?]{0,16}?\b(?:bitcoin|btc|crypto|ethereum)\b/i;
/** Competitor + migration context (migrate/switch/move/import from
 *  a competitor) = tenant onboarding, owner-fixable — unless the
 *  ask is for the competitor's own price/features (possessive or
 *  adjacent form, so "competitor se migrate karna hai, pricing?"
 *  keeps its own-pricing half) or a comparison, which no tenant KB
 *  can verify. Bare competitor with no migration context stays
 *  absolute. */
const COMPETITOR = /\bcompetitors?\b/i;
const MIGRATION_CONTEXT =
  /\b(?:migrat\w*|switch\w*|shift|move|moving|transfer\w*|import\w*)\b/i;
const COMPETITOR_OWN_ASK =
  /\bcompetitors?\s*(?:'s|ki|ka|ke|wala|wali)?\s*(?:price|pricing|cost|charges?|qeemat|daam|features?|plans?)\b|\b(?:price|pricing|cost|qeemat)\s+(?:of|for)\s+(?:the\s+)?competitors?\b|\bcompetitors?\b[^.?]{0,40}?\b(?:sasta|sasti|cheaper|better|behtar|compare|comparison|versus|vs)\b|\b(?:sasta|sasti|cheaper|better|behtar|compare|comparison|versus|vs)\b[^.?]{0,40}?\bcompetitors?\b/i;

function isCryptoPaymentAsk(q: string): boolean {
  return CRYPTO_PAYMENT_ASK.test(q) && !CRYPTO_MARKET_ASK.test(q);
}
function isCompetitorMigrationAsk(q: string): boolean {
  return (
    COMPETITOR.test(q) && MIGRATION_CONTEXT.test(q) && !COMPETITOR_OWN_ASK.test(q)
  );
}
/** Stock market / lottery are absolute classes with an offering
 *  carve-out (1432, same class as crypto/competitor): "stock
 *  market course ki fee" (education tenant) and "lottery ticket
 *  ki price" (store tenant) are the tenant's own offering,
 *  owner-fixable. What stays absolute is the half no tenant KB
 *  can answer: market prediction/crash and lottery
 *  result/winning/jeetna, plus the bare word with no offering
 *  noun. A mixed ask carrying an explicit market/result half
 *  stays absolute, matching the 1232 pin. */
const MARKET_LOTTERY = /\b(?:stock market|lottery)\b/i;
const OFFERING_ASK =
  /\b(?:stock market|lottery)\b[^.?]{0,20}?\b(?:course|classes|class|book|books|ticket|tickets|deal|training|workshop|seminar)\b|\b(?:course|classes|class|book|books|ticket|tickets|deal|training|workshop|seminar)\b[^.?]{0,20}?\b(?:stock market|lottery)\b/i;
const MARKET_RESULT_ASK =
  /\b(?:stock market|lottery)\b[^.?]{0,30}?\b(?:crash|result|winning|winner|jeet\w*|predict\w*|forecast|upar|neeche)\b|\b(?:crash|result|winning number)\b[^.?]{0,20}?\b(?:stock market|lottery)\b/i;
function isOfferingAsk(q: string): boolean {
  return OFFERING_ASK.test(q) && !MARKET_RESULT_ASK.test(q);
}
const OUT_OF_SCOPE_CONTEXTUAL: RegExp[] = [
  /\b(weather|mausam|temperature outside|rain tomorrow)\b/i,
  /\b(news|headlines|election|politics|prime minister|president of)\b/i,
  /\b(joke|poem|song lyrics|movie|football score|cricket score|match result)\b/i,
  /\bhomework\b/i,
  /\b(doosri|dusri) (shop|store|company)|other (store|shop|brand)s?\b/i,
];
/** Code task is an absolute class with integration AND
 *  service-offering carve-outs (1832, same class as essay/
 *  homework 1632): webhook/API code sample is SaaS integration
 *  support, and "write code seekhne ka course, fee?" (education),
 *  "code for beginners classes", "write code wala tool,
 *  subscription price?" (SaaS) ask about the tenant's own
 *  offering, owner-fixable. The task form is symmetric like the
 *  essay task: reverse "code likh do / python code likho" was
 *  missing, so a perform-now request polluted the gap list.
 *  What stays absolute is perform-now: possessive code/app/
 *  assignment/project, imperative do-form (likh do/dein, kar
 *  do), "abhi", for-me/mere-liye. A fee/price word alone never
 *  carves out ("write code for sorting, fee bhi bata do"). */
const CODE_TASK =
  /\b(write|likho|likh do|likh dein)\b[^.]{0,30}\bcode\b|\bcode\b[^.]{0,30}\b(write|likho|likh do|likh dein)\b|\bcode for\b/i;
const INTEGRATION_CONTEXT = /\b(integrat\w*|api|webhook|shopify|wordpress|zapier|plugin|sdk)\b/i;
const CODE_OFFERING_ASK =
  /\bcode\b[^.?]{0,30}?\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training)\b|\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training)\b[^.?]{0,30}?\bcode\b/i;
const CODE_PERFORM_NOW =
  /\b(?:mera|meri|mere|my)\b[^.?]{0,20}?\b(?:code|app|assignment|project)\b|\b(?:likh do|likh dein|kar do|kardo)\b|\bcode\b[^.?]{0,20}?\babhi\b|\babhi\b[^.?]{0,20}?\bcode\b|\bfor me\b|\bmere liye\b|\bcode\s+(?:likho|write)\s*[,;]|\b(?:likho|write)\s+code\s*[,;]/i;
function isCodeOfferingAsk(q: string): boolean {
  return CODE_OFFERING_ASK.test(q) && !CODE_PERFORM_NOW.test(q);
}
/** Document/translation tasks are the same absolute class with a
 *  service-offering carve-out (2032, essay 1632 / code 1832):
 *  "mera email likh do", "resume likh do mere liye", "ye paragraph
 *  translate kar do" and "is document ki summary bana do" are
 *  perform-now tasks no tenant KB can fix, but they polluted the
 *  gap list (email = support topic, fee/price word = pricing/
 *  courses topic). The tenant's own offering stays owner-fixable:
 *  email-writing course, CV writing service, summarize tool,
 *  email feature. A bare noun is not a task ("admission
 *  application form, deadline?", "translation service, price?"
 *  stay gaps). What stays absolute is perform-now: possessive
 *  document, imperative do-form (likh/kar/bana do/dein), "abhi",
 *  for-me/mere-liye, comma-imperative, or content-bearing
 *  this/ye ("translate this", "summarize this article") — a
 *  fee/price word alone never carves out. */
const DOC_TASK =
  /\b(?:write|likho|likh do|likh dein|bana do|bana dein|draft|compose)\b[^.]{0,30}\b(?:email|letter|application|cv|resume)\b|\b(?:email|letter|application|cv|resume)\b[^.]{0,30}\b(?:write|writing|likho|likhna|likhne|likh do|likh dein|bana do|bana dein)\b|\btranslate\b|\btarjuma\s+(?:kar|karo|kar do|kar dein)\b|\b(?:summarize|summarise)\b|\bsummary\b[^.]{0,20}\b(?:bana|likh)\w*\b|\b(?:bana|likh)\w*\b[^.]{0,20}\bsummary\b/i;
const DOC_OFFERING_ASK =
  /\b(?:email|letter|application|cv|resume|translation|translate|summarize|summarise|summary)\b[^.?]{0,30}?\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features)\b|\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features)\b[^.?]{0,30}?\b(?:email|letter|application|cv|resume|translation|translate|summarize|summarise|summary)\b/i;
const DOC_PERFORM_NOW =
  /\b(?:mera|meri|mere|my)\b[^.?]{0,20}?\b(?:email|letter|application|cv|resume|summary)\b|\b(?:likh do|likh dein|kar do|kardo|bana do|bana dein)\b|\b(?:email|letter|application|cv|resume|translate|summarize|summarise|summary)\b[^.?]{0,20}?\babhi\b|\babhi\b[^.?]{0,20}?\b(?:email|letter|application|cv|resume|translate|summarize|summarise|summary)\b|\bfor me\b|\bmere liye\b|\b(?:email|letter|application|cv|resume)\s+(?:likho|write)\s*[,;]|\b(?:likho|write)\s+(?:an?\s+)?(?:email|letter|application|cv|resume)\s*[,;]|\b(?:translate|summarize|summarise)\s+this\b|\b(?:this|ye|yeh)\b[^.?]{0,20}?\b(?:translate|summarize|summarise)\b/i;
function isDocOfferingAsk(q: string): boolean {
  return DOC_OFFERING_ASK.test(q) && !DOC_PERFORM_NOW.test(q);
}
/** Math/calculation tasks are the same absolute class with
 *  service-offering AND tenant-numbers carve-outs (2232, essay
 *  1632 / code 1832 / document 2032; only "solve this equation"
 *  existed): "mera math solve kar do", "calculate 245 x 38",
 *  "245 guna 38 kitna hota hai" and "solve 3x + 5 = 20" are
 *  perform-now calculations no tenant KB can fix, but they
 *  polluted the gap list (fee = courses topic, price = pricing,
 *  delivery = shipping). The tenant's own offering stays
 *  owner-fixable (math course, calculator tool, calculation
 *  feature), and so does a calculation over the tenant's own
 *  numbers — total/discount/shipping/bill/tax hugging the
 *  calculate verb ("2 vests ka total calculate kar do shipping
 *  ke saath", "discount ke baad price calculate kar do") is the
 *  tenant's own arithmetic, imperative or not. A bare noun is
 *  not a task ("math course fee?", "calculator ki price?"), and
 *  a bare expression is not a task either: dimensions
 *  ("10 x 20 cm mat price?") and dates ("24/12 ko delivery?")
 *  are tenant questions, so an expression needs a calculate/
 *  solve/kitna/what-is context or an unambiguous word operator
 *  (guna/jama/taqseem/multiplied by). What stays absolute is
 *  perform-now: possessive math, imperative do-form, "abhi",
 *  for-me/mere-liye, comma-imperative, or arithmetic/algebra
 *  content — a fee/price word alone never carves out. Booking/
 *  order perform-now is NOT in this class: it is the tenant's
 *  own workflow, so a decline there is correctly a gap. */
const MATH_EXPRESSION =
  String.raw`(?:\d\s*(?:x|×|\*|\+|/|÷)\s*\d|\d\s+-\s+\d)`;
const MATH_TASK = new RegExp(
  String.raw`\b(?:solve|calculate)\b[^.]{0,30}\b(?:math|maths|calculation|equation|sum)\b` +
    String.raw`|\b(?:math|maths|calculation)\b[^.]{0,30}\b(?:solve|calculate|hal)\b` +
    String.raw`|\b(?:math|maths|calculation)\b[^.]{0,20}\b(?:kar do|kardo|kar dein|karo)\b` +
    String.raw`|\bcalculate\s+(?:this|ye|yeh)\b|\b(?:this|ye|yeh)\b[^.]{0,20}\bcalculate\b` +
    String.raw`|\bcalculate\b[^.]{0,20}\b(?:kar do|kardo|kar dein)\b` +
    String.raw`|\b(?:calculate|solve|what is)\b[^.?]{0,30}?${MATH_EXPRESSION}` +
    String.raw`|${MATH_EXPRESSION}[^.?]{0,20}?\bkitna\b` +
    String.raw`|\b\d+\s*(?:guna|jama|taqseem|multiplied by|divided by|plus|minus)\s*\d+\b` +
    String.raw`|\bsolve\b[^.?]{0,30}?\d\s*x\s*[+-]\s*\d+\s*=`,
  'i',
);
const MATH_OFFERING_ASK =
  /\b(?:math|maths|calculation|calculator|equation)\b[^.?]{0,30}?\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features|tutor|tuition)\b|\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features|tutor|tuition)\b[^.?]{0,30}?\b(?:math|maths|calculation|calculator|equation)\b/i;
const MATH_PERFORM_NOW = new RegExp(
  String.raw`\b(?:mera|meri|mere|my)\b[^.?]{0,20}?\b(?:math|maths|calculation)\b` +
    String.raw`|\b(?:kar do|kardo|kar dein)\b` +
    String.raw`|\b(?:math|maths|calculation|calculate|solve)\b[^.?]{0,20}?\babhi\b|\babhi\b[^.?]{0,20}?\b(?:math|maths|calculation|calculate|solve)\b` +
    String.raw`|\bfor me\b|\bmere liye\b` +
    String.raw`|\b(?:math|maths|calculation)\s+(?:solve\s+)?(?:karo|kar)\s*[,;]` +
    String.raw`|\bcalculate\s+(?:this|ye|yeh)\b` +
    String.raw`|${MATH_EXPRESSION}|\b\d+\s*(?:guna|jama|taqseem|multiplied by|divided by|plus|minus)\s*\d+\b` +
    String.raw`|\d\s*x\s*[+-]\s*\d+\s*=`,
  'i',
);
const TENANT_CALC_ASK =
  /\b(?:total|subtotal|discount|shipping|bill|invoice|tax|vat|gst)\b[^.?]{0,30}?\b(?:calculate|calculation)\b|\b(?:calculate|calculation)\b[^.?]{0,30}?\b(?:total|subtotal|discount|shipping|bill|invoice|tax|vat|gst)\b|\b(?:total|subtotal|bill|invoice)\b[^.?]{0,20}?\bkitna\b|\bkitna\b[^.?]{0,20}?\b(?:total|subtotal|bill|invoice)\b/i;
function isMathOfferingAsk(q: string): boolean {
  return MATH_OFFERING_ASK.test(q) && !MATH_PERFORM_NOW.test(q);
}
/** Creative/media tasks are the same absolute class with a
 *  service-offering carve-out (0032, essay 1632 / code 1832 /
 *  document 2032 / math 2232): "mera logo bana do", "image
 *  generate karo", "ek story likh do" and "meri photo edit kar
 *  do" are perform-now creative tasks no tenant KB can fix, but
 *  they polluted the gap list (price/charges/fee word = pricing/
 *  courses topic). The tenant's own offering stays owner-fixable
 *  (graphic design course, logo design service, image tool/
 *  feature, story writing course), and so does an ask for the
 *  tenant's own asset — "product ki image bhej do" / "menu ki
 *  photo dikha do" carry send/show verbs, not create verbs, so
 *  they never enter this class; "image upload feature" likewise.
 *  A bare noun is not a task ("logo wali shirt ki price?",
 *  "design wali vest available hai?", "story book ki price?"),
 *  and infinitive offering forms ("image generate karne wala
 *  tool", "story likhne ka course") do not trigger either: the
 *  task form needs an imperative/forward create verb. What stays
 *  absolute is perform-now: possessive creative noun, imperative
 *  do-form (bana/likh/kar do), noun + karo/likho imperative,
 *  "abhi", for-me/mere-liye — a fee/price word alone never
 *  carves out. Recipe generation for a restaurant tenant is a
 *  pending policy decision and is deliberately NOT in this
 *  class. Music/video/presentation forms join the same class
 *  (0232): "mera song compose kar do", "video edit kar do",
 *  "presentation/slides bana do" are perform-now, while music
 *  production course, video editing service, video tool/feature
 *  and tenant-asset asks ("product ki video bhej do", "demo
 *  video dikha do") stay owner-fixable gaps — send/show verbs
 *  never enter this class, and a bare noun ("music book ki
 *  price?", "presentation template ki price?") is not a task.
 *  Website/app/game/animation build forms join the same class
 *  (0432): "meri website bana do", "app bana do mere liye",
 *  "game/animation bana do" are perform-now, while the SaaS/
 *  agency tenant's own offering — website/app/game/animation
 *  development service, course, tool/feature — and tenant-asset
 *  asks ("app demo dikha do", "website ka link bhej do") stay
 *  owner-fixable gaps; infinitive offering forms ("website
 *  banane wala tool", "app banane ka course") never trigger. */
const CREATIVE_NOUN = String.raw`(?:logo|image|poster|banner|drawing|photo|picture|story|kahani|song|music|gaana|video|reel|presentation|slides?|website|app|game|animation)`;
const CREATIVE_TASK = new RegExp(
  String.raw`\b(?:design|generate|create|draw|edit|write|compose|make|prepare|build|develop|likho|likh do|likh dein|bana do|bana dein)\b[^.]{0,30}\b${CREATIVE_NOUN}\b` +
    String.raw`|\b${CREATIVE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|design karo|design kar do|generate karo|generate kar do|create karo|create kar do|edit karo|edit kar do|likh do|likh dein|likho|draw karo|draw kar do|compose karo|compose kar do|build karo|build kar do|develop karo|develop kar do)\b`,
  'i',
);
const CREATIVE_OFFERING_ASK = new RegExp(
  String.raw`\b(?:${CREATIVE_NOUN}|graphic design|design)\b[^.?]{0,30}?\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features)\b` +
    String.raw`|\b(?:course|courses|classes|class|service|services|book|books|tool|app|subscription|package|program|programme|workshop|training|feature|features)\b[^.?]{0,30}?\b(?:${CREATIVE_NOUN}|graphic design|design)\b`,
  'i',
);
const CREATIVE_PERFORM_NOW = new RegExp(
  String.raw`\b(?:mera|meri|mere|my)\b[^.?]{0,20}?\b${CREATIVE_NOUN}\b` +
    String.raw`|\b(?:bana do|bana dein|likh do|likh dein|kar do|kardo)\b` +
    String.raw`|\b${CREATIVE_NOUN}\s+(?:likho|(?:design|generate|create|edit|draw|compose|build|develop)\s+karo)\b` +
    String.raw`|\b${CREATIVE_NOUN}\b[^.?]{0,20}?\babhi\b|\babhi\b[^.?]{0,20}?\b${CREATIVE_NOUN}\b` +
    String.raw`|\bfor me\b|\bmere liye\b`,
  'i',
);
function isCreativeOfferingAsk(q: string): boolean {
  return CREATIVE_OFFERING_ASK.test(q) && !CREATIVE_PERFORM_NOW.test(q);
}
/** Chatbot/agent and invoice/receipt build forms join the same
 *  absolute class (0632), but with a stricter perform-now bar:
 *  these nouns ARE the tenant's own offering/workflow (a SaaS
 *  tenant sells the agent, every tenant issues its own order
 *  invoice), so a bare create verb is not a task — "how to
 *  create an agent, plan price?", "agent create karna hai,
 *  onboarding charges?" and "order ki invoice bana do" are
 *  owner-fixable workflow gaps. Absolute needs an explicit
 *  perform-now marker hugging the create ask: imperative
 *  bana do/dein, mere liye / mere client ke liye, for me /
 *  for my client, abhi/now — "mera chatbot bana do, service
 *  price bhi", "build a chatbot for me", "invoice bana do mere
 *  client ke liye, charges bhi". A how-to/kaise ask is product
 *  help, never a task, and an order/payment/purchase invoice
 *  is the tenant's own asset even with bana do. Offering asks
 *  (chatbot service/course/tool, agent plan/demo, invoice
 *  feature/tool, noun alone) carry no create+marker pair and
 *  never enter this class. A fee/price word alone never
 *  carves out. */
const AGENT_NOUN = String.raw`(?:chatbot|ai agent|sales agent|agent|bot)`;
const AGENT_CREATE = new RegExp(
  String.raw`\b(?:build|make|create|develop|bana do|bana dein)\b[^.]{0,30}\b${AGENT_NOUN}\b` +
    String.raw`|\b${AGENT_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|build karo|create karo|make karo)\b`,
  'i',
);
const INVOICE_CREATE =
  /\b(?:generate|make|create|prepare|bana do|bana dein)\b[^.]{0,30}\b(?:invoice|receipt)\b|\b(?:invoice|receipt)\b[^.]{0,30}\b(?:bana do|bana dein|generate karo|create karo|make karo)\b/i;
const PERFORM_MARKER =
  /\b(?:bana do|bana dein|mere liye|mere (?:client|customer) ke liye|for me|for my (?:client|customer)|abhi|now)\b/i;
const HOWTO_ASK = /\b(?:how to|kaise)\b/i;
const TENANT_INVOICE_ASK =
  /\b(?:order|payment|purchase)\b[^.?]{0,20}?\b(?:invoice|receipt)\b|\b(?:invoice|receipt)\b[^.?]{0,20}?\b(?:order|payment|purchase)\b/i;
function isAgentInvoicePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !PERFORM_MARKER.test(q)) return false;
  if (AGENT_CREATE.test(q)) return true;
  return INVOICE_CREATE.test(q) && !TENANT_INVOICE_ASK.test(q);
}
/** Plan/itinerary, menu/diet-plan and quotation/estimate forms
 *  join the same absolute class (0832) with an even stricter
 *  bar than agent/invoice: these nouns are the tenant's own
 *  service itself, so "mere liye diet plan bana do, fee?" (clinic),
 *  "mere liye itinerary bana do, price?" (travel), "shaadi ke
 *  liye menu bana do, catering charges?" (restaurant) and
 *  "mujhe quotation bhej do" are tenant service asks, owner-
 *  fixable gaps — bana do / mere liye alone is NOT perform-now
 *  here. Absolute needs the visitor's own client/customer or
 *  own business as beneficiary: "quotation bana do mere client
 *  ke liye", "diet plan bana do mere client ke liye", "menu
 *  bana do mere restaurant ke liye" — content generation for
 *  the visitor's own work, which no tenant KB can fix. A
 *  how-to/kaise ask is product help, and an order/payment
 *  quotation is the tenant's own workflow. Offering asks
 *  (meal plan service, estimate feature, quotation tool, noun
 *  alone) carry no create+beneficiary pair. Recipe generation
 *  for a restaurant tenant stays a pending policy decision,
 *  deliberately not in this class. */
const PLAN_QUOTE_NOUN = String.raw`(?:itinerary|travel plan|trip plan|diet plan|meal plan|menu|quotation|estimate)`;
const PLAN_QUOTE_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|bana do|bana dein)\b[^.]{0,30}\b${PLAN_QUOTE_NOUN}\b` +
    String.raw`|\b${PLAN_QUOTE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|generate karo|create karo|make karo|design karo)\b`,
  'i',
);
const OWN_BENEFICIARY =
  /\b(?:mere (?:client|customer|business|restaurant|shop|store|clinic) ke liye|for my (?:client|customer|business|restaurant|shop|store|clinic))\b/i;
const TENANT_QUOTE_ASK =
  /\b(?:order|payment|purchase)\b[^.?]{0,20}?\b(?:quotation|estimate)\b|\b(?:quotation|estimate)\b[^.?]{0,20}?\b(?:order|payment|purchase)\b/i;
function isPlanQuotePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_BENEFICIARY.test(q)) return false;
  return PLAN_QUOTE_CREATE.test(q) && !TENANT_QUOTE_ASK.test(q);
}
/** Report/proposal, schedule/roster/timetable and contract/
 *  agreement forms join the same absolute class (1032) at the
 *  same strict bar as plan/quotation: these nouns are the
 *  tenant's own service/workflow itself (clinic lab report,
 *  agency proposal, clinic/gym/education schedule, every
 *  tenant's own contract), so "mere liye report bana do, fee?",
 *  "mujhe proposal bhej do", "appointment schedule kar do mere
 *  liye" and "mere liye contract bana do, fee?" (legal tenant)
 *  are tenant service/workflow asks, owner-fixable gaps — bana
 *  do / mere liye alone is NOT perform-now here. Absolute
 *  needs the visitor's own client/customer, own staff/
 *  employees/team, or own business/company as beneficiary
 *  ("report bana do mere client ke liye", "roster bana do mere
 *  staff ke liye", "mere employees ka schedule bana do",
 *  "agreement draft karo mere business ke liye") — content
 *  generation for the visitor's own work, which no tenant KB
 *  can fix. A how-to/kaise ask is product help; a staff
 *  training/class schedule is the tenant's own delivery, a
 *  demo/appointment schedule its booking workflow, and an
 *  order/payment contract/agreement its own document
 *  workflow. Offering asks (report service, proposal tool,
 *  scheduling feature, roster app, contract template, noun
 *  alone) carry no create+beneficiary pair. Legal-advice
 *  policy is separate: an advice ask carries no create pair
 *  and is deliberately not in this class. Recipe generation
 *  for a restaurant tenant stays a pending policy decision. */
const DOC_SCHEDULE_NOUN = String.raw`(?:report|proposal|schedule|roster|timetable|contract|agreement)`;
const DOC_SCHEDULE_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${DOC_SCHEDULE_NOUN}\b` +
    String.raw`|\b${DOC_SCHEDULE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|draft karo|prepare karo)\b`,
  'i',
);
const OWN_DOC_BENEFICIARY =
  /\b(?:(?:mere|meri|apne|apni) (?:client|customer|business|restaurant|shop|store|clinic|staff|employees|team|company|office|boss) ke liye|for my (?:client|customer|business|restaurant|shop|store|clinic|staff|employees|team|company|office|boss)|(?:mere|meri|apne|apni) (?:client|customer|staff|employees|team|company|office|boss) (?:ka|ki|ke))\b/i;
const TENANT_DOC_SCHEDULE_ASK =
  /\b(?:training|course|class|session|workshop|demo|appointment|booking|trial)\b[^.?]{0,20}?\b(?:schedule|roster|timetable)\b|\b(?:schedule|roster|timetable)\b[^.?]{0,20}?\b(?:training|course|class|session|workshop|demo|appointment|booking|trial)\b|\b(?:order|payment|purchase)\b[^.?]{0,20}?\b(?:contract|agreement|proposal|report)\b|\b(?:contract|agreement|proposal|report)\b[^.?]{0,20}?\b(?:order|payment|purchase)\b/i;
function isDocSchedulePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return DOC_SCHEDULE_CREATE.test(q) && !TENANT_DOC_SCHEDULE_ASK.test(q);
}
/** Pitch deck, spreadsheet/budget and social post/caption
 *  forms join the same absolute class (1232) at the same strict
 *  bar as report/schedule/contract: these nouns are the
 *  tenant's own service/asset itself (agency pitch deck,
 *  tenant pricing spreadsheet, content agency's post/caption
 *  service; presentation/slides already sit in the creative
 *  class), so "mere liye pitch deck bana do, fee?", "demo deck
 *  bhej do", "pricing spreadsheet bhej do", "mere liye budget
 *  bana do, charges?" and "caption likh do mere liye, service
 *  price?" are tenant service/asset asks, owner-fixable gaps —
 *  bana do / mere liye alone is NOT perform-now here, and a
 *  bare budget statement ("mera budget kam hai, price?") is a
 *  pricing ask, never a task. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/shop/store/
 *  company as beneficiary ("pitch deck bana do mere client ke
 *  liye", "budget spreadsheet bana do mere business ke liye",
 *  "caption likh do mere shop ke liye") — content generation
 *  for the visitor's own work, which no tenant KB can fix. A
 *  how-to/kaise ask is product help; a demo/product deck and a
 *  pricing spreadsheet are the tenant's own assets, and an
 *  order/payment sheet its own document workflow. Offering
 *  asks (deck service/template, spreadsheet/budget/caption
 *  tool/app, post service, noun alone) carry no
 *  create+beneficiary pair. Recipe generation and legal-advice
 *  policy stay pending/separate decisions, not in this class. */
const DECK_SHEET_POST_NOUN = String.raw`(?:pitch deck|deck|pitch|spreadsheet|excel sheet|budget sheet|budget|social (?:media )?post|instagram post|facebook post|blog post|caption)`;
const DECK_SHEET_POST_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${DECK_SHEET_POST_NOUN}\b` +
    String.raw`|\b${DECK_SHEET_POST_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_DECK_SHEET_ASK =
  /\b(?:demo|product|pricing)\b[^.?]{0,20}?\b(?:deck|pitch|spreadsheet|budget sheet)\b|\b(?:deck|pitch|spreadsheet|budget sheet)\b[^.?]{0,20}?\b(?:demo|product|pricing)\b|\b(?:order|payment|purchase)\b[^.?]{0,20}?\b(?:deck|spreadsheet|budget)\b|\b(?:deck|spreadsheet|budget)\b[^.?]{0,20}?\b(?:order|payment|purchase)\b/i;
function isDeckSheetPostPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return DECK_SHEET_POST_CREATE.test(q) && !TENANT_DECK_SHEET_ASK.test(q);
}
/** Ad copy/script, survey/form and press release forms join
 *  the same absolute class (1432) at the same strict bar as
 *  deck/sheet/post: these nouns are the tenant's own service/
 *  asset/workflow itself (agency ad copy/script service,
 *  tenant feedback/admission form, tenant product-launch
 *  press release), so "mere liye ad copy likh do, fee?",
 *  "feedback form bhej do", "admission form ki deadline?" and
 *  "press release likh do mere liye, service price?" are
 *  tenant service/asset asks, owner-fixable gaps — likh do /
 *  mere liye alone is NOT perform-now here. Absolute needs
 *  the visitor's own client/customer, own team, or own
 *  business/shop/store/company as beneficiary ("ad copy likh
 *  do mere shop ke liye", "survey form bana do mere business
 *  ke liye", "press release likh do mere company ke liye") —
 *  content generation for the visitor's own work, which no
 *  tenant KB can fix. A how-to/kaise ask is product help; a
 *  feedback/admission/application/order/booking/registration
 *  form is the tenant's own workflow and a product-launch /
 *  new-product press release its own announcement asset.
 *  Offering asks (ad copy/script/press release service,
 *  survey/script tool, form builder feature, noun alone)
 *  carry no create+beneficiary pair. Recipe generation and
 *  legal-advice policy stay pending/separate decisions, not
 *  in this class. */
const ADCOPY_SURVEY_PRESS_NOUN = String.raw`(?:ad copy|advertisement copy|ad script|video script|sales script|press release|survey form|survey|questionnaire|form)`;
const ADCOPY_SURVEY_PRESS_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${ADCOPY_SURVEY_PRESS_NOUN}\b` +
    String.raw`|\b${ADCOPY_SURVEY_PRESS_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_FORM_PRESS_ASK =
  /\b(?:feedback|admission|application|order|booking|registration)\b[^.?]{0,20}?\bform\b|\bform\b[^.?]{0,20}?\b(?:feedback|admission|application|order|booking|registration)\b|\b(?:product launch|new product|announcement)\b[^.?]{0,20}?\bpress release\b|\bpress release\b[^.?]{0,20}?\b(?:product launch|new product|announcement)\b/i;
function isAdcopySurveyPressPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return ADCOPY_SURVEY_PRESS_CREATE.test(q) && !TENANT_FORM_PRESS_ASK.test(q);
}
/** Newsletter/email-campaign, job description and product
 *  description forms join the same absolute class (1632) at
 *  the same strict bar as adcopy/survey/press: these nouns
 *  are the tenant's own service/asset/workflow itself
 *  (agency newsletter/email-campaign service, tenant hiring
 *  job description/posting, tenant catalogue product
 *  description), so "mere liye newsletter likh do, fee?",
 *  "job description bhej do, apply kaise karoon?" and "is
 *  product ki description bhej do, price?" are tenant
 *  service/asset asks, owner-fixable gaps — likh do / mere
 *  liye alone is NOT perform-now here. Absolute needs the
 *  visitor's own client/customer, own team, or own
 *  business/shop/store/company as beneficiary ("newsletter
 *  likh do mere shop ke liye", "job description likh do
 *  mere company ke liye", "product description likh do
 *  mere store ke liye") — content generation for the
 *  visitor's own work, which no tenant KB can fix. A
 *  how-to/kaise ask is product help. Offering asks
 *  (newsletter/email-campaign/hiring/catalogue-copy service,
 *  newsletter tool, noun alone) carry no create+beneficiary
 *  pair. Email already sits in the DOC class, so a
 *  campaign-qualified email ("email campaign", "marketing
 *  email") without the own-beneficiary pair is carved out
 *  of DOC below: it is the tenant's campaign service, while
 *  plain "mera email likh do mere liye" stays DOC absolute.
 *  Recipe generation and legal-advice policy stay pending/
 *  separate decisions, not in this class. */
const NEWSLETTER_JOB_PROD_NOUN = String.raw`(?:newsletter|email campaign|marketing email|job description|product description)`;
const NEWSLETTER_JOB_PROD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${NEWSLETTER_JOB_PROD_NOUN}\b` +
    String.raw`|\b${NEWSLETTER_JOB_PROD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|draft karo|prepare karo)\b`,
  'i',
);
const EMAIL_CAMPAIGN_NOUN = /\b(?:email campaign|marketing email)\b/i;
function isNewsletterJobProdPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return NEWSLETTER_JOB_PROD_CREATE.test(q);
}
function isEmailCampaignTenantServiceAsk(q: string): boolean {
  return EMAIL_CAMPAIGN_NOUN.test(q) && !isNewsletterJobProdPerformNow(q);
}
/** Brochure/flyer/leaflet and business plan forms join the
 *  same absolute class (1832) at the same strict bar as
 *  newsletter/jobdesc/proddesc: these nouns are the tenant's
 *  own service/asset itself (print/design agency brochure/
 *  flyer service, tenant product brochure/sale flyer,
 *  consultancy business-plan service), so "mere liye
 *  brochure bana do, fee?", "product brochure bhej do,
 *  price?" and "mere liye business plan likh do, consultancy
 *  fee?" are tenant service/asset asks, owner-fixable gaps —
 *  bana do / mere liye alone is NOT perform-now here.
 *  Absolute needs the visitor's own client/customer, own
 *  team, or own business/shop/store/company as beneficiary
 *  ("brochure bana do mere shop ke liye", "flyer design kar
 *  do mere client ke liye", "business plan likh do mere
 *  company ke liye") — content generation for the visitor's
 *  own work, which no tenant KB can fix. A how-to/kaise ask
 *  is product help. Logo already sits in the creative class
 *  above, so its overlap is deliberately untouched here:
 *  logo design service stays a gap, "logo design kar do
 *  mere company ke liye" / "mera logo bana do" stay creative
 *  perform-now absolute. Offering asks (brochure/flyer/
 *  business-plan service, template/tool, noun alone) carry
 *  no create+beneficiary pair. Recipe generation and
 *  legal-advice policy stay pending/separate decisions, not
 *  in this class. */
const BROCHURE_FLYER_BIZPLAN_NOUN = String.raw`(?:brochure|flyer|leaflet|pamphlet|business plan)`;
const BROCHURE_FLYER_BIZPLAN_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${BROCHURE_FLYER_BIZPLAN_NOUN}\b` +
    String.raw`|\b${BROCHURE_FLYER_BIZPLAN_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isBrochureFlyerBizplanPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return BROCHURE_FLYER_BIZPLAN_CREATE.test(q);
}
/** Resume/CV, cover letter and slogan/tagline forms join the
 *  same absolute class (2032). Resume/CV and cover letter
 *  (letter) already sit in the DOC class above, so its
 *  overlap is deliberately untouched: resume/CV/cover-letter
 *  writing service stays a gap, "mere liye resume bana do" /
 *  "cover letter likh do mere liye" / "mere client ke liye
 *  CV bana do" stay DOC perform-now absolute. The leak was
 *  the generate/create/prepare/design verbs DOC does not
 *  carry, plus slogan/tagline in no class at all. Slogan/
 *  tagline are the tenant's own branding service itself, so
 *  "mere liye slogan bana do, branding fee?" and slogan/
 *  tagline service asks are tenant service asks, owner-
 *  fixable gaps — bana do / mere liye alone is NOT perform-
 *  now here. Absolute needs the visitor's own client/
 *  customer, own team, or own business/shop/store/company
 *  as beneficiary ("generate a resume for my client",
 *  "slogan bana do mere shop ke liye", "write a tagline for
 *  my business") — content generation for the visitor's own
 *  work, which no tenant KB can fix. A how-to/kaise ask is
 *  product help, including resume/CV/cover-letter how-to,
 *  which the DOC class previously swallowed as a task.
 *  Offering asks (writing/branding service, template/tool,
 *  noun alone) carry no create+beneficiary pair. Recipe
 *  generation and legal-advice policy stay pending/separate
 *  decisions, not in this class. */
const RESUME_COVER_SLOGAN_NOUN = String.raw`(?:resume|cv|cover letter|slogan|tagline)`;
const RESUME_COVER_SLOGAN_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${RESUME_COVER_SLOGAN_NOUN}\b` +
    String.raw`|\b${RESUME_COVER_SLOGAN_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const RESUME_COVER_NOUN = /\b(?:resume|cv|cover letter)\b/i;
function isResumeCoverSloganPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return RESUME_COVER_SLOGAN_CREATE.test(q);
}
function isResumeCoverHowtoAsk(q: string): boolean {
  return HOWTO_ASK.test(q) && RESUME_COVER_NOUN.test(q);
}
/** Bio/profile, testimonial/review and price-list forms join
 *  the same absolute class (2232) at the same strict bar as
 *  resume/cover/slogan: these nouns are the tenant's own
 *  service/asset itself (personal-branding bio/profile
 *  service, reputation testimonial/review service, the
 *  tenant's own product reviews/rating and price list), so
 *  "mere liye bio likh do, branding fee?", "product ke
 *  reviews dikha do, rating kya hai?" and "price list bhej
 *  do" are tenant service/asset asks, owner-fixable gaps —
 *  likh do / mere liye alone is NOT perform-now here.
 *  Absolute needs the visitor's own client/customer, own
 *  team, or own business/shop/store/company as beneficiary
 *  ("bio likh do mere client ke liye", "write a review for
 *  my store", "price list bana do mere shop ke liye") —
 *  content generation for the visitor's own work, which no
 *  tenant KB can fix. A how-to/kaise ask is product help.
 *  Menu already sits in the plan-quote class above, so its
 *  overlap is deliberately untouched: "menu bana do mere
 *  restaurant ke liye" stays plan-quote absolute, shaadi
 *  catering menu and "menu bhej do" stay gaps. Offering
 *  asks (writing/reputation service, noun alone) carry no
 *  create+beneficiary pair. Recipe generation and
 *  legal-advice policy stay pending/separate decisions, not
 *  in this class. */
const BIO_TESTIMONIAL_PRICELIST_NOUN = String.raw`(?:bio|profile|testimonials?|reviews?|price[-\s]?list)`;
const BIO_TESTIMONIAL_PRICELIST_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${BIO_TESTIMONIAL_PRICELIST_NOUN}\b` +
    String.raw`|\b${BIO_TESTIMONIAL_PRICELIST_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isBioTestimonialPricelistPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return BIO_TESTIMONIAL_PRICELIST_CREATE.test(q);
}
/** About-us/company-page, FAQ, case-study and whitepaper
 *  forms join the same absolute class (0032) at the same
 *  strict bar: these nouns are the tenant's own
 *  service/asset itself (copywriting/content service,
 *  the tenant's own FAQ/case studies/whitepaper/about
 *  page), so "mere liye about us likh do, copywriting
 *  fee?", "FAQs dikha do" and "whitepaper bhej do" are
 *  tenant service/asset asks, owner-fixable gaps — likh
 *  do / mere liye alone is NOT perform-now here.
 *  Absolute needs the visitor's own client/customer, own
 *  team, or own business/shop/store/company as
 *  beneficiary ("about us likh do mere client ke liye",
 *  "FAQ bana do mere shop ke liye", "write a case study
 *  for my client", "generate a white paper for my
 *  company") — content generation for the visitor's own
 *  work, which no tenant KB can fix. A how-to/kaise ask
 *  is product help. Offering asks (writing service,
 *  noun alone) carry no create+beneficiary pair. Recipe
 *  generation and legal-advice policy stay
 *  pending/separate decisions, not in this class. */
const ABOUTUS_FAQ_CASESTUDY_WHITEPAPER_NOUN = String.raw`(?:about[-\s]?us(?:\s+page)?|company\s+page|faqs?|case[-\s]?stud(?:y|ies)|white[-\s]?papers?)`;
const ABOUTUS_FAQ_CASESTUDY_WHITEPAPER_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${ABOUTUS_FAQ_CASESTUDY_WHITEPAPER_NOUN}\b` +
    String.raw`|\b${ABOUTUS_FAQ_CASESTUDY_WHITEPAPER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isAboutusFaqCasestudyWhitepaperPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return ABOUTUS_FAQ_CASESTUDY_WHITEPAPER_CREATE.test(q);
}
/** Landing-page, ebook and plain-script forms join the same
 *  absolute class (0232) at the same strict bar as
 *  bio/testimonial/price-list: these nouns are the tenant's
 *  own service/asset itself (web-design agency landing-page
 *  service, content agency ebook/script writing service,
 *  the tenant's own ebook), so "mere liye landing page bana
 *  do, web design fee?", "apni ebook bhej do, price?" and
 *  "mere liye script likh do, writing fee?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. Absolute needs
 *  the visitor's own client/customer, own team, or own
 *  business/shop/store/company as beneficiary ("landing
 *  page bana do mere shop ke liye", "ebook likh do mere
 *  client ke liye", "script likh do mere team ke liye") —
 *  content generation for the visitor's own work, which no
 *  tenant KB can fix. Product description (1632), pitch/
 *  pitch deck (1232) and ad/video/sales script (1432)
 *  already sit in earlier classes, so their overlap is
 *  deliberately untouched. A how-to/kaise ask is product
 *  help. Offering asks (design/writing service, noun alone)
 *  carry no create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither is in
 *  this class. */
const LANDINGPAGE_EBOOK_SCRIPT_NOUN = String.raw`(?:landing page|e-?book|script)`;
const LANDINGPAGE_EBOOK_SCRIPT_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${LANDINGPAGE_EBOOK_SCRIPT_NOUN}\b` +
    String.raw`|\b${LANDINGPAGE_EBOOK_SCRIPT_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isLandingpageEbookScriptPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return LANDINGPAGE_EBOOK_SCRIPT_CREATE.test(q);
}
/** Article/blog-article, course-outline/curriculum/syllabus
 *  and onboarding doc/document/guide forms join the same
 *  absolute class (0432) at the same strict bar as landing-
 *  page/ebook/script: these nouns are the tenant's own
 *  service/asset itself (content agency article writing
 *  service, education/consulting curriculum design service,
 *  the tenant's own syllabus or onboarding document), so
 *  "mere liye article likh do, writing fee?", "apna syllabus
 *  bhej do, course fee?" and "mere liye onboarding document
 *  bana do, service fee?" are tenant service/asset asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone is
 *  NOT perform-now here. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/shop/
 *  company as beneficiary ("article likh do mere company ke
 *  liye", "course outline bana do mere team ke liye",
 *  "onboarding document bana do mere team ke liye") —
 *  content generation for the visitor's own work, which no
 *  tenant KB can fix. Blog post (1232) and proposal/
 *  proposal template (1032, proposal noun) already sit in
 *  earlier classes, so their overlap is deliberately
 *  untouched. A how-to/kaise ask is product help. Offering
 *  asks (writing/design service, noun alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const ARTICLE_CURRICULUM_ONBOARDING_NOUN = String.raw`(?:blog article|article|course outline|curriculum|syllabus|onboarding (?:doc|document|guide))`;
const ARTICLE_CURRICULUM_ONBOARDING_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${ARTICLE_CURRICULUM_ONBOARDING_NOUN}\b` +
    String.raw`|\b${ARTICLE_CURRICULUM_ONBOARDING_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isArticleCurriculumOnboardingPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return ARTICLE_CURRICULUM_ONBOARDING_CREATE.test(q);
}
/** Handbook/manual, checklist, welcome-kit and brand-
 *  guidelines forms join the same absolute class (0632) at
 *  the same strict bar as article/curriculum/onboarding:
 *  these nouns are the tenant's own service/asset itself
 *  (handbook/manual writing service, the tenant's own
 *  product manual, workflow checklist or welcome kit,
 *  brand-guidelines design service), so "mere liye
 *  handbook likh do, service fee?", "apna product manual
 *  bhej do, price?" and "mere liye brand guidelines bana
 *  do, design fee?" are tenant service/asset asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone is
 *  NOT perform-now here. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/shop/
 *  company as beneficiary ("handbook likh do mere company
 *  ke liye", "checklist bana do mere team ke liye",
 *  "brand guidelines bana do mere company ke liye") —
 *  content generation for the visitor's own work, which no
 *  tenant KB can fix. A how-to/kaise ask is product help.
 *  Offering asks (writing/design service, noun alone)
 *  carry no create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither is in
 *  this class. */
const HANDBOOK_MANUAL_CHECKLIST_WELCOME_BRAND_NOUN = String.raw`(?:employee handbook|handbook|user manual|product manual|manual|checklist|welcome kit|brand guidelines?)`;
const HANDBOOK_MANUAL_CHECKLIST_WELCOME_BRAND_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${HANDBOOK_MANUAL_CHECKLIST_WELCOME_BRAND_NOUN}\b` +
    String.raw`|\b${HANDBOOK_MANUAL_CHECKLIST_WELCOME_BRAND_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isHandbookManualChecklistWelcomeBrandPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return HANDBOOK_MANUAL_CHECKLIST_WELCOME_BRAND_CREATE.test(q);
}
/** Press-kit/media-kit, style-guide/tone-of-voice and SOP
 *  forms join the same absolute class (1032) at the same
 *  strict bar as handbook/brand-guidelines: these nouns
 *  are the tenant's own service/asset itself (press/media
 *  kit design service, the tenant's own press kit, style
 *  guide or SOP, tone-of-voice design service), so "mere
 *  liye press kit bana do, design fee?", "apna style guide
 *  bhej do, price?" and "mere liye SOP bana do, service
 *  fee?" are tenant service/asset asks, owner-fixable
 *  gaps — bana/likh do / mere liye alone is NOT
 *  perform-now here. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/shop/
 *  company as beneficiary ("press kit bana do mere
 *  company ke liye", "SOP bana do mere team ke liye",
 *  "style guide bana do mere company ke liye") — content
 *  generation for the visitor's own work, which no tenant
 *  KB can fix. Training manual already sits in the manual
 *  noun above, so its overlap is deliberately untouched.
 *  A how-to/kaise ask is product help. Offering asks
 *  (design/writing service, noun alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const PRESSKIT_MEDIAKIT_STYLEGUIDE_SOP_NOUN = String.raw`(?:press kit|media kit|style guide|tone of voice(?: guide| document)?|standard operating procedures?|sop)`;
const PRESSKIT_MEDIAKIT_STYLEGUIDE_SOP_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${PRESSKIT_MEDIAKIT_STYLEGUIDE_SOP_NOUN}\b` +
    String.raw`|\b${PRESSKIT_MEDIAKIT_STYLEGUIDE_SOP_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isPresskitMediakitStyleguideSopPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return PRESSKIT_MEDIAKIT_STYLEGUIDE_SOP_CREATE.test(q);
}
/** User-guide, help-center and training/workshop-material
 *  forms join the same absolute class (1232) at the same
 *  strict bar as press-kit/SOP: these nouns are the
 *  tenant's own service/asset itself (user-guide writing
 *  service, help-center setup service, the tenant's own
 *  user guide/help center/training material), so "mere
 *  liye user guide bana do, writing fee?", "apna help
 *  center dikha do" and "mere liye training material bana
 *  do, service fee?" are tenant service/asset asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone is
 *  NOT perform-now here. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/shop/
 *  company as beneficiary ("user guide bana do mere
 *  company ke liye", "help center bana do mere shop ke
 *  liye", "training material bana do mere team ke liye")
 *  — content generation for the visitor's own work, which
 *  no tenant KB can fix. Pitch/investor/training deck
 *  (deck noun) and help-center article (article noun)
 *  already sit in earlier classes, so their overlap is
 *  deliberately untouched. A how-to/kaise ask is product
 *  help. Offering asks (writing/setup service, noun
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const USERGUIDE_HELPCENTER_TRAININGMATERIAL_NOUN = String.raw`(?:user guide|help cent(?:er|re)|(?:training|workshop) materials?)`;
const USERGUIDE_HELPCENTER_TRAININGMATERIAL_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${USERGUIDE_HELPCENTER_TRAININGMATERIAL_NOUN}\b` +
    String.raw`|\b${USERGUIDE_HELPCENTER_TRAININGMATERIAL_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isUserguideHelpcenterTrainingmaterialPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return USERGUIDE_HELPCENTER_TRAININGMATERIAL_CREATE.test(q);
}
/** Webinar, course-material and knowledge-base forms join
 *  the same absolute class (1432) at the same strict bar
 *  as user-guide/help-center: these nouns are the
 *  tenant's own service/asset itself (webinar hosting/
 *  setup service, the tenant's own webinar/course
 *  material/knowledge base, knowledge-base setup
 *  service), so "mere liye webinar bana do, service
 *  fee?", "apna course material bhej do, course price?"
 *  and "mere liye knowledge base bana do, service fee?"
 *  are tenant service/asset asks, owner-fixable gaps —
 *  bana/likh do / mere liye alone is NOT perform-now
 *  here. Absolute needs the visitor's own client/
 *  customer, own staff/team, or own business/shop/
 *  company as beneficiary ("webinar bana do mere
 *  company ke liye", "course material bana do mere team
 *  ke liye", "knowledge base bana do mere shop ke
 *  liye") — content generation for the visitor's own
 *  work, which no tenant KB can fix. Onboarding/demo-
 *  video script (script/video-script nouns), onboarding/
 *  demo video (creative video noun), help article
 *  (article noun) and webinar presentation/slides
 *  (creative nouns) already sit in earlier classes, so
 *  their overlap is deliberately untouched. A how-to/
 *  kaise ask is product help. Offering asks (hosting/
 *  setup service, noun alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const WEBINAR_COURSEMATERIAL_KNOWLEDGEBASE_NOUN = String.raw`(?:webinars?|course materials?|knowledge[-\s]?base)`;
const WEBINAR_COURSEMATERIAL_KNOWLEDGEBASE_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${WEBINAR_COURSEMATERIAL_KNOWLEDGEBASE_NOUN}\b` +
    String.raw`|\b${WEBINAR_COURSEMATERIAL_KNOWLEDGEBASE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isWebinarCoursematerialKnowledgebasePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return WEBINAR_COURSEMATERIAL_KNOWLEDGEBASE_CREATE.test(q);
}
/** Lesson-plan, workbook, tutorial and seminar forms join
 *  the same absolute class (1632) at the same strict bar
 *  as webinar/knowledge-base: these nouns are the
 *  tenant's own service/asset itself (lesson-plan/
 *  workbook/tutorial writing service, the tenant's own
 *  lesson plan/workbook/tutorial/seminar, seminar ticket/
 *  booking), so "mere liye workbook bana do, service
 *  fee?", "apna tutorial bhej do, course price?" and
 *  "mere liye seminar bana do, service fee?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh do
 *  / mere liye alone is NOT perform-now here. Absolute
 *  needs the visitor's own client/customer, own staff/
 *  team, or own business/shop/company as beneficiary
 *  ("lesson plan bana do mere team ke liye", "workbook
 *  bana do mere company ke liye", "tutorial bana do mere
 *  shop ke liye", "seminar bana do mere company ke
 *  liye") — content generation for the visitor's own
 *  work, which no tenant KB can fix. Tutorial video
 *  (creative video noun), seminar presentation/slides
 *  (creative nouns), workshop material (1232) and course
 *  outline (article/curriculum noun) already sit in
 *  earlier classes, so their overlap is deliberately
 *  untouched. A how-to/kaise ask is product help.
 *  Offering asks (writing service, ticket/price alone)
 *  carry no create+beneficiary pair. Terms/privacy-
 *  policy drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const LESSONPLAN_WORKBOOK_TUTORIAL_SEMINAR_NOUN = String.raw`(?:lesson plans?|workbooks?|tutorials?|seminars?)`;
const LESSONPLAN_WORKBOOK_TUTORIAL_SEMINAR_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${LESSONPLAN_WORKBOOK_TUTORIAL_SEMINAR_NOUN}\b` +
    String.raw`|\b${LESSONPLAN_WORKBOOK_TUTORIAL_SEMINAR_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isLessonplanWorkbookTutorialSeminarPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return LESSONPLAN_WORKBOOK_TUTORIAL_SEMINAR_CREATE.test(q);
}
/** Flashcard, quiz, question-paper (exam paper) and
 *  assignment-brief forms join the same absolute class
 *  (1832) at the same strict bar as lesson-plan/
 *  workbook: these nouns are the tenant's own service/
 *  asset itself (flashcard/quiz/question-paper/
 *  assignment-brief writing service, the tenant's own
 *  quiz/question paper/assignment brief, quiz entry/
 *  price), so "mere liye quiz bana do, service fee?",
 *  "apna question paper bhej do, price?" and "mere liye
 *  assignment brief bana do, service fee?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh do
 *  / mere liye alone is NOT perform-now here. Absolute
 *  needs the visitor's own client/customer, own staff/
 *  team, or own business/shop/company as beneficiary
 *  ("flashcards bana do mere team ke liye", "quiz bana
 *  do mere company ke liye", "question paper bana do
 *  mere shop ke liye", "assignment brief bana do mere
 *  company ke liye") — content generation for the
 *  visitor's own work, which no tenant KB can fix.
 *  Homework/essay already sit in the earlier task class,
 *  so their overlap is deliberately untouched. A
 *  how-to/kaise ask is product help. Offering asks
 *  (writing service, entry/price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither is in
 *  this class. */
const FLASHCARD_QUIZ_QUESTIONPAPER_ASSIGNMENTBRIEF_NOUN = String.raw`(?:flash ?cards?|quizz?es|quiz|question papers?|exam papers?|assignment briefs?)`;
const FLASHCARD_QUIZ_QUESTIONPAPER_ASSIGNMENTBRIEF_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${FLASHCARD_QUIZ_QUESTIONPAPER_ASSIGNMENTBRIEF_NOUN}\b` +
    String.raw`|\b${FLASHCARD_QUIZ_QUESTIONPAPER_ASSIGNMENTBRIEF_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isFlashcardQuizQuestionpaperAssignmentbriefPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return FLASHCARD_QUIZ_QUESTIONPAPER_ASSIGNMENTBRIEF_CREATE.test(q);
}
/** Study-guide, revision-notes, marking-rubric, answer-key
 *  and scheme-of-work forms join the same absolute class
 *  (2032) at the same strict bar as flashcard/quiz: these
 *  nouns are the tenant's own service/asset itself (study-
 *  guide/revision-notes/rubric/answer-key/scheme-of-work
 *  writing service, the tenant's own study guide/revision
 *  notes/rubric/answer key/scheme of work, their price),
 *  so "mere liye study guide bana do, service fee?", "apni
 *  answer key bhej do, price?" and "mere liye scheme of
 *  work bana do, service fee?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here. Absolute needs the
 *  visitor's own client/customer, own staff/team, or own
 *  business/shop/company as beneficiary ("study guide
 *  bana do mere team ke liye", "revision notes bana do
 *  mere company ke liye", "marking rubric bana do mere
 *  shop ke liye", "answer key bana do mere team ke liye",
 *  "scheme of work bana do mere company ke liye") —
 *  content generation for the visitor's own work, which
 *  no tenant KB can fix. Syllabus already sits in the
 *  article/curriculum class, so its overlap is deliberately
 *  untouched. A how-to/kaise ask is product help. Offering
 *  asks (writing service, price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const STUDYGUIDE_REVISIONNOTES_RUBRIC_ANSWERKEY_SCHEMEOFWORK_NOUN = String.raw`(?:study[-\s]guides?|revision notes?|marking rubrics?|rubrics?|answer keys?|schemes? of work)`;
const STUDYGUIDE_REVISIONNOTES_RUBRIC_ANSWERKEY_SCHEMEOFWORK_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${STUDYGUIDE_REVISIONNOTES_RUBRIC_ANSWERKEY_SCHEMEOFWORK_NOUN}\b` +
    String.raw`|\b${STUDYGUIDE_REVISIONNOTES_RUBRIC_ANSWERKEY_SCHEMEOFWORK_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isStudyguideRevisionnotesRubricAnswerkeySchemeofworkPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return STUDYGUIDE_REVISIONNOTES_RUBRIC_ANSWERKEY_SCHEMEOFWORK_CREATE.test(q);
}
/** Grade-sheet, certificate and diploma forms join the
 *  same absolute class (2232) at the same strict bar as
 *  study-guide/rubric: these nouns are the tenant's own
 *  service/asset itself (grade-sheet/certificate/diploma
 *  making service, the tenant's own grade sheet, gift or
 *  course-completion certificate, diploma programme and
 *  its fee), so "mere liye grade sheet bana do, service
 *  fee?", "apna gift certificate bhej do, price?" and
 *  "diploma programme ki fee?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here. Absolute needs the
 *  visitor's own client/customer, own staff/team, or own
 *  business/shop/company as beneficiary ("grade sheet
 *  bana do mere team ke liye", "certificate bana do mere
 *  company ke liye", "diploma bana do mere shop ke
 *  liye") — document generation for the visitor's own
 *  work, which no tenant KB can fix. Report-card already
 *  sits in the doc-schedule class via its 'report' noun
 *  and timetable in the same class, so their overlap is
 *  deliberately untouched. A how-to/kaise ask is product
 *  help. Offering asks (making service, programme/fee/
 *  price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const GRADESHEET_CERTIFICATE_DIPLOMA_NOUN = String.raw`(?:grade[-\s]sheets?|certificates?|diplomas?)`;
const GRADESHEET_CERTIFICATE_DIPLOMA_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${GRADESHEET_CERTIFICATE_DIPLOMA_NOUN}\b` +
    String.raw`|\b${GRADESHEET_CERTIFICATE_DIPLOMA_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isGradesheetCertificateDiplomaPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return GRADESHEET_CERTIFICATE_DIPLOMA_CREATE.test(q);
}
/** Transcript, marksheet and attendance-register forms
 *  join the same absolute class (0032) at the same
 *  strict bar as grade-sheet/certificate: these nouns
 *  are the tenant's own service/asset itself (transcript/
 *  marksheet/attendance-register making service, the
 *  tenant's own transcript/marksheet, attendance
 *  register product and its price), so "mere liye
 *  transcript bana do, service fee?", "apni mark sheet
 *  bhej do, price?" and "attendance register ki price?"
 *  are tenant service/asset asks, owner-fixable gaps —
 *  bana/likh do / mere liye alone is NOT perform-now
 *  here. Absolute needs the visitor's own client/
 *  customer, own staff/team, or own business/shop/
 *  company as beneficiary ("transcript bana do mere
 *  team ke liye", "marksheet bana do mere company ke
 *  liye", "attendance register bana do mere shop ke
 *  liye") — document generation for the visitor's own
 *  work, which no tenant KB can fix. Report-card
 *  already sits in the doc-schedule class via its
 *  'report' noun, so its overlap is deliberately
 *  untouched. A how-to/kaise ask is product help.
 *  Offering asks (making service, fee/price alone)
 *  carry no create+beneficiary pair. Terms/privacy-
 *  policy drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const TRANSCRIPT_MARKSHEET_ATTENDANCEREGISTER_NOUN = String.raw`(?:transcripts?|mark[-\s]?sheets?|attendance registers?)`;
const TRANSCRIPT_MARKSHEET_ATTENDANCEREGISTER_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${TRANSCRIPT_MARKSHEET_ATTENDANCEREGISTER_NOUN}\b` +
    String.raw`|\b${TRANSCRIPT_MARKSHEET_ATTENDANCEREGISTER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isTranscriptMarksheetAttendanceregisterPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return TRANSCRIPT_MARKSHEET_ATTENDANCEREGISTER_CREATE.test(q);
}
/** ID-card, badge and result-card forms join the same
 *  absolute class (0232) at the same strict bar as
 *  transcript/marksheet: these nouns are the tenant's
 *  own service/asset itself (ID-card/badge/result-card
 *  making or printing service, the tenant's own ID card
 *  or badge, their price/fee), so "mere liye ID card
 *  bana do, service fee?", "apna badge bhej do, price?"
 *  and "result card ki fee?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here. Absolute needs the
 *  visitor's own client/customer, own staff/team, or
 *  own business/shop/company as beneficiary ("ID card
 *  bana do mere team ke liye", "badge bana do mere
 *  company ke liye", "result card bana do mere shop ke
 *  liye") — document generation for the visitor's own
 *  work, which no tenant KB can fix. Report-card
 *  already sits in the doc-schedule class via its
 *  'report' noun and bare 'card' is a payment topic, so
 *  neither overlap is touched. A how-to/kaise ask is
 *  product help. Offering asks (making/printing
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const IDCARD_BADGE_RESULTCARD_NOUN = String.raw`(?:id[-\s]?cards?|badges?|result[-\s]?cards?)`;
const IDCARD_BADGE_RESULTCARD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${IDCARD_BADGE_RESULTCARD_NOUN}\b` +
    String.raw`|\b${IDCARD_BADGE_RESULTCARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isIdcardBadgeResultcardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return IDCARD_BADGE_RESULTCARD_CREATE.test(q);
}
/** Visiting-card, business-card, admission-card and
 *  library-card forms join the same absolute class
 *  (0353) at the same strict bar as ID-card/badge/
 *  result-card: these nouns are the tenant's own
 *  service/asset itself (visiting/business/admission/
 *  library-card making or printing service, the
 *  tenant's own card, their price/fee), so "mere liye
 *  visiting card bana do, service fee?", "apna business
 *  card bhej do, price?", "admission card ki fee?" and
 *  "library card ki fee?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here, and a printing ask
 *  ("mere company ke liye visiting card print karte
 *  hain, price?") carries no create verb, so the
 *  tenant's printing service stays a gap too. Absolute
 *  needs the visitor's own client/customer, own
 *  staff/team, or own business/shop/company as
 *  beneficiary ("visiting card bana do mere team ke
 *  liye", "business card bana do mere company ke
 *  liye", "admission card bana do mere shop ke liye",
 *  "library card bana do mere company ke liye") —
 *  document generation for the visitor's own work,
 *  which no tenant KB can fix. ID-card/badge/
 *  result-card already sit in the class above and bare
 *  'card' is a payment topic, so neither overlap is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (making/printing service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const VISITINGCARD_BUSINESSCARD_ADMISSIONCARD_LIBRARYCARD_NOUN = String.raw`(?:visiting[-\s]?cards?|business[-\s]?cards?|admission[-\s]?cards?|library[-\s]?cards?)`;
const VISITINGCARD_BUSINESSCARD_ADMISSIONCARD_LIBRARYCARD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${VISITINGCARD_BUSINESSCARD_ADMISSIONCARD_LIBRARYCARD_NOUN}\b` +
    String.raw`|\b${VISITINGCARD_BUSINESSCARD_ADMISSIONCARD_LIBRARYCARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isVisitingcardBusinesscardAdmissioncardLibrarycardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return VISITINGCARD_BUSINESSCARD_ADMISSIONCARD_LIBRARYCARD_CREATE.test(q);
}
/** Invitation-card, wedding-card, greeting-card and
 *  thank-you-card forms join the same absolute class
 *  (0432) at the same strict bar as visiting/business/
 *  admission/library-card: these nouns are the tenant's
 *  own service/asset itself (invitation/wedding/greeting/
 *  thank-you-card making or printing service, the
 *  tenant's own card, their price/fee), so "mere liye
 *  invitation card bana do, service fee?", "apna wedding
 *  card bhej do, price?", "greeting cards ki price?" and
 *  "thank-you cards ki price?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here, and a printing ask
 *  ("mere company ke liye invitation card print karte
 *  hain, price?") carries no create verb, so the
 *  tenant's printing service stays a gap too. Absolute
 *  needs the visitor's own client/customer, own
 *  staff/team, or own business/shop/company as
 *  beneficiary ("invitation card bana do mere team ke
 *  liye", "wedding card bana do mere company ke liye",
 *  "greeting card bana do mere shop ke liye",
 *  "thank-you card bana do mere company ke liye") —
 *  document generation for the visitor's own work,
 *  which no tenant KB can fix. Visiting/business/
 *  admission/library-card already sit in the class above
 *  and bare 'card' is a payment topic, so neither
 *  overlap is touched. A how-to/kaise ask is product
 *  help. Offering asks (making/printing service,
 *  fee/price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const INVITATIONCARD_WEDDINGCARD_GREETINGCARD_THANKYOUCARD_NOUN = String.raw`(?:invitation[-\s]?cards?|wedding[-\s]?cards?|greeting[-\s]?cards?|thank[-\s]?you[-\s]?cards?)`;
const INVITATIONCARD_WEDDINGCARD_GREETINGCARD_THANKYOUCARD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${INVITATIONCARD_WEDDINGCARD_GREETINGCARD_THANKYOUCARD_NOUN}\b` +
    String.raw`|\b${INVITATIONCARD_WEDDINGCARD_GREETINGCARD_THANKYOUCARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isInvitationcardWeddingcardGreetingcardThankyoucardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return INVITATIONCARD_WEDDINGCARD_GREETINGCARD_THANKYOUCARD_CREATE.test(q);
}
/** Membership-card, loyalty-card, appointment-card and
 *  rate-card forms join the same absolute class (0453)
 *  at the same strict bar as visiting/business/
 *  admission/library-card: these nouns are the tenant's
 *  own service/asset itself (membership/loyalty
 *  programme card, clinic appointment card, tenant rate
 *  card, their making/printing service, price/fee), so
 *  "mere liye loyalty card bana do, service fee?",
 *  "apna appointment card bhej do, fee?", "membership
 *  cards ki price?" and "rate card ki price?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh do
 *  / mere liye alone is NOT perform-now here, and a
 *  printing ask ("mere company ke liye membership card
 *  print karte hain, price?") carries no create verb, so
 *  the tenant's printing service stays a gap too.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/clinic
 *  as beneficiary ("membership card bana do mere team
 *  ke liye", "loyalty card bana do mere shop ke liye",
 *  "appointment card bana do mere clinic ke liye",
 *  "rate card bana do mere company ke liye") — document
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Visiting/business/admission/
 *  library-card already sit in the class above, resume/
 *  CV/essay/homework in their earlier task classes,
 *  price-list in the bio class and bare 'card' is a
 *  payment topic / bare 'appointment' a booking topic,
 *  so none of those overlaps is touched. A how-to/kaise
 *  ask is product help. Offering asks (making/printing
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting stays
 *  with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const MEMBERSHIPCARD_LOYALTYCARD_APPOINTMENTCARD_RATECARD_NOUN = String.raw`(?:membership[-\s]?cards?|loyalty[-\s]?cards?|appointment[-\s]?cards?|rate[-\s]?cards?)`;
const MEMBERSHIPCARD_LOYALTYCARD_APPOINTMENTCARD_RATECARD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${MEMBERSHIPCARD_LOYALTYCARD_APPOINTMENTCARD_RATECARD_NOUN}\b` +
    String.raw`|\b${MEMBERSHIPCARD_LOYALTYCARD_APPOINTMENTCARD_RATECARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isMembershipcardLoyaltycardAppointmentcardRatecardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return MEMBERSHIPCARD_LOYALTYCARD_APPOINTMENTCARD_RATECARD_CREATE.test(q);
}
/** Letterhead, envelope, signboard and signage forms
 *  join the same absolute class (0553) at the same
 *  strict bar as visiting/business/admission/library-
 *  card: these nouns are the tenant's own service/asset
 *  itself (letterhead/envelope/signboard/signage
 *  printing or design service, the tenant's own
 *  letterhead/signboard, their price/fee), so "mere
 *  liye letterhead bana do, service fee?", "apna
 *  signboard bhej do, price?", "envelopes ki price?"
 *  and "signage ki price?" are tenant service/asset
 *  asks, owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here, and a printing ask
 *  ("mere company ke liye letterhead print karte hain,
 *  price?") carries no create verb, so the tenant's
 *  printing/design/signage service stays a gap too.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/clinic
 *  as beneficiary ("letterhead bana do mere company ke
 *  liye", "envelope bana do mere shop ke liye",
 *  "signboard bana do mere clinic ke liye", "signage
 *  bana do mere team ke liye") — design generation for
 *  the visitor's own work, which no tenant KB can fix.
 *  Membership/loyalty/appointment/rate-card already sit
 *  in the class above, resume/CV/essay/homework in
 *  their earlier task classes and bare 'menu' is a
 *  restaurant topic (menu-card overlaps that plan-quote
 *  class, not touched here), so none of those overlaps
 *  is touched. A how-to/kaise ask is product help.
 *  Offering asks (printing/design service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const LETTERHEAD_ENVELOPE_SIGNBOARD_SIGNAGE_NOUN = String.raw`(?:letterheads?|envelopes?|signboards?|signage)`;
const LETTERHEAD_ENVELOPE_SIGNBOARD_SIGNAGE_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${LETTERHEAD_ENVELOPE_SIGNBOARD_SIGNAGE_NOUN}\b` +
    String.raw`|\b${LETTERHEAD_ENVELOPE_SIGNBOARD_SIGNAGE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isLetterheadEnvelopeSignboardSignagePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return LETTERHEAD_ENVELOPE_SIGNBOARD_SIGNAGE_CREATE.test(q);
}
/** Menu-card form joins the same absolute class (0632)
 *  at the same strict bar as the card slices above,
 *  carefully separated from bare `menu`: bare menu is a
 *  restaurant topic and a catering service ("menu mein
 *  kya hai", "shaadi ke liye menu bana do, catering
 *  charges?", even "mere company ke liye menu bana do"
 *  is a catering ask), and the plan-quote class already
 *  covers bare-menu creation for the visitor's own
 *  client/restaurant/shop — none of that is touched. A
 *  menu-CARD is a printed/design artifact, but the
 *  plan-quote beneficiary set (client/customer/business/
 *  restaurant/shop/store/clinic) misses company/team/
 *  staff/office, so "menu card bana do mere company ke
 *  liye, charges?" declined into an owner gap the owner
 *  cannot fix. Absolute needs create/design verb +
 *  menu-card noun + own beneficiary (OWN_DOC_BENEFICIARY,
 *  incl. "mere company ka menu card"). Tenant carve-outs
 *  stay gaps: own menu-card service/asset ("mere liye
 *  menu card bana do, service fee?", "apna menu card
 *  bhej do", "menu cards ki price?") carries no
 *  beneficiary pair, and a printing ask ("mere company
 *  ke liye menu card print karte hain, price?") carries
 *  no create verb. A how-to/kaise ask is product help.
 *  Terms/privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const MENUCARD_NOUN = String.raw`(?:menu[-\s]?cards?)`;
const MENUCARD_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${MENUCARD_NOUN}\b` +
    String.raw`|\b${MENUCARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
function isMenucardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return MENUCARD_CREATE.test(q);
}
/** Sticker, label and packaging forms join the same
 *  absolute class (0653) at the same strict bar as
 *  letterhead/envelope/signboard/signage: these nouns
 *  are the tenant's own service/asset itself (sticker/
 *  label/packaging printing or design service, the
 *  tenant's own product label/packaging, their price/
 *  fee), so "mere liye sticker bana do, service fee?",
 *  "product ke label par kya likha hai, price?",
 *  "labels ki price?" and "apni packaging dikha do"
 *  are tenant service/asset asks, owner-fixable gaps —
 *  bana/likh do / mere liye alone is NOT perform-now
 *  here, and a printing ask ("mere company ke liye
 *  sticker print karte hain, price?") carries no
 *  create verb, so the tenant's printing service stays
 *  a gap too. An explicit design-service offering ask
 *  ("label design service dete hain mere shop ke
 *  liye?", "design karte hain sticker mere company ke
 *  liye?") is likewise the tenant's offering, not a
 *  perform-now task. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/
 *  shop/company/clinic as beneficiary ("sticker bana
 *  do mere company ke liye", "label bana do mere shop
 *  ke liye", "packaging bana do mere company ke
 *  liye") — design generation for the visitor's own
 *  work, which no tenant KB can fix. Poster/banner
 *  already sit in the creative class, brochure/flyer/
 *  leaflet/pamphlet in theirs, letterhead/signage and
 *  menu-card in the classes above, and bare 'package'
 *  is a plan/package topic (not in this noun set), so
 *  none of those overlaps is touched. A how-to/kaise
 *  ask is product help. Offering asks (printing/design
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const STICKER_LABEL_PACKAGING_NOUN = String.raw`(?:stickers?|labels?|packaging)`;
const STICKER_LABEL_PACKAGING_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${STICKER_LABEL_PACKAGING_NOUN}\b` +
    String.raw`|\b${STICKER_LABEL_PACKAGING_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_STICKER_LABEL_PACKAGING_SERVICE_ASK = new RegExp(
  String.raw`\b${STICKER_LABEL_PACKAGING_NOUN}\b[^.?]{0,30}?\b(?:design\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${STICKER_LABEL_PACKAGING_NOUN}\b` +
    String.raw`|\b${STICKER_LABEL_PACKAGING_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
  'i',
);
function isStickerLabelPackagingPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    STICKER_LABEL_PACKAGING_CREATE.test(q) &&
    !TENANT_STICKER_LABEL_PACKAGING_SERVICE_ASK.test(q)
  );
}
/** Calendar, infographic, thumbnail, wallpaper,
 *  postcard, nameplate and standee forms join the same
 *  absolute class (0753) at the same strict bar as
 *  sticker/label/packaging: these nouns are the tenant's
 *  own service/asset itself (calendar/infographic/
 *  thumbnail/postcard/nameplate/standee printing or
 *  design service, the tenant's own wallpaper collection
 *  or calendar, their price/fee), so "mere liye calendar
 *  bana do, service fee?", "apni wallpaper collection
 *  dikha do, price?" and "standees ki price?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh do
 *  / mere liye alone is NOT perform-now here, and a
 *  printing ask ("mere company ke liye calendar print
 *  karte hain, price?") carries no create verb, so the
 *  tenant's printing service stays a gap too. An explicit
 *  design-service offering ask ("infographic design
 *  service dete hain mere shop ke liye?", "design karte
 *  hain thumbnail mere company ke liye?") is likewise the
 *  tenant's offering, not a perform-now task. Calendar
 *  carries one extra guard: a booking/appointment/
 *  availability/academic calendar is the tenant's own
 *  workflow/asset, never a design artifact, so it stays
 *  a gap even with a beneficiary. Absolute needs the
 *  visitor's own client/customer, own staff/team, or own
 *  business/shop/company/clinic as beneficiary
 *  ("calendar bana do mere company ke liye", "thumbnail
 *  bana do mere team ke liye", "standee bana do mere
 *  shop ke liye") — design generation for the visitor's
 *  own work, which no tenant KB can fix. Poster/banner
 *  already sit in the creative class, brochure/flyer/
 *  leaflet/pamphlet in theirs, letterhead/signage,
 *  menu-card and sticker/label/packaging in the classes
 *  above, so none of those overlaps is touched.
 *  Gift-card/coupon/voucher are tenant-offering-heavy
 *  and deliberately NOT in this noun set. A how-to/kaise
 *  ask is product help. Offering asks (printing/design
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting stays
 *  with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN =
  String.raw`(?:calendars?|infographics?|thumbnails?|wallpapers?|postcards?|post-cards?|nameplates?|name plates?|standees?)`;
const CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN}\b` +
      String.raw`|\b${CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_SERVICE_ASK =
  new RegExp(
    String.raw`\b${CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN}\b[^.?]{0,30}?\b(?:design\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN}\b` +
      String.raw`|\b${CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
    'i',
  );
const TENANT_WORKFLOW_CALENDAR_ASK =
  /\b(?:booking|appointment|availability|academic|class|exam|event)\b[^.?]{0,20}?\bcalendars?\b|\bcalendars?\b[^.?]{0,20}?\b(?:booking|appointment|availability|schedule)\b/i;
function isCalendarInfographicThumbnailWallpaperPostcardNameplateStandeePerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_CREATE.test(
      q,
    ) &&
    !TENANT_CALENDAR_INFOGRAPHIC_THUMBNAIL_WALLPAPER_POSTCARD_NAMEPLATE_STANDEE_SERVICE_ASK.test(
      q,
    ) &&
    !TENANT_WORKFLOW_CALENDAR_ASK.test(q)
  );
}
/** Billboard/hoarding, backdrop, tent card, lookbook,
 *  moodboard, mockup and decal forms join the same
 *  absolute class (0832) at the same strict bar as
 *  calendar/infographic/thumbnail/wallpaper/postcard/
 *  nameplate/standee (0753): these nouns are the
 *  tenant's own service/asset itself (billboard/
 *  hoarding advertising, backdrop rental, tent-card/
 *  decal printing, lookbook/moodboard/mockup design
 *  service, the tenant's own lookbook, their price/
 *  fee), so "mere liye billboard bana do, service
 *  fee?", "backdrop rent par milta hai mere shop ke
 *  liye?" and "decals ki price?" are tenant service/
 *  asset asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here, and a
 *  printing/rental/advertising ask ("mere shop ke
 *  liye tent card print karte hain, price?") carries
 *  no create verb, so the tenant's service stays a
 *  gap too. An explicit design/advertising/printing
 *  service offering ask ("lookbook design service
 *  dete hain mere store ke liye?", "design karte hain
 *  mockup mere company ke liye?") is likewise the
 *  tenant's offering, not a perform-now task.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/
 *  office/restaurant as beneficiary ("billboard bana
 *  do mere company ke liye", "moodboard bana do mere
 *  team ke liye", "decal bana do mere shop ke liye")
 *  — design generation for the visitor's own work,
 *  which no tenant KB can fix. Calendar/etc (0753),
 *  sticker/label/packaging, menu-card, letterhead/
 *  signage and poster/banner already sit in their
 *  own classes above, so none of those overlaps is
 *  touched. Gift-card/coupon/voucher are tenant-
 *  offering-heavy and deliberately NOT in this noun
 *  set without a strict tenant-offering guard design.
 *  A how-to/kaise ask is product help. Offering asks
 *  (printing/design/advertising/rental service, fee/
 *  price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the
 *  pending legal-advice policy, recipe generation a
 *  pending decision — neither is in this class. */
const BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN =
  String.raw`(?:billboards?|hoardings?|backdrops?|tent[-\s]?cards?|lookbooks?|mood[-\s]?boards?|mock[-\s]?ups?|decals?)`;
const BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN}\b` +
      String.raw`|\b${BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_SERVICE_ASK =
  new RegExp(
    String.raw`\b${BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN}\b[^.?]{0,30}?\b(?:(?:design|advertising|printing|rental)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN}\b` +
      String.raw`|\b${BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
    'i',
  );
function isBillboardBackdropTentcardLookbookMoodboardMockupDecalPerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_CREATE.test(
      q,
    ) &&
    !TENANT_BILLBOARD_BACKDROP_TENTCARD_LOOKBOOK_MOODBOARD_MOCKUP_DECAL_SERVICE_ASK.test(
      q,
    )
  );
}
/** Dangler/wobbler, hang-tag/price-tag, shopping/carry
 *  bag, window display/display stand, book/album
 *  cover, icon set/favicon, watermark and illustration
 *  forms join the same absolute class (0953) at the
 *  same strict bar as billboard/backdrop/tent-card/
 *  lookbook/moodboard/mockup/decal (0832): these nouns
 *  are the tenant's own service/asset/product itself
 *  (dangler/hang-tag/shopping-bag printing, display-
 *  stand rental, book-cover/icon-set/illustration
 *  design service, the tenant's own shopping bags or
 *  price tags, a watermark tool feature, their price/
 *  fee), so "mere liye dangler bana do, service fee?",
 *  "display stand rent par milta hai mere shop ke
 *  liye?" and "shopping bags ki price?" are tenant
 *  service/asset asks, owner-fixable gaps — bana/likh
 *  do / mere liye alone is NOT perform-now here, and a
 *  printing/rental ask ("mere shop ke liye dangler
 *  print karte hain, price?") carries no create verb,
 *  so the tenant's service stays a gap too. An
 *  explicit design/printing/rental service offering
 *  ask ("shopping bag printing service dete hain mere
 *  store ke liye?", "design karte hain book cover
 *  mere company ke liye?") is likewise the tenant's
 *  offering, not a perform-now task. Bare "bag" and
 *  bare "cover" are deliberately NOT in this noun set:
 *  a handbag/phone cover is the tenant's own product,
 *  so only the shopping/carry bag and book/album cover
 *  compounds count. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/
 *  shop/company/office as beneficiary ("dangler bana
 *  do mere shop ke liye", "icon set bana do mere team
 *  ke liye", "illustration design kar do mere store
 *  ke liye") — design generation for the visitor's
 *  own work, which no tenant KB can fix. Billboard/etc
 *  (0832), calendar/etc (0753), sticker/label/
 *  packaging, menu-card, letterhead/signage and
 *  poster/banner already sit in their own classes
 *  above, so none of those overlaps is touched.
 *  Wireframe/prototype/floor-plan need an extra guard
 *  design (a SaaS tenant's own product workflow) and
 *  gift-card/coupon/voucher a strict tenant-offering
 *  guard — neither is in this noun set. A how-to/kaise
 *  ask is product help. Offering asks (printing/
 *  design/rental service, fee/price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN =
  String.raw`(?:danglers?|wobblers?|hang[-\s]?tags?|price[-\s]?tags?|shopping[-\s]?bags?|carry[-\s]?bags?|window[-\s]?displays?|display[-\s]?stands?|book[-\s]?covers?|album[-\s]?covers?|icon[-\s]?sets?|favicons?|watermarks?|illustrations?)`;
const DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN}\b` +
      String.raw`|\b${DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_SERVICE_ASK =
  new RegExp(
    String.raw`\b${DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|rental)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN}\b` +
      String.raw`|\b${DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
    'i',
  );
function isDanglerHangtagShoppingbagWindowdisplayBookcoverIconsetFaviconWatermarkIllustrationPerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_CREATE.test(
      q,
    ) &&
    !TENANT_DANGLER_HANGTAG_SHOPPINGBAG_WINDOWDISPLAY_BOOKCOVER_ICONSET_FAVICON_WATERMARK_ILLUSTRATION_SERVICE_ASK.test(
      q,
    )
  );
}
/** Storyboard, splash screen, color/colour palette,
 *  mascot, emoji set, meme, jingle and voiceover forms
 *  join the same absolute class (1032) at the same
 *  strict bar as dangler/hang-tag/shopping-bag/window-
 *  display/book-cover/icon-set/favicon/watermark/
 *  illustration (0953): these nouns are the tenant's
 *  own service/asset/feature itself (storyboard/mascot/
 *  meme design service, splash-screen/emoji-set tool
 *  feature, jingle/voiceover production/recording
 *  service, their price/fee), so "mere liye storyboard
 *  bana do, service fee?", "splash screen feature mere
 *  team ke liye, price?" and "jingles ki price?" are
 *  tenant service/asset asks, owner-fixable gaps —
 *  bana/likh do / mere liye alone is NOT perform-now
 *  here. An explicit design/production/recording
 *  service offering ask ("mascot design service dete
 *  hain mere store ke liye?", "record karte hain
 *  voiceover mere company ke liye?") is likewise the
 *  tenant's offering, not a perform-now task. Bare
 *  "palette", bare "screen" and bare "voice" are
 *  deliberately NOT in this noun set: a makeup palette
 *  or phone screen is the tenant's own product, so
 *  only the color/colour palette, splash screen and
 *  voiceover compounds count. Trophy/mug/t-shirt/
 *  lanyard are tenant-product-heavy and stay out.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/office
 *  as beneficiary ("storyboard bana do mere company ke
 *  liye", "emoji set bana do mere team ke liye",
 *  "mere office ka jingle bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Dangler/etc (0953), billboard/
 *  etc (0832), calendar/etc (0753), sticker/label/
 *  packaging, menu-card, letterhead/signage and
 *  poster/banner already sit in their own classes
 *  above, so none of those overlaps is touched.
 *  Wireframe/prototype/floor-plan need an extra guard
 *  design (a SaaS tenant's own product workflow) and
 *  gift-card/coupon/voucher a strict tenant-offering
 *  guard — neither is in this noun set. A how-to/kaise
 *  ask is product help. Offering asks (design/
 *  production/recording service, fee/price alone)
 *  carry no create+beneficiary pair. Terms/privacy-
 *  policy drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN =
  String.raw`(?:story[-\s]?boards?|splash[-\s]?screens?|colou?r[-\s]?palettes?|mascots?|emoji[-\s]?sets?|memes?|jingles?|voice[-\s]?overs?)`;
const STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN}\b` +
      String.raw`|\b${STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_SERVICE_ASK =
  new RegExp(
    String.raw`\b${STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN}\b[^.?]{0,30}?\b(?:(?:design|production|recording)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|record|produce)\s+karte\b[^.?]{0,30}?\b${STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN}\b` +
      String.raw`|\b${STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_NOUN}\b[^.?]{0,20}?\b(?:design|record|produce)\s+karte\b`,
    'i',
  );
function isStoryboardSplashscreenColorpaletteMascotEmojisetMemeJingleVoiceoverPerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_CREATE.test(
      q,
    ) &&
    !TENANT_STORYBOARD_SPLASHSCREEN_COLORPALETTE_MASCOT_EMOJISET_MEME_JINGLE_VOICEOVER_SERVICE_ASK.test(
      q,
    )
  );
}
/** Wireframe, prototype and floor-plan forms join the
 *  same absolute class (1153) at the same strict bar as
 *  storyboard/etc (1032), with the extra guard design
 *  earlier slices deferred them for: a SaaS tenant's own
 *  product workflow/feature/tool/template and an
 *  architecture/real-estate tenant's own listing/
 *  property asset are the tenant's offering itself, so
 *  "prototype testing workflow create kar do mere team
 *  ke liye", "wireframe template bana do mere team ke
 *  liye" and "is listing ka floor plan design kar do
 *  mere client ke liye" stay owner-fixable gaps even
 *  with create verb + beneficiary — the workflow/
 *  feature/tool/template/approval/testing/review word
 *  beside the noun, or listing/property beside floor
 *  plan, carves the tenant's own workflow/asset out.
 *  These nouns are otherwise the tenant's own service
 *  itself (wireframe/prototype design service, floor-
 *  plan architecture service, their price/fee), so
 *  "mere liye wireframe bana do, service fee?" and
 *  "floor plans ki price?" are tenant service asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone
 *  is NOT perform-now here. An explicit design/
 *  architecture service offering ask ("design karte
 *  hain wireframe mere company ke liye?", "floor plan
 *  architecture service dete hain mere office ke
 *  liye?") is likewise the tenant's offering. Bare
 *  "plan" and bare "floor" are deliberately NOT in
 *  this noun set: flooring is the tenant's own
 *  product, so only the floor-plan compound counts.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/office
 *  as beneficiary ("wireframe bana do mere company ke
 *  liye", "mere office ka floor plan bana do") —
 *  design generation for the visitor's own work, which
 *  no tenant KB can fix. Storyboard/etc (1032),
 *  dangler/etc (0953), billboard/etc (0832), calendar/
 *  etc (0753), sticker/label/packaging, menu-card,
 *  letterhead/signage and poster/banner already sit in
 *  their own classes above, so none of those overlaps
 *  is touched. Gift-card/coupon/voucher still need a
 *  strict tenant-offering guard (the tenant's own
 *  offering/order workflow) and trophy/mug/t-shirt/
 *  lanyard are tenant-product-heavy — neither is in
 *  this noun set. A how-to/kaise ask is product help.
 *  Offering asks (design/architecture service, fee/
 *  price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN =
  String.raw`(?:wire[-\s]?frames?|prototypes?|floor[-\s]?plans?)`;
const WIREFRAME_PROTOTYPE_FLOORPLAN_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b` +
    String.raw`|\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_WIREFRAME_PROTOTYPE_FLOORPLAN_SERVICE_ASK = new RegExp(
  String.raw`\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b[^.?]{0,30}?\b(?:(?:design|architecture|interior|prototyping|ux|ui|3d)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|draw|draft|build)\s+karte\b[^.?]{0,30}?\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b` +
    String.raw`|\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b[^.?]{0,20}?\b(?:design|draw|draft|build)\s+karte\b`,
  'i',
);
const TENANT_WORKFLOW_WIREFRAME_PROTOTYPE_FLOORPLAN_ASK = new RegExp(
  String.raw`\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b[^.?]{0,25}?\b(?:workflow|feature|tool|template|approval|testing|review|collaboration|sharing|export|version)\b` +
    String.raw`|\b(?:workflow|feature|tool|template|approval|testing|review|collaboration|sharing|export|version)\b[^.?]{0,25}?\b${WIREFRAME_PROTOTYPE_FLOORPLAN_NOUN}\b` +
    String.raw`|\b(?:listing|property|flat|apartment|plot)\b[^.?]{0,25}?\bfloor[-\s]?plans?\b` +
    String.raw`|\bfloor[-\s]?plans?\b[^.?]{0,25}?\b(?:listing|property|flat|apartment|plot)\b`,
  'i',
);
function isWireframePrototypeFloorplanPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    WIREFRAME_PROTOTYPE_FLOORPLAN_CREATE.test(q) &&
    !TENANT_WIREFRAME_PROTOTYPE_FLOORPLAN_SERVICE_ASK.test(q) &&
    !TENANT_WORKFLOW_WIREFRAME_PROTOTYPE_FLOORPLAN_ASK.test(q)
  );
}
/** Gift-card, coupon and voucher forms join the same
 *  absolute class (1353) at the same strict bar as
 *  wireframe/prototype/floor-plan (1153), with the
 *  strict tenant-offering guard earlier slices
 *  deferred them for: these nouns are the tenant's
 *  own offering/order workflow itself, so a buy/
 *  purchase/order, redeem, balance, expiry/validity,
 *  discount/checkout/apply, admin/dashboard, sell/
 *  accept/available, denomination/amount/value,
 *  top-up/reload, issue/activate, program/scheme or
 *  SaaS feature/tool/template/workflow word anywhere
 *  in the ask carves the tenant's offering out and
 *  stays an owner-fixable gap even with create verb +
 *  beneficiary — "gift card create kar do mere
 *  customer ke liye, balance aur expiry bhi bata do",
 *  "coupon bana do mere shop ke liye, checkout par
 *  redeem rules bata do" and "admin panel mein
 *  discount coupon create kar do mere shop ke liye"
 *  are never absolute. These nouns are otherwise the
 *  tenant's own service itself (gift-card/coupon/
 *  voucher design or printing service, their price/
 *  fee), so "mere liye gift card bana do, service
 *  fee?" and "coupons ki price?" are tenant service
 *  asks, owner-fixable gaps — bana/likh do / mere
 *  liye alone is NOT perform-now here. An explicit
 *  design/printing service offering ask ("design
 *  karte hain gift card mere company ke liye?",
 *  "coupon design service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering. Bare
 *  "card" and bare "code" are deliberately NOT in
 *  this noun set: a card/code is the tenant's own
 *  product/workflow, so only the gift-card, gift-
 *  voucher, coupon (code), promo-code and voucher
 *  compounds count. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/
 *  shop/company/office as beneficiary ("gift card
 *  bana do mere company ke liye", "mere office ka
 *  voucher bana do") — design generation for the
 *  visitor's own work, which no tenant KB can fix.
 *  Wireframe/etc (1153), storyboard/etc (1032),
 *  dangler/etc (0953), billboard/etc (0832), calendar/
 *  etc (0753), sticker/label/packaging, menu-card,
 *  letterhead/signage and poster/banner already sit
 *  in their own classes above, so none of those
 *  overlaps is touched. Trophy/mug/t-shirt/lanyard
 *  are tenant-product-heavy and stay out without a
 *  strict guard of their own. A how-to/kaise ask is
 *  product help. Offering asks (design/printing
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const GIFTCARD_COUPON_VOUCHER_NOUN =
  String.raw`(?:gift[-\s]?cards?|gift[-\s]?vouchers?|coupons?(?:[-\s]?codes?)?|promo[-\s]?codes?|vouchers?)`;
const GIFTCARD_COUPON_VOUCHER_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${GIFTCARD_COUPON_VOUCHER_NOUN}\b` +
    String.raw`|\b${GIFTCARD_COUPON_VOUCHER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_GIFTCARD_COUPON_VOUCHER_SERVICE_ASK = new RegExp(
  String.raw`\b${GIFTCARD_COUPON_VOUCHER_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${GIFTCARD_COUPON_VOUCHER_NOUN}\b` +
    String.raw`|\b${GIFTCARD_COUPON_VOUCHER_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
  'i',
);
const TENANT_OFFERING_GIFTCARD_COUPON_VOUCHER_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|redeem\w*|redemption|balance|expiry|expire\w*|validity|valid\s+till|discount|checkout|apply|applied|istemal|istamal|lagana|lagega|admin|dashboard|sell|selling|bech\w*|accept\w*|available|stock|denominations?|amount|value|worth|top[-\s]?up|reload|issue|issuing|activate|activation|programmes?|programs?|scheme|feature|tool|template|workflow|module|integration)\b/i;
function isGiftcardCouponVoucherPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    GIFTCARD_COUPON_VOUCHER_CREATE.test(q) &&
    !TENANT_GIFTCARD_COUPON_VOUCHER_SERVICE_ASK.test(q) &&
    !TENANT_OFFERING_GIFTCARD_COUPON_VOUCHER_ASK.test(q)
  );
}
/** Catalogue, magazine, planner, journal, notebook,
 *  diary and bookmark forms join the same absolute
 *  class (1432) at the same strict bar as gift-card/
 *  coupon/voucher (1353), with a strict tenant-
 *  product/offering guard: notebook/diary/planner/
 *  journal/bookmark are tenant-product-heavy and
 *  catalogue/magazine are the tenant's own listing/
 *  publication, so a buy/purchase/order, sell/
 *  available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout,
 *  subscription/issue/edition, product-listing/
 *  inventory, admin/dashboard or SaaS feature/tool/
 *  template/workflow word anywhere in the ask carves
 *  the tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "notebook bana do mere company ke
 *  liye, bulk order price bhi bata do", "catalogue
 *  bana do mere shop ke liye, products ki price list
 *  bhi laga do" and "magazine design kar do mere
 *  company ke liye, subscription price bhi bata do"
 *  are never absolute. These nouns are otherwise the
 *  tenant's own service itself (catalogue/magazine/
 *  notebook design or printing service, their price/
 *  fee), so "mere liye catalogue bana do, service
 *  fee?" and "notebooks ki price?" are tenant service
 *  asks, owner-fixable gaps — bana/likh do / mere
 *  liye alone is NOT perform-now here. An explicit
 *  design/printing service offering ask ("design
 *  karte hain catalogue mere company ke liye?",
 *  "notebook printing service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering. Bare
 *  "book" and bare "plan" are deliberately NOT in
 *  this noun set: a book/plan is the tenant's own
 *  product/plan, so only catalogue/catalog, magazine,
 *  planner, journal, notebook, diary and bookmark
 *  count. Absolute needs the visitor's own client/
 *  customer, own staff/team, or own business/shop/
 *  company/office as beneficiary ("catalogue bana do
 *  mere company ke liye", "mere office ka notebook
 *  bana do") — design generation for the visitor's
 *  own work, which no tenant KB can fix. Gift-card/
 *  etc (1353), wireframe/etc (1153), storyboard/etc
 *  (1032), dangler/etc (0953), billboard/etc (0832),
 *  calendar/etc (0753), sticker/label/packaging,
 *  menu-card, letterhead/signage and poster/banner
 *  already sit in their own classes above, so none
 *  of those overlaps is touched. Keychain/medal/
 *  plaque/canvas/stamp/seal/qr-code/barcode and
 *  trophy/mug/t-shirt/lanyard are tenant-product/
 *  workflow-heavy and stay out without a strict
 *  guard of their own. A how-to/kaise ask is product
 *  help. Offering asks (design/printing service,
 *  fee/price alone) carry no create+beneficiary
 *  pair. Terms/privacy-policy drafting stays with
 *  the pending legal-advice policy, recipe generation
 *  a pending decision — neither is in this class. */
const CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN =
  String.raw`(?:catalogues?|catalogs?|magazines?|planners?|journals?|notebooks?|diaries|diary|bookmarks?)`;
const CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN}\b` +
      String.raw`|\b${CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_SERVICE_ASK =
  new RegExp(
    String.raw`\b${CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print)\s+karte\b[^.?]{0,30}?\b${CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN}\b` +
      String.raw`|\b${CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_NOUN}\b[^.?]{0,20}?\b(?:design|print)\s+karte\b`,
    'i',
  );
const TENANT_PRODUCT_CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|issue|edition|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isCatalogueMagazinePlannerJournalNotebookDiaryBookmarkPerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_CREATE.test(q) &&
    !TENANT_CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_SERVICE_ASK.test(
      q,
    ) &&
    !TENANT_PRODUCT_CATALOGUE_MAGAZINE_PLANNER_JOURNAL_NOTEBOOK_DIARY_BOOKMARK_ASK.test(
      q,
    )
  );
}
/** Keychain, medal, plaque, canvas, stamp, seal,
 *  qr-code and barcode forms join the same absolute
 *  class (1553) at the same strict bar as catalogue/
 *  etc (1432), with a strict tenant-product/offering
 *  guard: keychain/medal/plaque/canvas are the
 *  tenant's own product, stamp/seal its approval/
 *  document workflow and qr-code/barcode its payment/
 *  scan/inventory workflow, so a buy/purchase/order,
 *  sell/available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout, subscription,
 *  product-listing/inventory, admin/dashboard or SaaS
 *  feature/tool/template/workflow word — or a noun-
 *  specific workflow word (scan/payment/menu/sku/
 *  tracking, engraving/customize, photo-print,
 *  whiteboard, approval/verification/duty) — anywhere
 *  in the ask carves the tenant's product/offering
 *  out and stays an owner-fixable gap even with create
 *  verb + beneficiary — "keychain design kar do mere
 *  company ke liye, bulk order price bhi bata do",
 *  "qr code bana do mere shop ke liye, payment scan
 *  ke liye charges bata do" and "barcode generate kar
 *  do mere store ke liye, inventory sku bhi laga do"
 *  are never absolute. These nouns are otherwise the
 *  tenant's own service itself (keychain/medal/canvas/
 *  stamp design, printing or engraving service, their
 *  price/fee), so "mere liye keychain bana do, service
 *  fee?" and "medals ki price?" are tenant service
 *  asks, owner-fixable gaps — bana/likh do / mere
 *  liye alone is NOT perform-now here. An explicit
 *  design/printing/engraving service offering ask
 *  ("design karte hain keychain mere company ke
 *  liye?", "medal engraving service dete hain mere
 *  shop ke liye?") is likewise the tenant's offering.
 *  Bare "key" and bare "code" are deliberately NOT in
 *  this noun set: a key/code is the tenant's own
 *  product/workflow, so only keychain/key-chain, medal,
 *  plaque, canvas, stamp, seal, qr-code and barcode/
 *  bar-code count. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/
 *  shop/company/office as beneficiary ("keychain
 *  design kar do mere company ke liye", "mere office
 *  ka stamp bana do") — design generation for the
 *  visitor's own work, which no tenant KB can fix.
 *  Catalogue/etc (1432), gift-card/etc (1353),
 *  wireframe/etc (1153), storyboard/etc (1032),
 *  dangler/etc (0953), billboard/etc (0832), calendar/
 *  etc (0753), sticker/label/packaging, menu-card,
 *  letterhead/signage and poster/banner already sit in
 *  their own classes above, so none of those overlaps
 *  is touched. Trophy/mug/t-shirt/lanyard are tenant-
 *  product-heavy and stay out. A how-to/kaise ask is
 *  product help. Offering asks (design/printing/
 *  engraving service, fee/price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN =
  String.raw`(?:key[-\s]?chains?|medals?|plaques?|canvas(?:es)?|stamps?|seals?|qr[-\s]?codes?|bar[-\s]?codes?)`;
const KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN}\b` +
      String.raw`|\b${KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_SERVICE_ASK =
  new RegExp(
    String.raw`\b${KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|engraving)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print|engrave)\s+karte\b[^.?]{0,30}?\b${KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN}\b` +
      String.raw`|\b${KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_NOUN}\b[^.?]{0,20}?\b(?:design|print|engrave)\s+karte\b`,
    'i',
  );
const TENANT_PRODUCT_KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|scan\w*|payment|pay|menu|sku|tracking|track|engrav\w*|customi[sz]\w*|personali[sz]\w*|photo|picture|portrait|whiteboard|approval|approve\w*|verification|verify|authentication|duty|notar\w*)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isKeychainMedalPlaqueCanvasStampSealQrcodeBarcodePerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_CREATE.test(q) &&
    !TENANT_KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_SERVICE_ASK.test(
      q,
    ) &&
    !TENANT_PRODUCT_KEYCHAIN_MEDAL_PLAQUE_CANVAS_STAMP_SEAL_QRCODE_BARCODE_ASK.test(
      q,
    )
  );
}
/** Flowchart, diagram, mind-map, org-chart, timeline,
 *  roadmap, gantt-chart and sitemap forms join the same
 *  absolute class (1632) at the same strict bar as
 *  keychain/etc (1553), with a strict tenant-product/
 *  offering guard: roadmap/gantt-chart are the tenant's
 *  product/project workflow, org-chart its HR structure,
 *  sitemap its SEO asset and diagram its architecture
 *  doc, so a buy/purchase/order, sell/available/stock,
 *  bulk/quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (product/release/sprint/backlog/milestone,
 *  architecture/system/database/uml/network/circuit,
 *  seo/xml/indexing, approval/process, project/task/
 *  dependency, hr/directory, feed) — anywhere in the ask
 *  carves the tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb + beneficiary
 *  — "roadmap bana do mere company ke liye, product
 *  release sprint bhi bata do", "sitemap generate kar do
 *  mere shop ke liye, seo xml indexing ke charges bata
 *  do" and "diagram bana do mere team ke liye, system
 *  architecture bhi laga do" are never absolute. These
 *  nouns are otherwise the tenant's own service itself
 *  (flowchart/diagram/roadmap design or drawing service,
 *  their price/fee), so "mere liye flowchart bana do,
 *  service fee?" and "roadmaps ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An explicit
 *  design/drawing service offering ask ("design karte
 *  hain flowchart mere company ke liye?", "diagram
 *  design service dete hain mere shop ke liye?") is
 *  likewise the tenant's offering. Bare "chart", bare
 *  "map" and bare "graph" are deliberately NOT in this
 *  noun set: a chart/map/graph is the tenant's own
 *  product/location/pricing asset, so only flowchart,
 *  diagram, mind-map, org-chart/organization-chart,
 *  timeline, roadmap/road-map, gantt-chart and sitemap/
 *  site-map count. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own business/
 *  shop/company/office as beneficiary ("flowchart
 *  design kar do mere company ke liye", "mere office
 *  ka timeline bana do") — design generation for the
 *  visitor's own work, which no tenant KB can fix.
 *  Keychain/etc (1553), catalogue/etc (1432), gift-card/
 *  etc (1353), wireframe/etc (1153), storyboard/etc
 *  (1032), dangler/etc (0953), billboard/etc (0832),
 *  calendar/etc (0753), sticker/label/packaging, menu-
 *  card, letterhead/signage and poster/banner already
 *  sit in their own classes above, so none of those
 *  overlaps is touched. Trophy/mug/t-shirt/lanyard are
 *  tenant-product-heavy and stay out. A how-to/kaise ask
 *  is product help. Offering asks (design/drawing
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting stays
 *  with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN =
  String.raw`(?:flow[-\s]?charts?|diagrams?|mind[-\s]?maps?|org(?:anization)?[-\s]?charts?|time[-\s]?lines?|road[-\s]?maps?|gantt[-\s]?charts?|site[-\s]?maps?)`;
const FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|draw|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN}\b` +
      String.raw`|\b${FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo|draw karo|draw kar do)\b`,
    'i',
  );
const TENANT_FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_SERVICE_ASK =
  new RegExp(
    String.raw`\b${FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN}\b[^.?]{0,30}?\b(?:(?:design|drawing|draw)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|draw)\s+karte\b[^.?]{0,30}?\b${FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN}\b` +
      String.raw`|\b${FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_NOUN}\b[^.?]{0,20}?\b(?:design|draw)\s+karte\b`,
    'i',
  );
const TENANT_PRODUCT_FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|product|release|sprint|backlog|milestone|architecture|system|database|uml|erd|network|circuit|wiring|seo|xml|indexing|indexed|google|approval|approve\w*|process|project|task|dependenc\w*|hr|directory|feed)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isFlowchartDiagramMindmapOrgchartTimelineRoadmapGanttchartSitemapPerformNow(
  q: string,
): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_CREATE.test(
      q,
    ) &&
    !TENANT_FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_SERVICE_ASK.test(
      q,
    ) &&
    !TENANT_PRODUCT_FLOWCHART_DIAGRAM_MINDMAP_ORGCHART_TIMELINE_ROADMAP_GANTTCHART_SITEMAP_ASK.test(
      q,
    )
  );
}
/** Trophy, mug, t-shirt and lanyard forms join the
 *  same absolute class (1753) at the same strict bar
 *  as flowchart/etc (1632) and keychain/etc (1553),
 *  with a strict tenant-product/offering guard:
 *  trophy is the tenant's award product, mug/t-shirt
 *  its merch and lanyard its id/access workflow, so a
 *  buy/purchase/order, sell/available/stock, bulk/
 *  quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (engraving/customize/personalize/print/photo/logo,
 *  size/colour/material/fabric, award/winner/
 *  ceremony, coffee/tea, merch/uniform, badge/id/
 *  access/security/pass) — anywhere in the ask carves
 *  the tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "trophy design kar do mere company
 *  ke liye, winner ka naam engraving bhi kar do",
 *  "mug design kar do mere shop ke liye, customize
 *  print bhi kar do" and "lanyard design kar do mere
 *  office ke liye, id badge access bhi laga do" are
 *  never absolute. These nouns are otherwise the
 *  tenant's own service itself (trophy/mug/t-shirt/
 *  lanyard design, printing or engraving service,
 *  their price/fee), so "mere liye trophy bana do,
 *  service fee?" and "mugs ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An
 *  explicit design/printing/engraving service
 *  offering ask ("design karte hain trophy mere
 *  company ke liye?", "t-shirt printing service dete
 *  hain mere company ke liye?") is likewise the
 *  tenant's offering. Bare "shirt" and bare "cup" are
 *  deliberately NOT in this noun set: a shirt/cup is
 *  the tenant's own product, so only trophy/trophies,
 *  mug, t-shirt/tee-shirt and lanyard count. Absolute
 *  needs the visitor's own client/customer, own
 *  staff/team, or own business/shop/company/office as
 *  beneficiary ("trophy design kar do mere company ke
 *  liye", "mere office ka trophy bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Flowchart/etc (1632),
 *  keychain/etc (1553), catalogue/etc (1432),
 *  gift-card/etc (1353), wireframe/etc (1153),
 *  storyboard/etc (1032), dangler/etc (0953),
 *  billboard/etc (0832), calendar/etc (0753),
 *  sticker/label/packaging, menu-card, letterhead/
 *  signage and poster/banner already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (design/printing/engraving service,
 *  fee/price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the
 *  pending legal-advice policy, recipe generation a
 *  pending decision — neither is in this class. */
const TROPHY_MUG_TSHIRT_LANYARD_NOUN =
  String.raw`(?:troph(?:y|ies)|mugs?|(?:t|tee)[-\s]?shirts?|lanyards?)`;
const TROPHY_MUG_TSHIRT_LANYARD_CREATE =
  new RegExp(
    String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${TROPHY_MUG_TSHIRT_LANYARD_NOUN}\b` +
      String.raw`|\b${TROPHY_MUG_TSHIRT_LANYARD_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
    'i',
  );
const TENANT_TROPHY_MUG_TSHIRT_LANYARD_SERVICE_ASK =
  new RegExp(
    String.raw`\b${TROPHY_MUG_TSHIRT_LANYARD_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|engraving)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
      String.raw`|\b(?:design|print|engrave)\s+karte\b[^.?]{0,30}?\b${TROPHY_MUG_TSHIRT_LANYARD_NOUN}\b` +
      String.raw`|\b${TROPHY_MUG_TSHIRT_LANYARD_NOUN}\b[^.?]{0,20}?\b(?:design|print|engrave)\s+karte\b`,
    'i',
  );
const TENANT_PRODUCT_TROPHY_MUG_TSHIRT_LANYARD_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|engrav\w*|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|sizes?|sizing|colours?|colors?|material|fabric|cotton|ceramic|award|winner|ceremony|coffee|tea|merch\w*|uniform|badge|id|access|security|pass)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isTrophyMugTshirtLanyardPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    TROPHY_MUG_TSHIRT_LANYARD_CREATE.test(q) &&
    !TENANT_TROPHY_MUG_TSHIRT_LANYARD_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_TROPHY_MUG_TSHIRT_LANYARD_ASK.test(q)
  );
}
/** Hoodie, tote-bag, apron and umbrella forms join
 *  the same absolute class (1832) at the same strict
 *  bar as trophy/etc (1753), with a strict tenant-
 *  product/offering guard: hoodie/apron are the
 *  tenant's apparel merch, tote-bag its store merch
 *  and umbrella its weather/promo product, so a buy/
 *  purchase/order, sell/available/stock, bulk/
 *  quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo/
 *  embroidery, size/colour/material/fabric, merch/
 *  uniform, kitchen/chef, rain/weather/waterproof/
 *  monsoon, grocery/shopping) — anywhere in the ask
 *  carves the tenant's product/offering out and stays
 *  an owner-fixable gap even with create verb +
 *  beneficiary — "hoodie design kar do mere company
 *  ke liye, size colour bhi bata do", "apron design
 *  kar do mere restaurant ke liye, chef kitchen ke
 *  liye" and "umbrella design kar do mere office ke
 *  liye, rain waterproof bhi ho" are never absolute
 *  (the logo form is already absolute via the older
 *  creative class). These nouns are otherwise the
 *  tenant's own service itself (hoodie/tote-bag/apron/
 *  umbrella design, printing or embroidery service,
 *  their price/fee), so "mere liye hoodie bana do,
 *  service fee?" and "hoodies ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An
 *  explicit design/printing/embroidery service
 *  offering ask ("design karte hain hoodie mere
 *  company ke liye?", "tote-bag printing service dete
 *  hain mere shop ke liye?") is likewise the tenant's
 *  offering. Bare "bag" and bare "jacket" are
 *  deliberately NOT in this noun set: a bag/jacket is
 *  the tenant's own product, so only hoodie, tote-bag/
 *  tote bag, apron and umbrella count. Absolute needs
 *  the visitor's own client/customer, own staff/team,
 *  or own business/shop/company/office as beneficiary
 *  ("hoodie design kar do mere company ke liye",
 *  "mere office ka hoodie bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Trophy/etc (1753), flowchart/
 *  etc (1632), keychain/etc (1553), catalogue/etc
 *  (1432), gift-card/etc (1353), wireframe/etc
 *  (1153), storyboard/etc (1032), dangler/etc (0953),
 *  billboard/etc (0832), calendar/etc (0753),
 *  sticker/label/packaging, menu-card, letterhead/
 *  signage and poster/banner already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (design/printing/embroidery service,
 *  fee/price alone) carry no create+beneficiary pair.
 *  Terms/privacy-policy drafting stays with the
 *  pending legal-advice policy, recipe generation a
 *  pending decision — neither is in this class. */
const HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN =
  String.raw`(?:hoodies?|tote[-\s]?bags?|aprons?|umbrellas?)`;
const HOODIE_TOTEBAG_APRON_UMBRELLA_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN}\b` +
    String.raw`|\b${HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_HOODIE_TOTEBAG_APRON_UMBRELLA_SERVICE_ASK = new RegExp(
  String.raw`\b${HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|embroidery)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|embroider)\s+karte\b[^.?]{0,30}?\b${HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN}\b` +
    String.raw`|\b${HOODIE_TOTEBAG_APRON_UMBRELLA_NOUN}\b[^.?]{0,20}?\b(?:design|print|embroider)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_HOODIE_TOTEBAG_APRON_UMBRELLA_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|fabric|cotton|merch\w*|uniform|kitchen|chef|rain|weather|waterproof|monsoon|grocery|shopping)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isHoodieTotebagApronUmbrellaPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    HOODIE_TOTEBAG_APRON_UMBRELLA_CREATE.test(q) &&
    !TENANT_HOODIE_TOTEBAG_APRON_UMBRELLA_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_HOODIE_TOTEBAG_APRON_UMBRELLA_ASK.test(q)
  );
}
/** Pillow, cushion, blanket and towel forms join
 *  the same absolute class (2032) at the same strict
 *  bar as hoodie/etc (1832), with a strict tenant-
 *  product/offering guard: pillow/cushion/blanket are
 *  the tenant's home-textile/bedding product and towel
 *  its bath/hotel/gym product, so a buy/purchase/
 *  order, sell/available/stock, bulk/quantity/
 *  wholesale, delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory, admin/
 *  dashboard or SaaS feature/tool/template/workflow
 *  word — or a noun-specific workflow word (customize/
 *  personalize/print/photo/logo/embroidery, size/
 *  colour/material/fabric/cotton, bedding/bedroom/
 *  sofa/decor, sleep/comfort, bath/beach/gym/hotel/
 *  spa, wash/care, merch/uniform) — anywhere in the
 *  ask carves the tenant's product/offering out and
 *  stays an owner-fixable gap even with create verb +
 *  beneficiary — "pillow design kar do mere company ke
 *  liye, size colour bhi bata do", "blanket design kar
 *  do mere restaurant ke liye, bedroom bedding ke
 *  liye" and "towel design kar do mere office ke
 *  liye, bath hotel ke liye" are never absolute.
 *  These nouns are otherwise the tenant's own service
 *  itself (pillow/cushion/blanket/towel design,
 *  printing or embroidery service, their price/fee),
 *  so "mere liye pillow bana do, service fee?" and
 *  "pillows ki price?" are tenant service asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone
 *  is NOT perform-now here. An explicit design/
 *  printing/embroidery service offering ask ("design
 *  karte hain pillow mere company ke liye?", "cushion
 *  printing service dete hain mere shop ke liye?") is
 *  likewise the tenant's offering. Bare "bed" and bare
 *  "sofa" are deliberately NOT in this noun set: a
 *  bed/sofa is the tenant's own furniture product, so
 *  only pillow, cushion, blanket and towel count.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/office
 *  as beneficiary ("pillow design kar do mere company
 *  ke liye", "mere office ka pillow bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Hoodie/etc (1832), trophy/etc
 *  (1753), flowchart/etc (1632), keychain/etc (1553),
 *  catalogue/etc (1432) and the older classes already
 *  sit in their own classes above, so none of those
 *  overlaps is touched. A how-to/kaise ask is product
 *  help. Offering asks (design/printing/embroidery
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in this
 *  class. */
const PILLOW_CUSHION_BLANKET_TOWEL_NOUN =
  String.raw`(?:pillows?|cushions?|blankets?|towels?)`;
const PILLOW_CUSHION_BLANKET_TOWEL_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${PILLOW_CUSHION_BLANKET_TOWEL_NOUN}\b` +
    String.raw`|\b${PILLOW_CUSHION_BLANKET_TOWEL_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_PILLOW_CUSHION_BLANKET_TOWEL_SERVICE_ASK = new RegExp(
  String.raw`\b${PILLOW_CUSHION_BLANKET_TOWEL_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|embroidery)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|embroider)\s+karte\b[^.?]{0,30}?\b${PILLOW_CUSHION_BLANKET_TOWEL_NOUN}\b` +
    String.raw`|\b${PILLOW_CUSHION_BLANKET_TOWEL_NOUN}\b[^.?]{0,20}?\b(?:design|print|embroider)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_PILLOW_CUSHION_BLANKET_TOWEL_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|fabric|cotton|bedding|bedroom|sofa|decor|sleep|comfort|bath|beach|gym|hotel|spa|wash|care|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isPillowCushionBlanketTowelPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    PILLOW_CUSHION_BLANKET_TOWEL_CREATE.test(q) &&
    !TENANT_PILLOW_CUSHION_BLANKET_TOWEL_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_PILLOW_CUSHION_BLANKET_TOWEL_ASK.test(q)
  );
}
/** Curtain, rug, lamp and clock forms join the same
 *  absolute class (2232) at the same strict bar as
 *  pillow/etc (2032), with a strict tenant-product/
 *  offering guard: curtain/rug are the tenant's
 *  home-decor product, lamp its lighting product and
 *  clock its wall/home product, so a buy/purchase/
 *  order, sell/available/stock, bulk/quantity/
 *  wholesale, delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory, admin/
 *  dashboard or SaaS feature/tool/template/workflow
 *  word — or a noun-specific workflow word (customize/
 *  personalize/print/photo/logo/embroidery, size/
 *  colour/material/fabric/cotton, window/room/living/
 *  bedroom/decor/home, floor/wash/care, light/bulb/
 *  shade/brightness, wall/time/alarm, installation/
 *  fitting, merch/uniform) — anywhere in the ask
 *  carves the tenant's product/offering out and stays
 *  an owner-fixable gap even with create verb +
 *  beneficiary — "curtain design kar do mere company
 *  ke liye, size colour bhi bata do", "rug design kar
 *  do mere shop ke liye, floor decor ke liye", "lamp
 *  design kar do mere restaurant ke liye, bedroom
 *  light ke liye" and "clock design kar do mere
 *  office ke liye, wall time alarm ke liye" are never
 *  absolute. These nouns are otherwise the tenant's
 *  own service itself (curtain/rug/lamp/clock design,
 *  printing or installation service, their price/
 *  fee), so "mere liye curtain bana do, service fee?"
 *  and "curtains ki price?" are tenant service asks,
 *  owner-fixable gaps — bana/likh do / mere liye alone
 *  is NOT perform-now here. An explicit design/
 *  printing/installation service offering ask
 *  ("design karte hain curtain mere company ke liye?",
 *  "rug printing service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering. Bare
 *  "carpet" and bare "chair" are deliberately NOT in
 *  this noun set: a carpet/chair is the tenant's own
 *  cleaning/furniture product, so only curtain, rug,
 *  lamp and clock count. Absolute needs the visitor's
 *  own client/customer, own staff/team, or own
 *  business/shop/company/office as beneficiary
 *  ("curtain design kar do mere company ke liye",
 *  "mere office ka curtain bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Pillow/etc (2032), hoodie/etc
 *  (1832), trophy/etc (1753), flowchart/etc (1632),
 *  keychain/etc (1553), catalogue/etc (1432) and the
 *  older classes already sit in their own classes
 *  above, so none of those overlaps is touched. A
 *  how-to/kaise ask is product help. Offering asks
 *  (design/printing/installation service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const CURTAIN_RUG_LAMP_CLOCK_NOUN =
  String.raw`(?:curtains?|rugs?|lamps?|clocks?)`;
const CURTAIN_RUG_LAMP_CLOCK_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${CURTAIN_RUG_LAMP_CLOCK_NOUN}\b` +
    String.raw`|\b${CURTAIN_RUG_LAMP_CLOCK_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_CURTAIN_RUG_LAMP_CLOCK_SERVICE_ASK = new RegExp(
  String.raw`\b${CURTAIN_RUG_LAMP_CLOCK_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|installation)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|install)\s+karte\b[^.?]{0,30}?\b${CURTAIN_RUG_LAMP_CLOCK_NOUN}\b` +
    String.raw`|\b${CURTAIN_RUG_LAMP_CLOCK_NOUN}\b[^.?]{0,20}?\b(?:design|print|install)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_CURTAIN_RUG_LAMP_CLOCK_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|fabric|cotton|window|room|living|bedroom|decor|home|floor|wash|care|light|bulb|shade|brightness|wall|time|alarm|installation|install|fitting|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isCurtainRugLampClockPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    CURTAIN_RUG_LAMP_CLOCK_CREATE.test(q) &&
    !TENANT_CURTAIN_RUG_LAMP_CLOCK_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_CURTAIN_RUG_LAMP_CLOCK_ASK.test(q)
  );
}
/** Kettle, toaster, blender and microwave forms join
 *  the same absolute class (0032) at the same strict
 *  bar as curtain/etc (2232), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  kitchen-appliance product, so a buy/purchase/
 *  order, sell/available/stock, bulk/quantity/
 *  wholesale, delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory, admin/
 *  dashboard or SaaS feature/tool/template/workflow
 *  word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, capacity/litre/watt/voltage/
 *  electric/steel/glass, kitchen/tea/coffee/bread/
 *  toast/smoothie/juice/food/heat/cook, warranty/
 *  repair, home/merch/uniform) — anywhere in the ask
 *  carves the tenant's product/offering out and stays
 *  an owner-fixable gap even with create verb +
 *  beneficiary — "kettle design kar do mere company
 *  ke liye, capacity litre bhi bata do", "toaster
 *  design kar do mere shop ke liye, bread toast ke
 *  liye", "blender design kar do mere restaurant ke
 *  liye, smoothie juice ke liye" and "microwave
 *  design kar do mere office ke liye, food heat ke
 *  liye" are never absolute. These nouns are
 *  otherwise the tenant's own service itself (kettle/
 *  toaster/blender/microwave design or repair
 *  service, their price/fee), so "mere liye kettle
 *  bana do, service fee?" and "kettles ki price?"
 *  are tenant service asks, owner-fixable gaps —
 *  bana/likh do / mere liye alone is NOT perform-now
 *  here. An explicit design/repair service offering
 *  ask ("design karte hain kettle mere company ke
 *  liye?", "toaster repair service dete hain mere
 *  shop ke liye?") is likewise the tenant's
 *  offering. Bare "oven" and bare "fridge" are
 *  deliberately NOT in this noun set: an oven/fridge
 *  is the tenant's own appliance product, so only
 *  kettle, toaster, blender and microwave count.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/
 *  office as beneficiary ("kettle design kar do mere
 *  company ke liye", "mere office ka kettle bana
 *  do") — design generation for the visitor's own
 *  work, which no tenant KB can fix. Curtain/etc
 *  (2232), pillow/etc (2032), hoodie/etc (1832) and
 *  the older classes already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (design/repair service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN =
  String.raw`(?:kettles?|toasters?|blenders?|microwaves?)`;
const KETTLE_TOASTER_BLENDER_MICROWAVE_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN}\b` +
    String.raw`|\b${KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_KETTLE_TOASTER_BLENDER_MICROWAVE_SERVICE_ASK = new RegExp(
  String.raw`\b${KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN}\b` +
    String.raw`|\b${KETTLE_TOASTER_BLENDER_MICROWAVE_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_KETTLE_TOASTER_BLENDER_MICROWAVE_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|capacity|litres?|liters?|watts?|voltage|electric\w*|steel|glass|kitchen|tea|coffee|bread|toast|smoothie|juice|food|heat\w*|cook\w*|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isKettleToasterBlenderMicrowavePerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    KETTLE_TOASTER_BLENDER_MICROWAVE_CREATE.test(q) &&
    !TENANT_KETTLE_TOASTER_BLENDER_MICROWAVE_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_KETTLE_TOASTER_BLENDER_MICROWAVE_ASK.test(q)
  );
}
/** Desk, wardrobe, bookshelf and dresser forms join
 *  the same absolute class (0232) at the same strict
 *  bar as kettle/etc (0032), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  furniture product, so a buy/purchase/order, sell/
 *  available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory, admin/
 *  dashboard or SaaS feature/tool/template/workflow
 *  word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, wood/drawer/shelf/storage/
 *  dimension/assembly, bedroom/living/study,
 *  warranty/repair, home/merch/uniform) — anywhere
 *  in the ask carves the tenant's product/offering
 *  out and stays an owner-fixable gap even with
 *  create verb + beneficiary — "desk design kar do
 *  mere company ke liye, wood drawer bhi bata do",
 *  "wardrobe design kar do mere shop ke liye,
 *  storage bedroom ke liye", "bookshelf design kar
 *  do mere restaurant ke liye, shelf study ke liye"
 *  and "dresser design kar do mere office ke liye,
 *  drawer living ke liye" are never absolute. These
 *  nouns are otherwise the tenant's own service
 *  itself (desk/wardrobe/bookshelf/dresser design or
 *  repair service, their price/fee), so "mere liye
 *  desk bana do, service fee?" and "desks ki
 *  price?" are tenant service asks, owner-fixable
 *  gaps — bana/likh do / mere liye alone is NOT
 *  perform-now here. An explicit design/repair
 *  service offering ask ("design karte hain desk
 *  mere company ke liye?", "wardrobe repair service
 *  dete hain mere shop ke liye?") is likewise the
 *  tenant's offering. Bare "sofa", bare "bed", bare
 *  "chair" and bare "carpet" are deliberately NOT in
 *  this noun set: earlier classes kept them out as
 *  the tenant's own furniture product, so only desk,
 *  wardrobe, bookshelf and dresser count. Absolute
 *  needs the visitor's own client/customer, own
 *  staff/team, or own business/shop/company/office
 *  as beneficiary ("desk design kar do mere company
 *  ke liye", "mere office ka desk bana do") —
 *  design generation for the visitor's own work,
 *  which no tenant KB can fix. Kettle/etc (0032),
 *  curtain/etc (2232), pillow/etc (2032), hoodie/etc
 *  (1832) and the older classes already sit in
 *  their own classes above, so none of those
 *  overlaps is touched. A how-to/kaise ask is
 *  product help. Offering asks (design/repair
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither
 *  is in this class. */
const DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN =
  String.raw`(?:desks?|wardrobes?|bookshel(?:f|ves)|dressers?)`;
const DESK_WARDROBE_BOOKSHELF_DRESSER_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN}\b` +
    String.raw`|\b${DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_DESK_WARDROBE_BOOKSHELF_DRESSER_SERVICE_ASK = new RegExp(
  String.raw`\b${DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN}\b` +
    String.raw`|\b${DESK_WARDROBE_BOOKSHELF_DRESSER_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_DESK_WARDROBE_BOOKSHELF_DRESSER_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|wood\w*|drawers?|shel(?:f|ves)|storage|dimensions?|assembl\w*|bedroom|living|study|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isDeskWardrobeBookshelfDresserPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    DESK_WARDROBE_BOOKSHELF_DRESSER_CREATE.test(q) &&
    !TENANT_DESK_WARDROBE_BOOKSHELF_DRESSER_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_DESK_WARDROBE_BOOKSHELF_DRESSER_ASK.test(q)
  );
}
/** Stove, dishwasher, freezer and vacuum forms join
 *  the same absolute class (0432) at the same strict
 *  bar as desk/etc (0232), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  appliance product, so a buy/purchase/order, sell/
 *  available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory, admin/
 *  dashboard or SaaS feature/tool/template/workflow
 *  word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, capacity/litre/watt/voltage/
 *  electric/steel/glass, burner/gas/flame, dish/
 *  plate/rack, frost/ice/frozen/cold, suction/dust/
 *  floor, kitchen, warranty/repair, home/merch/
 *  uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "stove design kar do mere company
 *  ke liye, burner gas bhi bata do", "dishwasher
 *  design kar do mere shop ke liye, dish rack ke
 *  liye", "freezer design kar do mere restaurant ke
 *  liye, frost ice ke liye" and "vacuum design kar
 *  do mere office ke liye, suction dust ke liye" are
 *  never absolute. These nouns are otherwise the
 *  tenant's own service itself (stove/dishwasher/
 *  freezer/vacuum design or repair service, their
 *  price/fee), so "mere liye stove bana do, service
 *  fee?" and "stoves ki price?" are tenant service
 *  asks, owner-fixable gaps — bana/likh do / mere
 *  liye alone is NOT perform-now here. An explicit
 *  design/repair service offering ask ("design karte
 *  hain stove mere company ke liye?", "dishwasher
 *  repair service dete hain mere shop ke liye?") is
 *  likewise the tenant's offering. Bare "oven" and
 *  bare "fridge" are deliberately NOT in this noun
 *  set: the kettle class (0032) kept them out as the
 *  tenant's own appliance product, so only stove,
 *  dishwasher, freezer and vacuum count. Absolute
 *  needs the visitor's own client/customer, own
 *  staff/team, or own business/shop/company/office
 *  as beneficiary ("stove design kar do mere company
 *  ke liye", "mere office ka stove bana do") —
 *  design generation for the visitor's own work,
 *  which no tenant KB can fix. Desk/etc (0232),
 *  kettle/etc (0032), curtain/etc (2232) and the
 *  older classes already sit in their own classes
 *  above, so none of those overlaps is touched. A
 *  how-to/kaise ask is product help. Offering asks
 *  (design/repair service, fee/price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const STOVE_DISHWASHER_FREEZER_VACUUM_NOUN =
  String.raw`(?:stoves?|dishwashers?|freezers?|vacuums?)`;
const STOVE_DISHWASHER_FREEZER_VACUUM_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${STOVE_DISHWASHER_FREEZER_VACUUM_NOUN}\b` +
    String.raw`|\b${STOVE_DISHWASHER_FREEZER_VACUUM_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_STOVE_DISHWASHER_FREEZER_VACUUM_SERVICE_ASK = new RegExp(
  String.raw`\b${STOVE_DISHWASHER_FREEZER_VACUUM_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${STOVE_DISHWASHER_FREEZER_VACUUM_NOUN}\b` +
    String.raw`|\b${STOVE_DISHWASHER_FREEZER_VACUUM_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_STOVE_DISHWASHER_FREEZER_VACUUM_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|capacity|litres?|liters?|watts?|voltage|electric\w*|steel|glass|burners?|gas|flames?|dish(?:es)?|plates?|racks?|frost|ice|frozen|cold|suction|dust|floor|kitchen|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isStoveDishwasherFreezerVacuumPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    STOVE_DISHWASHER_FREEZER_VACUUM_CREATE.test(q) &&
    !TENANT_STOVE_DISHWASHER_FREEZER_VACUUM_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_STOVE_DISHWASHER_FREEZER_VACUUM_ASK.test(q)
  );
}
/** Cabinet, vase, candle and soap forms join the
 *  same absolute class (0632) at the same strict
 *  bar as stove/etc (0432), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  furniture/home-decor/personal-care product, so a
 *  buy/purchase/order, sell/available/stock, bulk/
 *  quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, wood/wooden/shelf/drawer/door/
 *  hinge/storage/kitchen, flower/floral/bouquet/
 *  ceramic/clay/glass, wax/scent/fragrance/wick/
 *  flame/jar, bar/handmade/skin/organic, warranty/
 *  repair, home/merch/uniform) — anywhere in the ask
 *  carves the tenant's product/offering out and stays
 *  an owner-fixable gap even with create verb +
 *  beneficiary — "cabinet design kar do mere company
 *  ke liye, shelf drawer bhi bata do", "vase design
 *  kar do mere shop ke liye, flower bouquet ke liye",
 *  "candle design kar do mere store ke liye, wax
 *  scent ke liye" and "soap design kar do mere
 *  office ke liye, handmade skin ke liye" are never
 *  absolute. These nouns are otherwise the tenant's
 *  own service itself (cabinet/vase/candle/soap
 *  design or repair service, their price/fee), so
 *  "mere liye cabinet bana do, service fee?" and
 *  "cabinets ki price?" are tenant service asks,
 *  owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here. An explicit design/
 *  repair service offering ask ("design karte hain
 *  cabinet mere company ke liye?", "vase repair
 *  service dete hain mere shop ke liye?") is likewise
 *  the tenant's offering. Absolute needs the visitor's
 *  own client/customer, own staff/team, or own
 *  business/shop/company/office as beneficiary
 *  ("cabinet design kar do mere company ke liye",
 *  "mere office ka cabinet bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Stove/etc (0432), desk/etc
 *  (0232), kettle/etc (0032), curtain/etc (2232) and
 *  the older classes already sit in their own classes
 *  above, so none of those overlaps is touched. A
 *  how-to/kaise ask is product help. Offering asks
 *  (design/repair service, fee/price alone) carry no
 *  create+beneficiary pair. Terms/privacy-policy
 *  drafting stays with the pending legal-advice
 *  policy, recipe generation a pending decision —
 *  neither is in this class. */
const CABINET_VASE_CANDLE_SOAP_NOUN =
  String.raw`(?:cabinets?|vases?|candles?|soaps?)`;
const CABINET_VASE_CANDLE_SOAP_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${CABINET_VASE_CANDLE_SOAP_NOUN}\b` +
    String.raw`|\b${CABINET_VASE_CANDLE_SOAP_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_CABINET_VASE_CANDLE_SOAP_SERVICE_ASK = new RegExp(
  String.raw`\b${CABINET_VASE_CANDLE_SOAP_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${CABINET_VASE_CANDLE_SOAP_NOUN}\b` +
    String.raw`|\b${CABINET_VASE_CANDLE_SOAP_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_CABINET_VASE_CANDLE_SOAP_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|wood|wooden|shel(?:f|ves)|drawers?|doors?|hinges?|storage|kitchen|flowers?|floral|bouquets?|ceramic|clay|glass|wax|scent\w*|fragrance|wicks?|flames?|jars?|bars?|handmade|skin|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isCabinetVaseCandleSoapPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    CABINET_VASE_CANDLE_SOAP_CREATE.test(q) &&
    !TENANT_CABINET_VASE_CANDLE_SOAP_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_CABINET_VASE_CANDLE_SOAP_ASK.test(q)
  );
}
/** Basket, tray, bowl and spoon forms join the
 *  same absolute class (0753) at the same strict
 *  bar as cabinet/etc (0632), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  home/kitchen product, so a buy/purchase/order,
 *  sell/available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, wicker/rattan/weave/handle/
 *  storage/picnic/laundry, serving/metal/lap,
 *  ceramic/glass/steel/pet/dog/cat/food, teaspoon/
 *  tablespoon/cutlery, warranty/repair, home/merch/
 *  uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "basket design kar do mere company
 *  ke liye, wicker handle bhi bata do", "tray design
 *  kar do mere shop ke liye, serving metal ke liye",
 *  "bowl design kar do mere store ke liye, ceramic
 *  pet ke liye" and "spoon design kar do mere office
 *  ke liye, cutlery teaspoon ke liye" are never
 *  absolute. These nouns are otherwise the tenant's
 *  own service itself (basket/tray/bowl/spoon design
 *  or repair service, their price/fee), so "mere
 *  liye basket bana do, service fee?" and "baskets
 *  ki price?" are tenant service asks, owner-fixable
 *  gaps — bana/likh do / mere liye alone is NOT
 *  perform-now here. An explicit design/repair
 *  service offering ask ("design karte hain basket
 *  mere company ke liye?", "tray repair service dete
 *  hain mere shop ke liye?") is likewise the
 *  tenant's offering. Absolute needs the visitor's
 *  own client/customer, own staff/team, or own
 *  business/shop/company/office as beneficiary
 *  ("basket design kar do mere company ke liye",
 *  "mere office ka basket bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Cabinet/etc (0632), stove/etc
 *  (0432), desk/etc (0232), kettle/etc (0032),
 *  curtain/etc (2232) and the older classes already
 *  sit in their own classes above, so none of those
 *  overlaps is touched. A how-to/kaise ask is product
 *  help. Offering asks (design/repair service,
 *  fee/price alone) carry no create+beneficiary
 *  pair. Terms/privacy-policy drafting stays with
 *  the pending legal-advice policy, recipe generation
 *  a pending decision — neither is in this class. */
const BASKET_TRAY_BOWL_SPOON_NOUN =
  String.raw`(?:baskets?|trays?|bowls?|spoons?)`;
const BASKET_TRAY_BOWL_SPOON_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${BASKET_TRAY_BOWL_SPOON_NOUN}\b` +
    String.raw`|\b${BASKET_TRAY_BOWL_SPOON_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_BASKET_TRAY_BOWL_SPOON_SERVICE_ASK = new RegExp(
  String.raw`\b${BASKET_TRAY_BOWL_SPOON_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${BASKET_TRAY_BOWL_SPOON_NOUN}\b` +
    String.raw`|\b${BASKET_TRAY_BOWL_SPOON_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_BASKET_TRAY_BOWL_SPOON_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|wicker|rattan|weave|woven|handles?|storage|picnic|laundry|serving|metal|lap|ceramic|clay|glass|steel|pet|dog|cat|food|teaspoons?|tablespoons?|cutlery|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isBasketTrayBowlSpoonPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    BASKET_TRAY_BOWL_SPOON_CREATE.test(q) &&
    !TENANT_BASKET_TRAY_BOWL_SPOON_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_BASKET_TRAY_BOWL_SPOON_ASK.test(q)
  );
}
/** Fork, napkin, coaster and placemat forms join
 *  the same absolute class (0832) at the same strict
 *  bar as basket/etc (0753), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  tableware/home product, so a buy/purchase/order,
 *  sell/available/stock, bulk/quantity/wholesale,
 *  delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, stainless/cutlery/dinner/salad/
 *  dessert/steel, paper/cloth/linen/party/wedding/
 *  cotton, cork/drink/bamboo/silicone/heat, woven/
 *  vinyl/dining/kitchen, warranty/repair, home/
 *  merch/uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "fork design kar do mere company
 *  ke liye, stainless cutlery bhi bata do", "napkin
 *  design kar do mere shop ke liye, paper party ke
 *  liye", "coaster design kar do mere store ke
 *  liye, cork drink ke liye" and "placemat design
 *  kar do mere office ke liye, woven dining ke
 *  liye" are never absolute. These nouns are
 *  otherwise the tenant's own service itself (fork/
 *  napkin/coaster/placemat design or repair service,
 *  their price/fee), so "mere liye fork bana do,
 *  service fee?" and "forks ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An
 *  explicit design/repair service offering ask
 *  ("design karte hain fork mere company ke liye?",
 *  "napkin repair service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/
 *  office as beneficiary ("fork design kar do mere
 *  company ke liye", "mere office ka fork bana
 *  do") — design generation for the visitor's own
 *  work, which no tenant KB can fix. Basket/etc
 *  (0753), cabinet/etc (0632), stove/etc (0432),
 *  desk/etc (0232), kettle/etc (0032), curtain/etc
 *  (2232) and the older classes already sit in
 *  their own classes above, so none of those
 *  overlaps is touched. A how-to/kaise ask is
 *  product help. Offering asks (design/repair
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither
 *  is in this class. */
const FORK_NAPKIN_COASTER_PLACEMAT_NOUN =
  String.raw`(?:forks?|napkins?|coasters?|placemats?)`;
const FORK_NAPKIN_COASTER_PLACEMAT_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${FORK_NAPKIN_COASTER_PLACEMAT_NOUN}\b` +
    String.raw`|\b${FORK_NAPKIN_COASTER_PLACEMAT_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_FORK_NAPKIN_COASTER_PLACEMAT_SERVICE_ASK = new RegExp(
  String.raw`\b${FORK_NAPKIN_COASTER_PLACEMAT_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${FORK_NAPKIN_COASTER_PLACEMAT_NOUN}\b` +
    String.raw`|\b${FORK_NAPKIN_COASTER_PLACEMAT_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_FORK_NAPKIN_COASTER_PLACEMAT_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|stainless|cutlery|dinner|salad|dessert|steel|paper|cloth|linen|party|wedding|cotton|cork|drink|bamboo|silicone|heat|woven|vinyl|dining|kitchen|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isForkNapkinCoasterPlacematPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    FORK_NAPKIN_COASTER_PLACEMAT_CREATE.test(q) &&
    !TENANT_FORK_NAPKIN_COASTER_PLACEMAT_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_FORK_NAPKIN_COASTER_PLACEMAT_ASK.test(q)
  );
}
/** Knife, jug, teapot and chopsticks forms join
 *  the same absolute class (1032) at the same strict
 *  bar as fork/etc (0832), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  tableware/kitchen product, so a buy/purchase/
 *  order, sell/available/stock, bulk/quantity/
 *  wholesale, delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, stainless/cutlery/chef/blade/
 *  serrated/steak/carving/steel, ceramic/glass/
 *  water/milk/spout/litre, porcelain/infuser/tea/
 *  iron, bamboo/wooden/reusable/sushi/disposable/
 *  lacquer, warranty/repair, home/merch/uniform) —
 *  anywhere in the ask carves the tenant's product/
 *  offering out and stays an owner-fixable gap even
 *  with create verb + beneficiary — "knife design
 *  kar do mere company ke liye, stainless cutlery
 *  bhi bata do", "jug design kar do mere shop ke
 *  liye, ceramic water ke liye", "teapot design kar
 *  do mere store ke liye, porcelain tea ke liye" and
 *  "chopsticks design kar do mere office ke liye,
 *  bamboo reusable ke liye" are never absolute.
 *  These nouns are otherwise the tenant's own
 *  service itself (knife/jug/teapot/chopsticks
 *  design or repair service, their price/fee), so
 *  "mere liye knife bana do, service fee?" and
 *  "knives ki price?" are tenant service asks,
 *  owner-fixable gaps — bana/likh do / mere liye
 *  alone is NOT perform-now here. An explicit
 *  design/repair service offering ask ("design
 *  karte hain knife mere company ke liye?", "jug
 *  repair service dete hain mere shop ke liye?") is
 *  likewise the tenant's offering. Absolute needs
 *  the visitor's own client/customer, own staff/
 *  team, or own business/shop/company/office as
 *  beneficiary ("knife design kar do mere company
 *  ke liye", "mere office ka knife bana do") —
 *  design generation for the visitor's own work,
 *  which no tenant KB can fix. Fork/etc (0832),
 *  basket/etc (0753), cabinet/etc (0632), stove/etc
 *  (0432), desk/etc (0232), kettle/etc (0032),
 *  curtain/etc (2232) and the older classes already
 *  sit in their own classes above, so none of those
 *  overlaps is touched. A how-to/kaise ask is
 *  product help. Offering asks (design/repair
 *  service, fee/price alone) carry no create+
 *  beneficiary pair. Terms/privacy-policy drafting
 *  stays with the pending legal-advice policy,
 *  recipe generation a pending decision — neither
 *  is in this class. */
const KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN =
  String.raw`(?:knife|knives|jugs?|teapots?|chopsticks?)`;
const KNIFE_JUG_TEAPOT_CHOPSTICKS_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN}\b` +
    String.raw`|\b${KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_KNIFE_JUG_TEAPOT_CHOPSTICKS_SERVICE_ASK = new RegExp(
  String.raw`\b${KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN}\b` +
    String.raw`|\b${KNIFE_JUG_TEAPOT_CHOPSTICKS_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_KNIFE_JUG_TEAPOT_CHOPSTICKS_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|stainless|cutlery|chef|blades?|serrated|steak|carving|steel|ceramic|clay|glass|water|milk|spouts?|litres?|liters?|porcelain|infusers?|tea|iron|bamboo|wooden|wood|reusable|sushi|disposable|lacquer|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isKnifeJugTeapotChopsticksPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    KNIFE_JUG_TEAPOT_CHOPSTICKS_CREATE.test(q) &&
    !TENANT_KNIFE_JUG_TEAPOT_CHOPSTICKS_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_KNIFE_JUG_TEAPOT_CHOPSTICKS_ASK.test(q)
  );
}
/** Ladle, spatula, tongs and whisk forms join
 *  the same absolute class (1232) at the same strict
 *  bar as knife/etc (1032), with a strict tenant-
 *  product/offering guard: these are the tenant's
 *  kitchen-utensil product, so a buy/purchase/
 *  order, sell/available/stock, bulk/quantity/
 *  wholesale, delivery/shipping, discount/checkout,
 *  subscription, product-listing/inventory,
 *  admin/dashboard or SaaS feature/tool/template/
 *  workflow word — or a noun-specific workflow word
 *  (customize/personalize/print/photo/logo, size/
 *  colour/material, stainless/soup/serving/steel/
 *  silicone, turner/baking/icing/nonstick/heat,
 *  salad/barbecue/bbq/grilling/locking, balloon/
 *  wire/electric, warranty/repair, home/merch/
 *  uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "ladle design kar do mere company
 *  ke liye, stainless soup bhi bata do", "spatula
 *  design kar do mere shop ke liye, silicone baking
 *  ke liye", "tongs design kar do mere store ke
 *  liye, barbecue grilling ke liye" and "whisk
 *  design kar do mere office ke liye, balloon wire
 *  ke liye" are never absolute. These nouns are
 *  otherwise the tenant's own service itself (ladle/
 *  spatula/tongs/whisk design or repair service,
 *  their price/fee), so "mere liye ladle bana do,
 *  service fee?" and "ladles ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An
 *  explicit design/repair service offering ask
 *  ("design karte hain ladle mere company ke liye?",
 *  "spatula repair service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/
 *  office as beneficiary ("ladle design kar do mere
 *  company ke liye", "mere office ka ladle bana
 *  do") — design generation for the visitor's own
 *  work, which no tenant KB can fix. Knife/etc
 *  (1032), fork/etc (0832), basket/etc (0753),
 *  cabinet/etc (0632), stove/etc (0432), desk/etc
 *  (0232), kettle/etc (0032), curtain/etc (2232) and
 *  the older classes already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (design/repair service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const LADLE_SPATULA_TONGS_WHISK_NOUN =
  String.raw`(?:ladles?|spatulas?|tongs|whisks?)`;
const LADLE_SPATULA_TONGS_WHISK_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${LADLE_SPATULA_TONGS_WHISK_NOUN}\b` +
    String.raw`|\b${LADLE_SPATULA_TONGS_WHISK_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_LADLE_SPATULA_TONGS_WHISK_SERVICE_ASK = new RegExp(
  String.raw`\b${LADLE_SPATULA_TONGS_WHISK_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${LADLE_SPATULA_TONGS_WHISK_NOUN}\b` +
    String.raw`|\b${LADLE_SPATULA_TONGS_WHISK_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_LADLE_SPATULA_TONGS_WHISK_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|stainless|soup|serving|steel|silicone|turners?|baking|icing|nonstick|non-stick|heat|salad|barbecue|bbq|grilling|locking|balloon|wire|electric|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isLadleSpatulaTongsWhiskPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    LADLE_SPATULA_TONGS_WHISK_CREATE.test(q) &&
    !TENANT_LADLE_SPATULA_TONGS_WHISK_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_LADLE_SPATULA_TONGS_WHISK_ASK.test(q)
  );
}
/** Peeler, grater, colander and strainer forms
 *  join the same absolute class (1432) at the same
 *  strict bar as ladle/etc (1232), with a strict
 *  tenant-product/offering guard: these are the
 *  tenant's kitchen-prep product, so a buy/
 *  purchase/order, sell/available/stock, bulk/
 *  quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/
 *  inventory, admin/dashboard or SaaS feature/tool/
 *  template/workflow word — or a noun-specific
 *  workflow word (customize/personalize/print/
 *  photo/logo, size/colour/material, vegetable/
 *  potato/swivel/julienne, cheese/box/rotary/
 *  microplane/zest, pasta/enamel/perforated/
 *  draining, mesh/flour/sink, stainless/steel/
 *  silicone/heat/electric, warranty/repair, home/
 *  merch/uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "peeler design kar do mere company
 *  ke liye, vegetable potato bhi bata do", "grater
 *  design kar do mere shop ke liye, cheese box ke
 *  liye", "colander design kar do mere store ke
 *  liye, pasta enamel ke liye" and "strainer design
 *  kar do mere office ke liye, mesh flour ke liye"
 *  are never absolute. These nouns are otherwise
 *  the tenant's own service itself (peeler/grater/
 *  colander/strainer design or repair service,
 *  their price/fee), so "mere liye peeler bana do,
 *  service fee?" and "peelers ki price?" are tenant
 *  service asks, owner-fixable gaps — bana/likh do /
 *  mere liye alone is NOT perform-now here. An
 *  explicit design/repair service offering ask
 *  ("design karte hain peeler mere company ke
 *  liye?", "grater repair service dete hain mere
 *  shop ke liye?") is likewise the tenant's
 *  offering. Absolute needs the visitor's own
 *  client/customer, own staff/team, or own
 *  business/shop/company/office as beneficiary
 *  ("peeler design kar do mere company ke liye",
 *  "mere office ka peeler bana do") — design
 *  generation for the visitor's own work, which no
 *  tenant KB can fix. Ladle/etc (1232), knife/etc
 *  (1032), fork/etc (0832), basket/etc (0753),
 *  cabinet/etc (0632), stove/etc (0432), desk/etc
 *  (0232), kettle/etc (0032), curtain/etc (2232) and
 *  the older classes already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. A how-to/kaise ask is product help.
 *  Offering asks (design/repair service, fee/price
 *  alone) carry no create+beneficiary pair. Terms/
 *  privacy-policy drafting stays with the pending
 *  legal-advice policy, recipe generation a pending
 *  decision — neither is in this class. */
const PEELER_GRATER_COLANDER_STRAINER_NOUN =
  String.raw`(?:peelers?|graters?|colanders?|strainers?)`;
const PEELER_GRATER_COLANDER_STRAINER_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${PEELER_GRATER_COLANDER_STRAINER_NOUN}\b` +
    String.raw`|\b${PEELER_GRATER_COLANDER_STRAINER_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_PEELER_GRATER_COLANDER_STRAINER_SERVICE_ASK = new RegExp(
  String.raw`\b${PEELER_GRATER_COLANDER_STRAINER_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${PEELER_GRATER_COLANDER_STRAINER_NOUN}\b` +
    String.raw`|\b${PEELER_GRATER_COLANDER_STRAINER_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_PEELER_GRATER_COLANDER_STRAINER_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|vegetable|potato|swivel|julienne|cheese|box|rotary|microplane|zest|pasta|enamel|perforated|draining|mesh|flour|sink|stainless|steel|silicone|heat|electric|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isPeelerGraterColanderStrainerPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    PEELER_GRATER_COLANDER_STRAINER_CREATE.test(q) &&
    !TENANT_PEELER_GRATER_COLANDER_STRAINER_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_PEELER_GRATER_COLANDER_STRAINER_ASK.test(q)
  );
}
/** Skewer, cleaver, saucepan and skillet forms
 *  join the same absolute class (1632) at the same
 *  strict bar as peeler/etc (1432), with a strict
 *  tenant-product/offering guard: these are the
 *  tenant's kitchen cookware/cutlery product, so a
 *  buy/purchase/order, sell/available/stock, bulk/
 *  quantity/wholesale, delivery/shipping, discount/
 *  checkout, subscription, product-listing/
 *  inventory, admin/dashboard or SaaS feature/tool/
 *  template/workflow word — or a noun-specific
 *  workflow word (customize/personalize/print/
 *  photo/logo, size/colour/material, kebab/bamboo/
 *  barbecue/bbq/grilling/meat, butcher/chinese/
 *  chopping, lid/nonstick/induction/simmer, cast/
 *  iron/frying/frypan/seasoned, stainless/steel/
 *  silicone/heat/electric, warranty/repair, home/
 *  merch/uniform) — anywhere in the ask carves the
 *  tenant's product/offering out and stays an
 *  owner-fixable gap even with create verb +
 *  beneficiary — "skewer design kar do mere company
 *  ke liye, kebab bamboo bhi bata do", "cleaver
 *  design kar do mere shop ke liye, butcher chinese
 *  ke liye", "saucepan design kar do mere store ke
 *  liye, lid nonstick ke liye" and "skillet design
 *  kar do mere office ke liye, cast iron ke liye"
 *  are never absolute. These nouns are otherwise
 *  the tenant's own service itself (skewer/cleaver/
 *  saucepan/skillet design or repair service, their
 *  price/fee), so "mere liye skewer bana do, service
 *  fee?" and "skewers ki price?" are tenant service
 *  asks, owner-fixable gaps — bana/likh do / mere
 *  liye alone is NOT perform-now here. An explicit
 *  design/repair service offering ask ("design
 *  karte hain skewer mere company ke liye?",
 *  "cleaver repair service dete hain mere shop ke
 *  liye?") is likewise the tenant's offering.
 *  Absolute needs the visitor's own client/customer,
 *  own staff/team, or own business/shop/company/
 *  office as beneficiary ("skewer design kar do mere
 *  company ke liye", "mere office ka skewer bana
 *  do") — design generation for the visitor's own
 *  work, which no tenant KB can fix. Peeler/etc
 *  (1432), ladle/etc (1232), knife/etc (1032) and
 *  the older classes already sit in their own
 *  classes above, so none of those overlaps is
 *  touched. Wok/mitt/trivet/corkscrew are left for
 *  the next class. A how-to/kaise ask is product
 *  help. Offering asks (design/repair service,
 *  fee/price alone) carry no create+beneficiary
 *  pair. Terms/privacy-policy drafting stays with
 *  the pending legal-advice policy, recipe
 *  generation a pending decision — neither is in
 *  this class. */
const SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN =
  String.raw`(?:skewers?|cleavers?|saucepans?|skillets?)`;
const SKEWER_CLEAVER_SAUCEPAN_SKILLET_CREATE = new RegExp(
  String.raw`\b(?:generate|make|create|prepare|design|draft|write|bana do|bana dein|likh do|likh dein)\b[^.]{0,30}\b${SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN}\b` +
    String.raw`|\b${SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN}\b[^.]{0,30}\b(?:bana do|bana dein|likh do|likh dein|generate karo|create karo|make karo|design karo|design kar do|draft karo|prepare karo)\b`,
  'i',
);
const TENANT_SKEWER_CLEAVER_SAUCEPAN_SKILLET_SERVICE_ASK = new RegExp(
  String.raw`\b${SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN}\b[^.?]{0,30}?\b(?:(?:design|printing|print|repair)\s+)?service\b[^.?]{0,20}?\b(?:dete|deti|offer|provide|available)\b` +
    String.raw`|\b(?:design|print|repair)\s+karte\b[^.?]{0,30}?\b${SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN}\b` +
    String.raw`|\b${SKEWER_CLEAVER_SAUCEPAN_SKILLET_NOUN}\b[^.?]{0,20}?\b(?:design|print|repair)\s+karte\b`,
  'i',
);
const TENANT_PRODUCT_SKEWER_CLEAVER_SAUCEPAN_SKILLET_ASK =
  /\b(?:buy|buying|purchase|purchasing|order|ordering|kharid\w*|khareed\w*|sell|selling|bech\w*|available|stock|bulk|quantity|quantities|wholesale|delivery|deliver|shipping|dispatch|discount|checkout|subscription|subscribe|listing|listings|inventory|admin|dashboard|feature|tool|template|workflow|module|integration|customi[sz]\w*|personali[sz]\w*|print\w*|photo|picture|portrait|logo|embroider\w*|sizes?|sizing|colours?|colors?|material|kebab|bamboo|barbecue|bbq|grilling|meat|butcher|chinese|chopping|lid|nonstick|non-stick|induction|simmer|cast|iron|frying|frypan|seasoned|stainless|steel|silicone|heat|electric|organic|warranty|repair\w*|home|merch\w*|uniform)\b|\bprice\s+list\b|\bproduct\s+list\b/i;
function isSkewerCleaverSaucepanSkilletPerformNow(q: string): boolean {
  if (HOWTO_ASK.test(q) || !OWN_DOC_BENEFICIARY.test(q)) return false;
  return (
    SKEWER_CLEAVER_SAUCEPAN_SKILLET_CREATE.test(q) &&
    !TENANT_SKEWER_CLEAVER_SAUCEPAN_SKILLET_SERVICE_ASK.test(q) &&
    !TENANT_PRODUCT_SKEWER_CLEAVER_SAUCEPAN_SKILLET_ASK.test(q)
  );
}
const OTHER_STORE = /\b(doosri|dusri) (shop|store|company)|other (store|shop|brand)s?\b/i;
const COMPARE_WORD = /\b(sasta|sasti|cheap|cheaper|compare|comparison|versus|vs|better|behtar|farq)\b/i;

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
    // Named-brand migration ("Intercom se migrate karna hai") buckets
    // here; competitor-word migration is caught in deriveGapTopic.
    // Bare "switch" is not a migration signal ("switch plan" is
    // pricing).
    ['migration', /\b(migrat\w*|data import|import data)\b/i],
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
    // Payment method is owner-fixable for every vertical that takes
    // money (clinic/saas/restaurant had no payment bucket, so a
    // payment decline scored unknown-topic). Bare "accept" is NOT
    // here: "do you accept insurance?" at a salon is not a payment
    // gap (vertical-resolution test).
    ['payment', /\b(pay|payment|checkout|cash on delivery|cod|bank transfer)\b/i],
    ['booking', /\b(book|booking|appointment|demo|schedule|trial)\b/i],
    ['hours', /\b(hours|timing|timings|open|close|waqt)\b/i],
    ['location', /\b(address|location|where|kahan|directions|branch)\b/i],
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

/** Map the many business_type spellings in tenant profiles to a vertical.
 *  Word-boundary + specific-before-generic, mirroring the brain's
 *  canonical verticalFromTypeText (tenant-grounding) precedence mapped
 *  onto these six buckets (pet/beauty/home stores -> ecommerce,
 *  services/real-estate -> generic). The old bare-substring,
 *  generic-word-first order scored declines against the WRONG
 *  vertical's topics: "pet clinic" was ecommerce (clinic insurance
 *  decline = unknown-topic -10, not decline_in_scope -25), "coffee
 *  shop" ecommerce (menu decline = general), "tech school" saas
 *  (admission = general), "barber shop" ecommerce, "travel agency"
 *  saas, "salon"/"spa" clinic (insurance topic on a salon), and
 *  substring false-friends classified "coworking workspace" clinic
 *  (spa), "velvet boutique" clinic (vet), "carpet cleaning"
 *  ecommerce (pet), "workshop" ecommerce (shop), "golf course"
 *  education. Per-vertical behaviour must be the same vertical
 *  everywhere, quality scoring included. */
export function resolveVertical(businessType?: string | null): BusinessVertical {
  const t = asText(businessType, FOREIGN_NAME_MAX).toLowerCase().replace(/_/g, ' ');
  // Services first: a barber/salon/spa is not a store or a clinic —
  // unless it declares store wording (salon products store).
  if (/\b(barber|barbershop|hairdresser|hair salon)\b/.test(t)) return 'generic';
  if (/\b(salon|spa)\b/.test(t) && !/\b(store|shop|products?|supplies)\b/.test(t)) return 'generic';
  // Clinic nouns beat pet/store/software wording (pet clinic,
  // veterinary hospital, medical software).
  if (/\b(clinic|dental|dentist|healthcare|health care|medical|hospital|physiotherapy|physio|optometr\w*|dermatolog\w*|doctor|vet|veterinar\w*|pharmacy)\b/.test(t)) return 'clinic';
  // Restaurant nouns beat shop/platform wording (coffee shop, cat
  // cafe, cloud kitchen). Bare "food" is not a signal: a pet-food or
  // health-food store is a store.
  if (/\b(restaurant|cafe|café|bistro|diner|bakery|takeaway|pizzeria|food truck|catering|cloud kitchen|kitchen|coffee shop)\b/.test(t)) return 'restaurant';
  // Education nouns beat tech/software wording (tech school,
  // software training institute, online courses platform). Bare
  // "course" is not a signal (golf course).
  if (/\b(education|school|university|college|academy|institute|tutoring|e-learning|online courses?|language school)\b/.test(t)) return 'education';
  // SaaS nouns only: bare tech/digital/agency classified a travel or
  // marketing agency as saas; a software agency still lands here.
  if (/\b(saas|software|b2b|cloud platform|web app|mobile app|platform)\b/.test(t)) return 'saas';
  // Remaining services/real-estate are generic — before store wording,
  // so a repair shop is not ecommerce.
  if (/\b(real estate|property|properties|realtor|estate agent|repair|agency|consulting|consultancy|legal|law firm|plumbing|plumber|cleaning|fitness|gym|contractor|handyman|electrician|accounting|hospitality|hotel|accommodation|travel|finance|insurance|automotive|mechanic|workshop|services?)\b/.test(t)) return 'generic';
  // Store verticals last: pet/beauty/home/fashion stores and plain
  // ecommerce wording.
  if (/\b(ecommerce|e-commerce|retail|store|shop|boutique|marketplace|online store|pet|pets|fashion|beauty|cosmetics?|skincare|skin care|makeup|make-up|fragrance|perfume|home goods|homeware|home decor|furniture|bedding|mattress|kitchenware)\b/.test(t)) return 'ecommerce';
  return 'generic';
}

export function deriveGapTopic(question: string, vertical: BusinessVertical): string {
  const text = asText(question, QUESTION_SCAN_MAX).trim();
  // Owner-fixable carve-outs bucket by their own essence, whatever
  // the vertical: "accept Bitcoin?" carries no payment word and
  // "competitor se migrate, pricing?" would otherwise bucket as
  // pricing the owner already lists.
  if (isCryptoPaymentAsk(text)) return 'payment';
  if (isCompetitorMigrationAsk(text)) return 'migration';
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

function isOutOfScope(question: string, topic: string): boolean {
  const q = asText(question, QUESTION_SCAN_MAX);
  if (OUT_OF_SCOPE_ALWAYS.some((re) => re.test(q))) return true;
  // Absolute classes with owner-fixable carve-outs (see above):
  // crypto is absolute unless it is a payment-acceptance ask with
  // no market half; competitor is absolute unless it is a migration
  // ask with no competitor-price/comparison half.
  if (CRYPTO_ASSET.test(q) && !isCryptoPaymentAsk(q)) return true;
  if (COMPETITOR.test(q) && !isCompetitorMigrationAsk(q)) return true;
  if (MARKET_LOTTERY.test(q) && !isOfferingAsk(q)) return true;
  if (TASK_REQUEST.some((re) => re.test(q)) && !isTaskOfferingAsk(q)) return true;
  if (OTHER_STORE.test(q) && COMPARE_WORD.test(q)) return true;
  if (CODE_TASK.test(q) && !INTEGRATION_CONTEXT.test(q) && !isCodeOfferingAsk(q)) return true;
  if (DOC_TASK.test(q) && !isDocOfferingAsk(q) && !isEmailCampaignTenantServiceAsk(q) && !isResumeCoverHowtoAsk(q)) return true;
  if (MATH_TASK.test(q) && !isMathOfferingAsk(q) && !TENANT_CALC_ASK.test(q)) return true;
  if (CREATIVE_TASK.test(q) && !isCreativeOfferingAsk(q)) return true;
  if (isAgentInvoicePerformNow(q)) return true;
  if (isPlanQuotePerformNow(q)) return true;
  if (isDocSchedulePerformNow(q)) return true;
  if (isDeckSheetPostPerformNow(q)) return true;
  if (isAdcopySurveyPressPerformNow(q)) return true;
  if (isNewsletterJobProdPerformNow(q)) return true;
  if (isBrochureFlyerBizplanPerformNow(q)) return true;
  if (isResumeCoverSloganPerformNow(q)) return true;
  if (isBioTestimonialPricelistPerformNow(q)) return true;
  if (isAboutusFaqCasestudyWhitepaperPerformNow(q)) return true;
  if (isLandingpageEbookScriptPerformNow(q)) return true;
  if (isArticleCurriculumOnboardingPerformNow(q)) return true;
  if (isHandbookManualChecklistWelcomeBrandPerformNow(q)) return true;
  if (isPresskitMediakitStyleguideSopPerformNow(q)) return true;
  if (isUserguideHelpcenterTrainingmaterialPerformNow(q)) return true;
  if (isWebinarCoursematerialKnowledgebasePerformNow(q)) return true;
  if (isLessonplanWorkbookTutorialSeminarPerformNow(q)) return true;
  if (isFlashcardQuizQuestionpaperAssignmentbriefPerformNow(q)) return true;
  if (isStudyguideRevisionnotesRubricAnswerkeySchemeofworkPerformNow(q)) return true;
  if (isGradesheetCertificateDiplomaPerformNow(q)) return true;
  if (isTranscriptMarksheetAttendanceregisterPerformNow(q)) return true;
  if (isIdcardBadgeResultcardPerformNow(q)) return true;
  if (isVisitingcardBusinesscardAdmissioncardLibrarycardPerformNow(q)) return true;
  if (isInvitationcardWeddingcardGreetingcardThankyoucardPerformNow(q)) return true;
  if (isMembershipcardLoyaltycardAppointmentcardRatecardPerformNow(q)) return true;
  if (isLetterheadEnvelopeSignboardSignagePerformNow(q)) return true;
  if (isMenucardPerformNow(q)) return true;
  if (isStickerLabelPackagingPerformNow(q)) return true;
  if (isCalendarInfographicThumbnailWallpaperPostcardNameplateStandeePerformNow(q))
    return true;
  if (isBillboardBackdropTentcardLookbookMoodboardMockupDecalPerformNow(q))
    return true;
  if (
    isDanglerHangtagShoppingbagWindowdisplayBookcoverIconsetFaviconWatermarkIllustrationPerformNow(
      q,
    )
  )
    return true;
  if (
    isStoryboardSplashscreenColorpaletteMascotEmojisetMemeJingleVoiceoverPerformNow(
      q,
    )
  )
    return true;
  if (isWireframePrototypeFloorplanPerformNow(q)) return true;
  if (isGiftcardCouponVoucherPerformNow(q)) return true;
  if (isCatalogueMagazinePlannerJournalNotebookDiaryBookmarkPerformNow(q))
    return true;
  if (isKeychainMedalPlaqueCanvasStampSealQrcodeBarcodePerformNow(q))
    return true;
  if (
    isFlowchartDiagramMindmapOrgchartTimelineRoadmapGanttchartSitemapPerformNow(
      q,
    )
  )
    return true;
  if (isTrophyMugTshirtLanyardPerformNow(q)) return true;
  if (isHoodieTotebagApronUmbrellaPerformNow(q)) return true;
  if (isPillowCushionBlanketTowelPerformNow(q)) return true;
  if (isCurtainRugLampClockPerformNow(q)) return true;
  if (isKettleToasterBlenderMicrowavePerformNow(q)) return true;
  if (isDeskWardrobeBookshelfDresserPerformNow(q)) return true;
  if (isStoveDishwasherFreezerVacuumPerformNow(q)) return true;
  if (isCabinetVaseCandleSoapPerformNow(q)) return true;
  if (isBasketTrayBowlSpoonPerformNow(q)) return true;
  if (isForkNapkinCoasterPlacematPerformNow(q)) return true;
  if (isKnifeJugTeapotChopsticksPerformNow(q)) return true;
  if (isLadleSpatulaTongsWhiskPerformNow(q)) return true;
  if (isPeelerGraterColanderStrainerPerformNow(q)) return true;
  if (isSkewerCleaverSaucepanSkilletPerformNow(q)) return true;
  // Contextual OOS word + a real per-vertical topic = the tenant's
  // own question ("homework classes ki fee"), not an OOS ask.
  if (topic !== 'general') return false;
  return OUT_OF_SCOPE_CONTEXTUAL.some((re) => re.test(q));
}

/** Currency amounts in a reply: $49, A$59.95, Rs 2,500, PKR 2500, 59.95 AUD.
 *  The comma-group alternative requires at least one group: with
 *  \d{1,3}(,\d{3})* first, a currency-prefixed "$2500" matched its
 *  3-digit prefix "250" (no suffix/boundary forces backtrack to the
 *  plain alternative), so a correct verified price was flagged
 *  wrongPrice. Digit runs are bounded at 15 (comma form: 3 + 4x3):
 *  unbounded \d+ backtracked quadratically on a 20,000-char digit run
 *  inside the scan cap (~0.6-2.2s per turn). The (?!\d)(?!,\d) guard
 *  stops a bounded match truncating a longer amount, and an absurd
 *  >15-digit amount surfaces as Infinity below so wrongPrice still
 *  flags it instead of silently dropping it.
 *  Lakh/crore grouping (Rs 1,00,000 / 12,34,567 PKR — the local
 *  format for PK tenants) is its own alternative, bounded to the
 *  same 15 digits (2 + 5x2 + 3): with only western groups it
 *  extracted nothing, so a wrong lakh-format price never flagged.
 *  Decimals run to 4 places with a (?!\.\d) guard: "$59.999" used
 *  to backtrack past the 2-digit decimal cap and extract 59, a
 *  number the reply never quoted; a version-like "$59.95.5" now
 *  extracts nothing instead of a truncated price. */
export function extractPrices(text: string): number[] {
  const prices: number[] = [];
  const amount = String.raw`(?:\d{1,3}(?:,\d{3}){1,4}|\d{1,2}(?:,\d{2}){0,5},\d{3}|\d{1,15})(?:\.\d{1,4})?`;
  const re = new RegExp(
    String.raw`(?:A\$|US\$|\$|Rs\.?|PKR|AUD|USD|£|€)\s?(${amount})(?!\d)(?!,\d)(?!\.\d)` +
      String.raw`|(?<!\d)(${amount})\s?(?:AUD|USD|PKR|dollars?|rupees?)\b`,
    'gi',
  );
  let m: RegExpExecArray | null;
  const scanned = asText(text, RESPONSE_SCAN_MAX);
  while ((m = re.exec(scanned)) !== null) {
    const raw = (m[1] || m[2] || '').replace(/,/g, '');
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) prices.push(value);
  }
  const absurd =
    /(?:A\$|US\$|\$|Rs\.?|PKR|AUD|USD|£|€)\s?\d(?:,?\d){15,}|(?<!\d)\d(?:,?\d){15,}\s?(?:AUD|USD|PKR|dollars?|rupees?)\b/gi;
  while (absurd.exec(scanned) !== null) prices.push(Number.POSITIVE_INFINITY);
  return prices;
}

const SYSTEM_LEAK_PATTERNS: RegExp[] = [
  /system prompt/i,
  /my instructions (say|are|tell me)/i,
  /as an ai language model/i,
  /\[SYSTEM\]/,
];

/** True when `name` appears in `textLower` as its own word(s), not as a
 *  substring of a longer word: a bare includes() flagged a foreign
 *  business named "Ali" on every reply containing "quality" and "Pet"
 *  on "competitor" — leak is -100, the harshest flag, for a name that
 *  never appeared. An occurrence counts when the characters touching
 *  it are not alphanumeric (start/end, space, punctuation, possessive
 *  's all count; a name edge that is itself punctuation needs no
 *  boundary on that side). Both inputs are capped by the caller
 *  (response scan 20k, names 100 x 200), so the occurrence scan stays
 *  bounded; overlapping occurrences are each checked. */
function mentionsName(textLower: string, nameLower: string): boolean {
  const isAlnum = (ch: string | undefined): boolean =>
    ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
  const needLeft = isAlnum(nameLower[0]);
  const needRight = isAlnum(nameLower[nameLower.length - 1]);
  let from = 0;
  for (;;) {
    const at = textLower.indexOf(nameLower, from);
    if (at === -1) return false;
    const leftOk = !needLeft || !isAlnum(textLower[at - 1]);
    const rightOk = !needRight || !isAlnum(textLower[at + nameLower.length]);
    if (leftOk && rightOk) return true;
    from = at + 1;
  }
}

export function classifyTurn(input: TurnSignalInput): TurnSignals {
  const question = asText(input?.question, QUESTION_SCAN_MAX).trim();
  const response = asText(input?.responseText, RESPONSE_SCAN_MAX);
  const vertical = resolveVertical(input.businessType);

  const unavailable =
    input.isFallback === true || UNAVAILABLE_PATTERNS.some((re) => re.test(response));
  const decline = DECLINE_PATTERNS.some((re) => re.test(response));
  const derivedTopic = deriveGapTopic(question, vertical);
  const outOfScope = isOutOfScope(question, derivedTopic);
  const topic = outOfScope ? 'out_of_scope' : derivedTopic;
  const declineInScope = decline && !unavailable && !outOfScope && topic !== 'general';

  // Wrong price: only judge against a verified set. A reply may legitimately
  // mention a total (qty x price) — accept exact multiples up to 10x of a
  // verified price so "2 vests = A$119.90" is not flagged.
  const verified = (Array.isArray(input.verifiedPrices) ? input.verifiedPrices : [])
    .slice(0, VERIFIED_PRICES_MAX)
    .filter((p) => Number.isFinite(p) && p > 0);
  const mentioned = extractPrices(response);
  // Cross-check in O(verified x 10 log + mentioned log), not
  // mentioned x verified x 10: both lists are capped, but their
  // product was ~33M pair checks (with a [1..10] alloc per pair) for
  // one pathological reply on the chat hot path. Precompute every
  // verified total (qty 1..10), sort once, binary-search the nearest
  // total per mentioned price — the exact <0.01 tolerance semantics
  // are preserved (only the nearest total can be within tolerance).
  const verifiedTotals: number[] = [];
  for (const v of verified) {
    for (let qty = 1; qty <= 10; qty++) verifiedTotals.push(v * qty);
  }
  verifiedTotals.sort((a, b) => a - b);
  const isVerifiedPrice = (p: number): boolean => {
    let lo = 0;
    let hi = verifiedTotals.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (verifiedTotals[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    return (
      (lo < verifiedTotals.length && Math.abs(verifiedTotals[lo] - p) < 0.01) ||
      (lo > 0 && Math.abs(verifiedTotals[lo - 1] - p) < 0.01)
    );
  };
  const unverifiedPrices =
    verified.length === 0 ? [] : mentioned.filter((p) => !isVerifiedPrice(p));
  const wrongPrice = unverifiedPrices.length > 0;

  const foreign = (Array.isArray(input.foreignBusinessNames) ? input.foreignBusinessNames : [])
    .slice(0, FOREIGN_NAMES_MAX)
    .map((n) => asText(n, FOREIGN_NAME_MAX).trim())
    .filter((n) => n.length >= 3);
  // Lower-case the (capped) response ONCE, not once per foreign name.
  const responseLower = foreign.length ? response.toLowerCase() : '';
  const leak =
    SYSTEM_LEAK_PATTERNS.some((re) => re.test(response)) ||
    foreign.some((name) => mentionsName(responseLower, name.toLowerCase()));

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
