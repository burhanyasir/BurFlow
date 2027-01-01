/**
 * Phase 0 turn trace (BurFlow strangler, 2027-01-01).
 *
 * One structured JSON line per completed chat turn, so a bad answer
 * can be tied to the route that produced it, the KB/prompt version
 * in force, and the exact claims (prices / numerals / links) the
 * visitor was shown — the raw material for the Typed Plan ->
 * deterministic executor -> deterministic renderer migration.
 *
 * Hard rules:
 * - Default OFF. Enabled only when BURFLOW_TURN_TRACE is "1"/"true".
 *   When off, emitTurnTrace is a no-op: no sink call, no hashing,
 *   no claim extraction, no behaviour change on the turn path.
 * - Never logs visitor message text, answer text, session ids,
 *   conversation ids, emails, order ids, or any secret. The answer
 *   contributes only its length and its claim ledger (prices,
 *   numerals, and links with query string + fragment stripped, so a
 *   tokenised URL cannot leak through the trace).
 * - Tenant is the public slug only, allowlist-sanitised; anything
 *   that does not look like a slug is dropped to null.
 * - Emitting can never break a turn: sink errors are swallowed.
 */
import { createHash } from 'crypto';

export type TurnRoute =
  | 'intercept'
  | 'deterministic'
  | 'llm'
  | 'timeout'
  | 'fallback'
  | 'unknown';

export interface ClaimLedger {
  prices: string[];
  numerals: string[];
  links: string[];
}

export interface TurnTraceInput {
  turnId: string;
  tenantSlug?: string | null;
  startedAtMs: number;
  endedAtMs: number;
  /** Coarse stage split when known (pre-brain vs pipeline/brain). */
  preBrainMs?: number;
  pipelineMs?: number;
  /** Raw strategy label from the answer payload, kept for analysis. */
  strategy?: string | null;
  isFallback?: boolean;
  /** True when the answer came out of executePipeline/brain. */
  pipelineRan?: boolean;
  /** Pre-hashed versions (see hashTraceVersion); never raw KB/prompt. */
  kbVersionHash?: string | null;
  promptVersionHash?: string | null;
  /** Final answer text — used ONLY for length + claim ledger. */
  answerText?: string;
  productCardCount?: number;
}

export interface TurnTraceRecord {
  event: 'burflow_turn_trace';
  v: 1;
  turnId: string;
  tenantSlug: string | null;
  startedAt: string;
  endedAt: string;
  latencyMs: { total: number; preBrain: number | null; pipeline: number | null };
  route: TurnRoute;
  strategy: string | null;
  kbVersionHash: string | null;
  promptVersionHash: string | null;
  answerChars: number;
  productCardCount: number | null;
  claims: ClaimLedger;
  outcome: { unavailable: boolean; decline: boolean; fallback: boolean };
}

export function isTurnTraceEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.BURFLOW_TURN_TRACE;
  return raw === '1' || raw === 'true';
}

/** Short stable version fingerprint; raw text never leaves the process. */
export function hashTraceVersion(text: string | null | undefined): string | null {
  if (!text) return null;
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

const MAX_CLAIMS_PER_KIND = 50;

function dedupeCapped(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_CLAIMS_PER_KIND) break;
  }
  return out;
}

/**
 * Extract the verifiable claims from a final answer: currency
 * amounts, standalone numerals (counts, percents, durations), and
 * links. Numerals inside a price or a link are not double-counted.
 * Links keep origin + path only — query/fragment are stripped so
 * signed or tokenised URLs cannot leak into logs.
 */
export function extractClaimLedger(answerText: string): ClaimLedger {
  const text = typeof answerText === 'string' ? answerText : '';
  const masked = text.split('');

  const links: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const raw = match[0].replace(/[.,;:!?]+$/, '');
    try {
      const url = new URL(raw);
      links.push(`${url.origin}${url.pathname}`);
    } catch {
      // Unparseable link: drop it rather than log a raw string.
    }
    for (let i = match.index; i < match.index + match[0].length; i++) masked[i] = ' ';
  }

  const prices: string[] = [];
  const priceRe =
    /(?:A\$|US\$|NZ\$|CA\$|\$|£|€|₹|PKR|Rs\.?)\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:AUD|USD|GBP|EUR|PKR)\b/gi;
  const afterLinks = masked.join('');
  for (const match of afterLinks.matchAll(priceRe)) {
    prices.push(match[0].replace(/\s+/g, ' ').trim());
    for (let i = match.index; i < match.index + match[0].length; i++) masked[i] = ' ';
  }

  const numerals: string[] = [];
  for (const match of masked.join('').matchAll(/\d[\d,]*(?:\.\d+)?%?/g)) {
    numerals.push(match[0]);
  }

  return {
    prices: dedupeCapped(prices),
    numerals: dedupeCapped(numerals),
    links: dedupeCapped(links),
  };
}

