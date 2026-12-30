// Multi-model LLM routing (2026-12-30, English pilot quality).
//
// Burhan direction: English audience is the target, Roman Urdu is
// supported, Arabic is beta, Urdu-script/RTL is deprioritised.
// Pilot cohort (approved-pilot-decisions-2026-12-30): commerce,
// UK/Ireland, English, max 3 pilots.
//
// Why: llm-first.ts already splits exact-vs-LLM, but every LLM turn
// then used ONE model per provider (Groq llama-3.1-8b-instant,
// Anthropic claude-3-haiku, Gemini 1.5-flash, OpenRouter
// gpt-4o-mini), 300 max tokens, 12k context chars and an 8s budget,
// whether the visitor asked "do you deliver to Belfast?" or a
// three-part comparison with an objection. Simple turns paid
// complex-turn latency/cost; complex turns got the weakest model.
//
// Tiers (cheapest correct route wins):
//   exact  — deterministic, no model call. Greetings (template),
//            price/total/pack maths, plan pricing, policy dates,
//            booking/order/lead capture, safety. classifyRoute in
//            llm-first.ts owns this boundary; routing never
//            re-opens it. Classification itself is deterministic
//            code, not an LLM call: a model classify call would add
//            latency + a failure mode to decide whether to save
//            latency, and its decision could not be unit-tested.
//   fast   — cheap/fast model. Single-fact general questions in
//            English or Roman Urdu: delivery areas, returns
//            existence, product attributes, how ordering works.
//   strong — strong model. Comparison, recommendation under
//            constraints, objection/complaint, multi-part or
//            conditional questions, long turns, and Arabic beta
//            (small models are weakest exactly there; beta means
//            quality first, no pilot claim). Urdu-script also goes
//            strong when it reaches the LLM at all — deprioritised
//            means no fast-path investment and no claim, not a
//            worse answer for a visitor who writes it.
//
// Fallback ladder (max 2 provider calls per turn, 8s global cap —
// the pre-existing budget is preserved, never widened):
//   exact -> fast -> strong (once, quality failure only)
//         -> deterministic chain -> honest decline/handoff.
//   Provider failure (timeout/429/5xx) inside a tier tries the next
//   configured provider; quality failure (verifier block, decline,
//   empty) escalates fast->strong excluding the provider that just
//   failed quality when another is configured. "Temporarily
//   unavailable" is never terminal: every ladder end is the
//   deterministic chain, which still answers catalogue price.
//
// Budgets: per-tier context/maxTokens/first-attempt latency and an
// estimated per-turn cost cap, plus a per-tenant daily estimated
// spend ledger. Over budget degrades to the deterministic chain
// (exact price/policy still answer), never to an error bubble.
// Cost figures are ESTIMATES from the table below for budgeting,
// not billing truth; unknown models price conservatively high so
// an unpriced strong model cannot silently blow the cap.
//
// Rollback: BURFLOW_LLM_ROUTING=off restores the legacy single-
// model call exactly (llm-first route itself is unchanged).

import { classifyRoute, verifyNumericClaims, type ExactRouteReason } from './llm-first';

export type RoutingTier = 'exact' | 'fast' | 'strong';
export type RoutingLanguage = 'en' | 'roman-urdu' | 'arabic' | 'urdu' | 'hindi' | string;

export function llmRoutingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.BURFLOW_LLM_ROUTING || '').trim();
  if (!v) return true;
  return /^(1|true|yes|on)$/i.test(v);
}

export interface RoutePlan {
  tier: RoutingTier;
  /** exact reason, or the complexity signals that chose the tier */
  reason: ExactRouteReason | string;
  language: RoutingLanguage;
  /** Arabic/Urdu-script: served, never part of the pilot claim */
  beta: boolean;
  contextMaxChars: number;
  maxTokens: number;
  /** budget for the first provider attempt */
  firstAttemptMs: number;
  /** hard cap for all provider calls this turn */
  globalBudgetMs: number;
  /** hard cap on provider calls this turn (ladder-wide) */
  maxProviderCalls: number;
  /** estimated USD cap for this turn; over-cap plan degrades exact */
  estCostCapUsd: number;
  /** tier to escalate to on quality failure, if any */
  escalateTo: RoutingTier | null;
  complexity: number;
}

