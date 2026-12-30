/**
 * Multi-model routing for the BurFlow brain (2026-12-30 pivot:
 * English pilot quality first, Roman Urdu + Arabic beta).
 *
 * Before this module every provider had exactly one model and the
 * fallback chain was a fixed provider order capped at two attempts:
 * a simple "how does delivery work?" and a multi-part comparison
 * over a large retrieved context got the same model, a rate-limited
 * provider kept its ladder slot turn after turn, and a reply that
 * failed the numeric verifier was discarded with no second-model
 * repair attempt.
 *
 * This module is pure (no I/O, no env reads) so routing decisions
 * are unit-testable: the brain builds the configured candidate list
 * (provider account + fast/quality model names from env), this
 * module classifies the task and orders attempts by task fit,
 * relative cost, expected/observed latency and provider health.
 *
 * Cost units are RELATIVE planning weights (fast small model = 1),
 * not a price claim — provider pricing changes and is the
 * operator's env choice; the router only needs "this attempt is
 * roughly N× the cheapest" to trade cost against quality/latency.
 */

export type ModelTask = 'general' | 'complex';
export type ModelTier = 'fast' | 'quality';

export interface ModelCandidate {
  /** Stable attempt identity, e.g. "groq-1:fast". Health is keyed by account. */
  id: string;
  provider: string;
  /** Account identity for cooldown/dedupe, e.g. "groq-1", "gemini-2". */
  account: string;
  model: string;
  tier: ModelTier;
  /** Relative cost weight (cheapest fast model = 1). */
  costUnits: number;
  /** Expected latency class in ms before any observation. */
  latencyClassMs: number;
  /** 0..1 expected answer quality for grounded general questions. */
  quality: number;
}

export interface TaskClassification {
  task: ModelTask;
  reasons: string[];
}

/**
 * Task shape decides the tier. Exactness turns (price/total maths,
 * policy dates, capture flows) never reach a model at all — the
 * deterministic chain owns them (llm-first classifyRoute) — so this
 * only splits the general questions that DO reach a model:
 *  - general: one straightforward question, small context. Fast /
 *    cheap model first; latency and cost dominate.
 *  - complex: comparison, multi-part, recommendation, long message
 *    or large retrieved context, Arabic (beta — quality first so
 *    the beta surface is judged on the best available model).
 *    Quality dominates; cost is a tiebreak.
 */
export function classifyModelTask(input: {
  message: string;
  contextChars?: number;
  language?: string;
}): TaskClassification {
  const m = ` ${String(input.message || '').toLowerCase()} `;
  const reasons: string[] = [];
  if (/\b(compare|comparison|versus|vs\.?|difference between|pros and cons|advantages|disadvantages|which (one )?(is )?(better|best)|recommend|suggest|should i|worth it)\b/.test(m)) {
    reasons.push('comparison/recommendation');
  }
  const questions = (String(input.message || '').match(/\?/g) || []).length;
  if (questions >= 2) reasons.push('multi-question');
  if (/\b(and also|also,|as well as|plus,|secondly|another question)\b/.test(m) && questions >= 1) {
    reasons.push('multi-part');
  }
  if (String(input.message || '').length > 220) reasons.push('long-message');
  if ((input.contextChars || 0) > 8000) reasons.push('large-context');
  if (input.language === 'arabic') reasons.push('arabic-beta');
  return { task: reasons.length ? 'complex' : 'general', reasons };
}

interface AccountHealth {
  ewmaLatencyMs: number | null;
  consecutiveFailures: number;
  cooldownUntil: number;
  successes: number;
  failures: number;
}

/**
 * In-memory provider health: observed latency (EWMA) and a circuit
 * breaker. A 429 cools the account down for 60s, other failures
 * after two in a row for 30s — the old fixed ladder re-tried a
 * rate-limited first provider every turn and burned the reserve
 * budget before the healthy fallback was reached. Cooldown never
 * removes the LAST configured account (a cooled-down attempt beats
 * no attempt). State is per-process and resets on deploy, which is
 * the right lifetime for rate-limit windows.
 */
export class ModelHealth {
  private accounts = new Map<string, AccountHealth>();

  private entry(account: string): AccountHealth {
    let e = this.accounts.get(account);
    if (!e) {
      e = { ewmaLatencyMs: null, consecutiveFailures: 0, cooldownUntil: 0, successes: 0, failures: 0 };
      this.accounts.set(account, e);
    }
    return e;
  }

  recordSuccess(account: string, latencyMs: number): void {
    const e = this.entry(account);
    e.successes++;
    e.consecutiveFailures = 0;
    e.cooldownUntil = 0;
    e.ewmaLatencyMs = e.ewmaLatencyMs === null
      ? latencyMs
      : Math.round(e.ewmaLatencyMs * 0.7 + latencyMs * 0.3);
  }

  recordFailure(account: string, status?: number, now = Date.now()): void {
    const e = this.entry(account);
    e.failures++;
    e.consecutiveFailures++;
    if (status === 429) e.cooldownUntil = now + 60_000;
    else if (e.consecutiveFailures >= 2) e.cooldownUntil = now + 30_000;
  }