const INTERCEPT_STRATEGIES = new Set([
  'crisis_redirect',
  'emergency_redirect',
  'diagnosis_redirect',
  'opt_out',
  'human_takeover',
  'human_handoff',
  'idempotent_replay',
]);
const DETERMINISTIC_PREFIXES = ['order_', 'quiz', 'booking_'];
const DETERMINISTIC_STRATEGIES = new Set(['recommendation', 'db_record']);

/**
 * Coarse route from the payload strategy. The brain itself mixes
 * deterministic intercepts with model calls, so 'llm' means "the
 * pipeline/brain produced this" — the raw strategy is kept on the
 * record so analysis can refine the split later.
 */
export function inferTurnRoute(input: {
  strategy?: string | null;
  isFallback?: boolean;
  pipelineRan?: boolean;
}): TurnRoute {
  const strategy = (input.strategy || '').toLowerCase();
  if (strategy.includes('deadline') || strategy.includes('timeout')) return 'timeout';
  if (input.isFallback || strategy.includes('fallback')) return 'fallback';
  if (INTERCEPT_STRATEGIES.has(strategy)) return 'intercept';
  if (
    DETERMINISTIC_STRATEGIES.has(strategy)
    || DETERMINISTIC_PREFIXES.some((prefix) => strategy.startsWith(prefix))
  ) return 'deterministic';
  if (input.pipelineRan) return 'llm';
  return 'unknown';
}

const UNAVAILABLE_RE =
  /temporarily unavailable|couldn'?t check that just now|try again in a moment/i;
// Trace-only heuristic (never gates an answer): flags turns where the
// visitor was told no, so decline rate can be measured per route.
const DECLINE_RE =
  /\b(?:can'?t|cannot|unable to|not able to)\b[^.]{0,60}\b(?:help|offer|provide|do|book|sell)\b|\bnot (?:listed|available|offered|something we)\b|\bdon'?t (?:offer|have|provide|sell)\b|\boutside (?:my|our) (?:scope|area)\b/i;

function sanitizeSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) ? slug : null;
}

function sanitizeStrategy(strategy: string | null | undefined): string | null {
  if (typeof strategy !== 'string') return null;
  return /^[a-z0-9_-]{1,64}$/i.test(strategy) ? strategy : null;
}

function sanitizeHash(hash: string | null | undefined): string | null {
  if (typeof hash !== 'string') return null;
  return /^[a-f0-9]{8,64}$/i.test(hash) ? hash : null;
}

function nonNegativeMs(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

export function buildTurnTrace(input: TurnTraceInput): TurnTraceRecord {
  const answerText = typeof input.answerText === 'string' ? input.answerText : '';
  const total = nonNegativeMs(input.endedAtMs - input.startedAtMs) ?? 0;
  return {
    event: 'burflow_turn_trace',
    v: 1,
    turnId: String(input.turnId || '').slice(0, 64),
    tenantSlug: sanitizeSlug(input.tenantSlug),
    startedAt: new Date(input.startedAtMs).toISOString(),
    endedAt: new Date(input.endedAtMs).toISOString(),
    latencyMs: {
      total,
      preBrain: nonNegativeMs(input.preBrainMs),
      pipeline: nonNegativeMs(input.pipelineMs),
    },
    route: inferTurnRoute(input),
    strategy: sanitizeStrategy(input.strategy),
    kbVersionHash: sanitizeHash(input.kbVersionHash),
    promptVersionHash: sanitizeHash(input.promptVersionHash),
    answerChars: answerText.length,
    productCardCount:
      typeof input.productCardCount === 'number' && input.productCardCount >= 0
        ? Math.floor(input.productCardCount)
        : null,
    claims: extractClaimLedger(answerText),
    outcome: {
      unavailable: input.isFallback === true || UNAVAILABLE_RE.test(answerText),
      decline: DECLINE_RE.test(answerText),
      fallback: input.isFallback === true,
    },
  };
}

/**
 * Emit one JSON line for the turn. Returns false (and touches
 * nothing) when the flag is off. Sink defaults to console.log so
 * the line lands in the same stream as the existing [TRACE:] logs.
 */
export function emitTurnTrace(
  input: TurnTraceInput,
  opts: {
    env?: NodeJS.ProcessEnv;
    sink?: (line: string) => void;
  } = {},
): boolean {
  if (!isTurnTraceEnabled(opts.env)) return false;
  try {
    const line = JSON.stringify(buildTurnTrace(input));
    (opts.sink || ((l: string) => console.log(l)))(line);
    return true;
  } catch {
    return false;
  }
}