export const TIER_BUDGETS: Record<Exclude<RoutingTier, 'exact'>, {
  contextMaxChars: number; maxTokens: number; firstAttemptMs: number;
  globalBudgetMs: number; estCostCapUsd: number;
}> = {
  // ~1.5k context tokens in, <=180 out: a single-fact answer.
  fast: { contextMaxChars: 6_000, maxTokens: 180, firstAttemptMs: 3_500, globalBudgetMs: 8_000, estCostCapUsd: 0.004 },
  // Full boundContext, room for a comparison/objection answer.
  strong: { contextMaxChars: 12_000, maxTokens: 320, firstAttemptMs: 6_000, globalBudgetMs: 8_000, estCostCapUsd: 0.02 },
};

const COMPARISON = /\b(compare|comparison|versus|vs\.?|difference between|better|best|which (one|is|should)|recommend|suggest|worth it|pros and cons)\b/i;
const OBJECTION = /\b(too expensive|overpriced|cheaper elsewhere|why (so|should i)|not sure|convince|discount|complaint|complain|disappointed|refund me|never arrived|damaged|faulty|wrong (item|size|colour|color))\b/i;
const CONDITIONAL = /\b(if|unless|in case|what happens|suppose|provided|as long as)\b/i;
const CONSTRAINT = /\b(under|below|within|budget|maximum|max|at most|no more than|for a|for my|gift|sensitive|allergy|allergies|vegan|waterproof|machine wash)\b/i;

/** Deterministic complexity score; each signal is auditable in tests. */
export function complexitySignals(message: string): { score: number; signals: string[] } {
  const m = String(message || '');
  const words = m.trim().split(/\s+/).filter(Boolean);
  const signals: string[] = [];
  let score = 0;
  const add = (points: number, name: string) => { score += points; signals.push(name); };
  if (COMPARISON.test(m)) add(2, 'comparison/recommendation');
  if (OBJECTION.test(m)) add(2, 'objection/complaint');
  if ((m.match(/\?/g) || []).length >= 2) add(2, 'multi-question');
  if (/\b(and|also|plus)\b[^.?!]{0,60}\b(and|also)\b/i.test(m)) add(1, 'multi-part');
  if (CONDITIONAL.test(m)) add(1, 'conditional');
  if (CONSTRAINT.test(m)) add(1, 'constraint');
  if (CONSTRAINT.test(m) && COMPARISON.test(m)) add(1, 'constrained-recommendation');
  if (words.length > 28) add(2, 'long-turn');
  else if (words.length > 18) add(1, 'medium-turn');
  // A follow-up pronoun with no named product needs history reasoning.
  if (/^(and|what about|how about)\b/i.test(m.trim()) || /\b(that one|the other one|it instead)\b/i.test(m)) {
    add(1, 'follow-up-reference');
  }
  return { score, signals };
}