  isCoolingDown(account: string, now = Date.now()): boolean {
    return (this.accounts.get(account)?.cooldownUntil || 0) > now;
  }

  observedLatencyMs(account: string): number | null {
    return this.accounts.get(account)?.ewmaLatencyMs ?? null;
  }

  snapshot(): Record<string, AccountHealth> {
    return Object.fromEntries([...this.accounts.entries()].map(([k, v]) => [k, { ...v }]));
  }
}

export interface PlannedAttempt extends ModelCandidate {
  score: number;
  reason: string;
}

/**
 * Order attempts for a task.
 *  - An explicit operator pin (LLM_PROVIDER) wins outright: pinned
 *    provider's candidates first (tier by task), others after as
 *    fallback — the pin is a preference, never a single point of
 *    failure (previous behaviour, kept).
 *  - General: score = cost + latency — cheapest/fastest first.
 *  - Complex: quality first (quality tier before fast), then
 *    latency, then cost.
 *  - Observed latency replaces the latency class when known, so a
 *    provider that has been slow this process lifetime sinks.
 *  - Cooling-down accounts sink below healthy ones but stay in the
 *    plan when nothing healthy remains.
 *  - One attempt per account in the first pass; a second model on
 *    the same account is appended only when `allowSameAccountRetry`
 *    (verifier repair: a quality model on the same provider is a
 *    genuine second opinion when no other provider is configured).
 */
export function planModelAttempts(
  candidates: ModelCandidate[],
  task: ModelTask,
  opts: {
    pin?: string;
    health?: ModelHealth;
    now?: number;
    maxAttempts?: number;
    allowSameAccountRetry?: boolean;
  } = {},
): PlannedAttempt[] {
  const now = opts.now ?? Date.now();
  const pin = (opts.pin || '').trim().toLowerCase();
  const scored = candidates.map((c) => {
    const observed = opts.health?.observedLatencyMs(c.account);
    const latency = observed ?? c.latencyClassMs;
    const cooling = opts.health?.isCoolingDown(c.account, now) ? 1 : 0;
    const pinned = pin && c.provider.toLowerCase() === pin ? 0 : 1;
    // Lower is better. Weights keep the three signals comparable:
    // latency in seconds, cost units, quality as a 0..10 penalty.
    const score = task === 'complex'
      // Quality tier dominates: a fast model whose nominal quality
      // is close must not beat the operator's quality model on a
      // complex question by being cheaper.
      ? (c.tier === 'quality' ? 0 : 2) + (1 - c.quality) * 10
        + latency / 2000 + c.costUnits * 0.25
      : c.costUnits + latency / 1500 + (1 - c.quality) * 1.5;
    return {
      ...c,
      score: Math.round(score * 100) / 100,
      reason: `${task}/${c.tier} cost=${c.costUnits} latency=${latency}ms${observed !== null && observed !== undefined ? '(observed)' : ''} quality=${c.quality}${cooling ? ' cooling-down' : ''}${pin && !pinned ? ' pinned' : ''}`,
      _pinned: pinned,
      _cooling: cooling,
    };
  });
  scored.sort((a, b) =>
    a._pinned - b._pinned
    || a._cooling - b._cooling
    || a.score - b.score
    || a.id.localeCompare(b.id));

  const max = Math.max(1, opts.maxAttempts ?? 2);
  const plan: PlannedAttempt[] = [];
  const usedAccounts = new Set<string>();
  for (const c of scored) {
    if (plan.length >= max) break;
    if (usedAccounts.has(c.account)) continue;
    usedAccounts.add(c.account);
    const { _pinned, _cooling, ...attempt } = c;
    plan.push(attempt);
  }
  if (opts.allowSameAccountRetry && plan.length < max) {
    for (const c of scored) {
      if (plan.length >= max) break;
      if (plan.some((p) => p.id === c.id)) continue;
      // Only a different (quality) model on an already-planned
      // account is a repair attempt; repeating the same model is not.
      if (!usedAccounts.has(c.account)) continue;
      if (plan.some((p) => p.account === c.account && p.model === c.model)) continue;
      const { _pinned, _cooling, ...attempt } = c;
      plan.push(attempt);
    }
  }
  return plan;
}

/**
 * Repair instruction appended for a verifier-failed attempt: the
 * next model is told exactly which claims failed grounding and must
 * answer without them. The unverified text itself is never shown
 * to the visitor and never enters history.
 */
export function verifierRepairInstruction(unverified: string[]): string {
  const claims = unverified.filter(Boolean).slice(0, 8).join(', ');
  return `\nA previous draft was rejected by the grounding verifier because these claims are not in the business knowledge: ${claims || 'unverified numbers'}. Answer again from the business knowledge only. Do not state any price, date, percentage or number that is not in that knowledge; if the knowledge does not hold the answer, say so honestly in one sentence.`;
}