export function planRoute(
  message: string,
  opts: { language?: RoutingLanguage } = {},
): RoutePlan {
  const language = opts.language || 'en';
  const beta = language === 'arabic' || language === 'urdu';
  // Whole-message greeting + well-wish ("Morning, hope you are
  // well") is a greeting, not a question for a model.
  if (/^(hi|hello|hey|morning|afternoon|evening|good (morning|afternoon|evening)|salam|assalam[^,!.]*)[,!. ]*(hope you are well|hope you're well|how are you|kaise ho)?[!. ]*$/i
    .test(String(message || '').trim())) {
    return {
      tier: 'exact', reason: 'greeting', language, beta,
      contextMaxChars: 0, maxTokens: 0, firstAttemptMs: 0,
      globalBudgetMs: 0, maxProviderCalls: 0, estCostCapUsd: 0,
      escalateTo: null, complexity: 0,
    };
  }
  const exact = classifyRoute(message);
  if (exact.route === 'exact') {
    return {
      tier: 'exact', reason: exact.reason || 'exact', language, beta,
      contextMaxChars: 0, maxTokens: 0, firstAttemptMs: 0,
      globalBudgetMs: 0, maxProviderCalls: 0, estCostCapUsd: 0,
      escalateTo: null, complexity: 0,
    };
  }
  const { score, signals } = complexitySignals(message);
  // Arabic beta / Urdu-script: strong only. English + Roman Urdu
  // take the fast path unless complexity says otherwise.
  const strong = beta || score >= 2;
  const tier: Exclude<RoutingTier, 'exact'> = strong ? 'strong' : 'fast';
  const budget = TIER_BUDGETS[tier];
  return {
    tier,
    reason: beta ? `${language}-beta-strong` : (signals.join('+') || 'single-fact'),
    language, beta,
    ...budget,
    maxProviderCalls: 2,
    escalateTo: tier === 'fast' ? 'strong' : null,
    complexity: score,
  };
}

/** Escalation plan: same turn, strong budgets, one call left. */
export function escalationPlan(plan: RoutePlan, elapsedMs: number): RoutePlan | null {
  if (plan.tier !== 'fast' || !plan.escalateTo) return null;
  const remaining = plan.globalBudgetMs - elapsedMs;
  // A strong attempt with <2.5s left almost never lands; the
  // deterministic chain answers sooner and honestly.
  if (remaining < 2_500) return null;
  return {
    ...plan, tier: 'strong', reason: `escalated:${plan.reason}`,
    ...TIER_BUDGETS.strong,
    firstAttemptMs: Math.min(TIER_BUDGETS.strong.firstAttemptMs, remaining),
    globalBudgetMs: remaining,
    maxProviderCalls: 1,
    escalateTo: null,
  };
}

// ─── Model selection per provider+tier ────────────────────────────
// Defaults keep every provider's CURRENT fast model (no silent
// change on the common path) and name a strong sibling only where
// the repo already knows the family. Groq strong has no verified
// in-repo id (llama-3.3-70b-versatile was retired per brain
// comment), so it defaults to the fast model until the operator
// sets BURFLOW_MODEL_STRONG_GROQ to a verified id — an invented
// model id would 400 every complex turn. Env overrides are model
// NAMES only, never keys; usableModelName guards them upstream.
export type RoutingProvider = 'groq' | 'grok' | 'openrouter' | 'anthropic' | 'gemini';

export const DEFAULT_TIER_MODELS: Record<RoutingProvider, Record<Exclude<RoutingTier, 'exact'>, string>> = {
  groq: { fast: 'llama-3.1-8b-instant', strong: 'llama-3.1-8b-instant' },
  grok: { fast: 'grok-2-latest', strong: 'grok-2-latest' },
  openrouter: { fast: 'openai/gpt-4o-mini', strong: 'openai/gpt-4o' },
  anthropic: { fast: 'claude-3-haiku-20240307', strong: 'claude-3-5-sonnet-20241022' },
  // Gemini: pilot UK/Ireland users require PAID Gemini terms
  // (approved-pilot-decisions); model choice does not change that.
  gemini: { fast: 'gemini-1.5-flash', strong: 'gemini-1.5-pro' },
};

export function tierModelEnvName(provider: RoutingProvider, tier: Exclude<RoutingTier, 'exact'>): string {
  return `BURFLOW_MODEL_${tier.toUpperCase()}_${provider.toUpperCase()}`;
}

// ─── Cost estimation (budgeting only) ─────────────────────────────
// USD per 1M tokens, approximate list prices at design time.
// Re-price when providers change; the cap logic does not care
// about exactness, only order of magnitude.
const PRICE_PER_1M: Array<[RegExp, { input: number; output: number }]> = [
  [/llama-3\.1-8b/, { input: 0.05, output: 0.08 }],
  [/gpt-4o-mini/, { input: 0.15, output: 0.60 }],
  [/gpt-4o/, { input: 2.50, output: 10.00 }],
  [/claude-3-haiku|claude-3-5-haiku/, { input: 0.25, output: 1.25 }],
  [/claude-3-5-sonnet|claude-3-sonnet/, { input: 3.00, output: 15.00 }],
  [/gemini-1\.5-flash/, { input: 0.075, output: 0.30 }],
  [/gemini-1\.5-pro/, { input: 1.25, output: 5.00 }],
  [/grok/, { input: 2.00, output: 10.00 }],
];
const UNKNOWN_MODEL_PRICE = { input: 3.00, output: 15.00 };

export function estimateTurnCostUsd(model: string, contextChars: number, maxTokens: number): number {
  const price = PRICE_PER_1M.find(([re]) => re.test(model.toLowerCase()))?.[1] || UNKNOWN_MODEL_PRICE;
  // ~4 chars/token English; system prompt + history overhead ~600 tok.
  const inputTokens = Math.ceil(contextChars / 4) + 600;
  return (inputTokens * price.input + maxTokens * price.output) / 1_000_000;
}

/** True when the estimated turn fits the tier cap for this model. */
export function withinTierCostCap(plan: RoutePlan, model: string): boolean {
  if (plan.tier === 'exact') return true;
  return estimateTurnCostUsd(model, plan.contextMaxChars, plan.maxTokens) <= plan.estCostCapUsd;
}

// ─── Per-tenant daily budget ledger ───────────────────────────────
// In-memory (single Render instance today); the interface is the
// seam for a DB-backed ledger when instances multiply. Estimates
// only. Over-budget => deterministic chain, exact answers intact.
export class TenantBudgetLedger {
  private spent = new Map<string, { day: string; usd: number }>();
  constructor(private dailyCapUsd: number) {}
  private key(tenantId: string, now: number): { day: string } {
    return { day: new Date(now).toISOString().slice(0, 10) };
  }
  spentToday(tenantId: string, now = Date.now()): number {
    const row = this.spent.get(tenantId);
    return row && row.day === this.key(tenantId, now).day ? row.usd : 0;
  }
  /** Reserve estimated cost; false = over cap, degrade exact. */
  tryReserve(tenantId: string, estUsd: number, now = Date.now()): boolean {
    if (this.dailyCapUsd <= 0) return true; // cap disabled by operator
    const day = this.key(tenantId, now).day;
    const current = this.spentToday(tenantId, now);
    if (current + estUsd > this.dailyCapUsd) return false;
    this.spent.set(tenantId, { day, usd: current + estUsd });
    return true;
  }
  clear(): void { this.spent.clear(); }
}

export function dailyCapFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.BURFLOW_LLM_DAILY_CAP_USD);
  // Default $2/tenant/day estimated: at fast-tier prices that is
  // thousands of turns, far above a 3-pilot cohort, while a runaway
  // loop or scraped widget stops costing money the same day.
  return Number.isFinite(raw) && raw >= 0 ? raw : 2;
}

// ─── Provider circuit breaker ─────────────────────────────────────
// 3 failures in 60s opens the provider+tier for 30s; the ladder
// then starts at the next provider instead of burning the first
// attempt budget on a known-down provider every turn.
export class ProviderCircuitBreaker {
  private state = new Map<string, { failures: number[]; openUntil: number }>();
  constructor(
    private threshold = 3,
    private windowMs = 60_000,
    private openMs = 30_000,
  ) {}
  isOpen(key: string, now = Date.now()): boolean {
    return (this.state.get(key)?.openUntil || 0) > now;
  }
  recordFailure(key: string, now = Date.now()): void {
    const row = this.state.get(key) || { failures: [], openUntil: 0 };
    row.failures = [...row.failures.filter((t) => now - t < this.windowMs), now];
    if (row.failures.length >= this.threshold) {
      row.openUntil = now + this.openMs;
      row.failures = [];
    }
    this.state.set(key, row);
  }
  recordSuccess(key: string): void { this.state.delete(key); }
  clear(): void { this.state.clear(); }
}

// ─── Ladder decisions ─────────────────────────────────────────────
export type LadderFailure = 'provider-error' | 'quality' | 'decline' | 'empty' | 'over-budget';
export type LadderAction = 'next-provider' | 'escalate-strong' | 'deterministic';

export function nextLadderAction(
  plan: RoutePlan,
  failure: LadderFailure,
  providerCallsUsed: number,
  elapsedMs: number,
): LadderAction {
  if (failure === 'over-budget') return 'deterministic';
  if (providerCallsUsed >= plan.maxProviderCalls) return 'deterministic';
  if (failure === 'provider-error') return 'next-provider';
  // Quality failures: a second sample from the same fast tier
  // repeats the same weakness; escalate or stop.
  return escalationPlan(plan, elapsedMs) ? 'escalate-strong' : 'deterministic';
}

// ─── Routed-reply verifier ────────────────────────────────────────
// verifyNumericClaims (llm-first) is the numeric core. Routing adds
// the pilot-critical bindings it does not check: currency must be
// the tenant's (a £ shop answered in $ is a wrong price), no
// invented delivery promise, no decline dressed as an answer.
export interface RoutedVerifyResult {
  ok: boolean;
  reply: string;
  failures: string[];
}

const CURRENCY_MARKERS: Array<[string, RegExp]> = [
  ['GBP', /£|\bGBP\b/], ['EUR', /€|\bEUR\b/],
  ['USD', /US\$|\bUSD\b/], ['AUD', /A\$|\bAUD\b/],
];

export function verifyRoutedReply(
  reply: string,
  kb: string,
  visitorMessage: string,
  opts: { tenantCurrency?: string } = {},
): RoutedVerifyResult {
  const failures: string[] = [];
  const text = String(reply || '').trim();
  if (!text) return { ok: false, reply: '', failures: ['empty'] };
  if (/connect you (directly )?with (our|the) team|not (listed|mentioned) (here|in)|i (don'?t|do not) (have|know)|cannot help|can't help/i.test(text)
    && text.length < 220) {
    failures.push('decline');
  }
  const numeric = verifyNumericClaims(text, kb, visitorMessage);
  if (!numeric.ok) failures.push(`numeric:${numeric.unverified.join(',').slice(0, 60)}`);
  const cleaned = numeric.ok ? numeric.reply : text;
  if (opts.tenantCurrency) {
    for (const [code, re] of CURRENCY_MARKERS) {
      if (code !== opts.tenantCurrency.toUpperCase() && re.test(cleaned)
        && !re.test(kb)) {
        failures.push(`currency:${code}!=${opts.tenantCurrency.toUpperCase()}`);
      }
    }
    // Bare $ in a GBP/EUR shop is a wrong-currency price.
    if (['GBP', 'EUR'].includes(opts.tenantCurrency.toUpperCase())
      && /(?<![A-Za-z])\$\s?\d/.test(cleaned) && !/\$\s?\d/.test(kb)) {
      failures.push('currency:$!=tenant');
    }
  }
  if (/\b(next[- ]day|same[- ]day|guaranteed delivery|delivered tomorrow)\b/i.test(cleaned)
    && !/\b(next[- ]day|same[- ]day|guaranteed delivery|delivered tomorrow)\b/i.test(kb)) {
    failures.push('invented-delivery-promise');
  }
  return { ok: failures.length === 0, reply: failures.length === 0 ? cleaned : '', failures };
}

/** Tenant currency from KB price lines (GBP/EUR pilot first). */
export function tenantCurrencyFromKb(kb: string): string | undefined {
  const text = String(kb || '');
  for (const [code, re] of CURRENCY_MARKERS) if (re.test(text)) return code;
  return undefined;
}

// ─── Free-now / paid-later gate (Burhan 2026-12-30) ───────────────
// "Filhal free LLM, 2-3 customer aayen to acha paid LLM."
// The strong tier's paid models are a SLOT, env-gated OFF by
// default: BURFLOW_PAID_LLM=on is the only switch, flipped when
// paying customers exist. While OFF, strong-tier turns still get
// the strong budgets (more context, more tokens, escalation) on
// the free model — quality path exists, spend does not. Turning
// it on needs no code change, only the env + a funded key.
// NOTE: free-tier terms are the operator's check per provider —
// e.g. Gemini free tier is not for UK/EEA end users (pilot
// decision 2026-12-30), so Groq free is primary in the ladder
// order and Gemini sits behind configured alternatives.
export function paidLlmEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.BURFLOW_PAID_LLM || '').trim());
}

/** Model actually used for provider+tier under the paid gate. */
export function resolveTierModel(
  provider: RoutingProvider,
  tier: Exclude<RoutingTier, 'exact'>,
  env: NodeJS.ProcessEnv = process.env,
  legacyFastModel?: string,
): string {
  const tierEnv = (env[tierModelEnvName(provider, tier)] || '').trim();
  // An explicit tier model env is operator intent; for the strong
  // tier it still waits for the paid gate unless it names the
  // same model as fast (a free strong choice).
  const fastModel = legacyFastModel || DEFAULT_TIER_MODELS[provider].fast;
  if (tier === 'fast') return tierEnv || fastModel;
  if (!paidLlmEnabled(env)) {
    return tierEnv && tierEnv === fastModel ? tierEnv : fastModel;
  }
  return tierEnv || DEFAULT_TIER_MODELS[provider].strong;
}

// ─── Per-route cost/latency logging ───────────────────────────────
// One record per provider attempt. No message text, no visitor
// PII: tenant + tier + provider/model + latency + estimated cost
// + outcome is enough to answer "what does a turn cost, which
// tier is slow, when do we turn paid on" from real data.
export interface RouteLogRecord {
  at: number;
  tenantId: string;
  tier: RoutingTier | 'legacy';
  provider: string;
  model: string;
  paid: boolean;
  language: string;
  latencyMs: number;
  estCostUsd: number;
  outcome: 'ok' | 'provider-error' | 'quality-escalated' | 'deterministic';
}

export class RouteLogger {
  private records: RouteLogRecord[] = [];
  constructor(private max = 500) {}
  record(r: RouteLogRecord): void {
    this.records.push(r);
    if (this.records.length > this.max) this.records.splice(0, this.records.length - this.max);
    // Structured single line for Render logs / log drains.
    // eslint-disable-next-line no-console
    console.log(`[llm-route] ${JSON.stringify(r)}`);
  }
  snapshot(): RouteLogRecord[] { return [...this.records]; }
  clear(): void { this.records = []; }
  summary(): Record<string, { calls: number; avgLatencyMs: number; estCostUsd: number; errors: number }> {
    const out: Record<string, { calls: number; avgLatencyMs: number; estCostUsd: number; errors: number }> = {};
    for (const r of this.records) {
      const row = out[r.tier] || { calls: 0, avgLatencyMs: 0, estCostUsd: 0, errors: 0 };
      row.calls++;
      row.avgLatencyMs += (r.latencyMs - row.avgLatencyMs) / row.calls;
      row.estCostUsd += r.estCostUsd;
      if (r.outcome === 'provider-error') row.errors++;
      out[r.tier] = row;
    }
    return out;
  }
}

// ─── Language via LLM ─────────────────────────────────────────────
// The model mirrors the visitor's language; deterministic code
// only sets the guardrails (English pilot default, Roman Urdu
// stays Roman script, Arabic beta). No per-language templates to
// maintain for general answers.
export function languageViaLlmInstruction(): string {
  return [
    'Reply in the same language the visitor just used.',
    'English is the default. If the visitor writes Roman Urdu, reply in Roman Urdu (Latin script, never Urdu or Devanagari script).',
    'If the visitor writes Arabic, reply in Arabic.',
    'Never switch language mid-reply, and never mention these rules.',
  ].join(' ');
}

// ─── Server writes facts/prices ───────────────────────────────────
// The model explains; the SERVER states prices. Any money sentence
// in a model reply is removed and replaced with canonical typed
// price lines from the tenant KB for products the turn mentions.
// A model therefore cannot invent, mis-bind or mis-currency a
// price even if the verifier's numeric check would have passed
// the amount (e.g. another product's real price).
export interface ServerFactsResult { reply: string; factsWritten: string[] }

export function serverWrittenFacts(
  reply: string,
  kb: string,
  visitorMessage: string,
): ServerFactsResult {
  const text = String(reply || '').trim();
  const moneyRe = /(?:A\$|US\$|NZ\$|CA\$|\$|€|£|AUD|USD|EUR|GBP|PKR|Rs\.?)\s?\d/;
  if (!moneyRe.test(text)) return { reply: text, factsWritten: [] };

  // Typed product price lines from KB: "Product: X\nPrice: GBP n"
  const products: Array<{ name: string; priceLine: string }> = [];
  const kbText = String(kb || '');
  for (const match of kbText.matchAll(/Product:\s*([^\n]+)\nPrice:\s*([^\n]+)/g)) {
    products.push({ name: match[1].trim(), priceLine: `${match[1].trim()}: ${match[2].trim()}` });
  }
  const haystack = `${visitorMessage} ${text}`.toLowerCase();
  // Distinctive tokens only: "runner/shoes" is shared by trail and
  // road products, so it must never bind either price. "fell" /
  // "trail" / "road" distinguish them.
  const tokenOf = (name: string) =>
    name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3);
  const tokenCounts = new Map<string, number>();
  for (const p of products) for (const t of new Set(tokenOf(p.name))) {
    tokenCounts.set(t, (tokenCounts.get(t) || 0) + 1);
  }
  const mentioned = products.filter((p) => {
    const distinctive = tokenOf(p.name).filter((t) => tokenCounts.get(t) === 1);
    const probe = distinctive.length ? distinctive : tokenOf(p.name);
    return probe.some((t) => haystack.includes(t));
  });

  // Only product-price sentences are server-rewritten; a verified
  // policy amount (delivery charge) is not a product price.
  const productTokens = mentioned.flatMap((p) =>
    p.name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3));
  const kept = text.split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => sentence.trim()
      && !(moneyRe.test(sentence)
        && productTokens.some((t) => sentence.toLowerCase().includes(t))));
  const facts = mentioned.map((p) => p.priceLine);
  const vat = /prices include vat|vat included/i.test(kbText) && facts.length
    ? ' All prices include VAT.' : '';
  const replyOut = [...kept, ...(facts.length ? [`${facts.join('. ')}.${vat}`] : [])]
    .join(' ').trim();
  // Never empty a verified reply: no server fact to write means
  // the numeric+currency verifier already bound the amount.
  return { reply: replyOut || text, factsWritten: replyOut ? facts : [] };
}
