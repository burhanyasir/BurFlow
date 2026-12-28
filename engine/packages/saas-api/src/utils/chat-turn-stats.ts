/**
 * Chat-turn outcome observability (ops hunt 1553, 2026-12-28).
 *
 * The intermittent visitor-facing "temporarily unavailable" rounds
 * were diagnosed as cold-wake + LLM latency, yet /health/detailed
 * exposed no chat-turn outcome at all: event-loop lag, uptime, DB
 * and job backlogs could all read healthy while every visitor turn
 * hit the 12s chat deadline, fell back, or crawled. Turn latency
 * lived only in log lines nobody alerts on.
 *
 * This in-memory ring records pipeline turns by outcome so the
 * detailed health payload can carry a keyword-checkable
 * checks.chat status. Counts and latencies only — never tenant,
 * session or message content (the endpoint is unauthenticated).
 * Deliberately NOT part of readiness/allHealthy: restarting does
 * not fix a slow provider, and a 503 here would restart-loop
 * (eventLoop ops-0232 precedent).
 *
 * firstTurn is the cold-wake separator: a huge first-turn latency
 * at low process uptime is the wake; slow turns long after boot
 * are provider latency. A paid always-on instance stays the
 * owner's cost decision — this only makes the evidence visible.
 *
 * Busy rejections (ops 1653): the counts above cover only ADMITTED
 * pipeline turns. A visitor rejected by the in-flight cap (503
 * CHAT_BUSY in middleware/chat-load.ts, before the chat route)
 * never became a turn, so under saturation — slow turns holding
 * every slot — excess visitors got the busy bubble while this
 * check read healthy on the admitted turns alone, with no
 * in-flight gauge to separate saturation from cold-wake or
 * provider fallback. Rejections count in the same recent window
 * and the cap registers its live gauge (null until a cap mounts —
 * never a fake zero). Rate-limit/spend-cap 429s deliberately stay
 * out: one abusive IP or one tenant's quota must not degrade a
 * system-capacity signal.
 *
 * Persistence-degraded turns (ops 1753): a turn whose conversation/
 * message store was unavailable (routes/chat.ts persistenceDegraded,
 * incl. the deferred assistant-store failure) still answers the
 * visitor and counted as plain 'answered', yet the owner never sees
 * that conversation — no stored messages, lead/booking side effects
 * skipped. checks.chat read healthy through a DB outage that was
 * silently eating the owner's inbox. Those turns count in the same
 * recent window and a single in-window event degrades: no retry
 * ladder absorbs a lost conversation (unlike CHAT_BUSY), and the
 * error_fallback precedent already degrades on one visitor-visible
 * failure. Counts only, same not-in-readiness rule.
 */

export type ChatTurnOutcome = 'answered' | 'fallback' | 'error_fallback';

/** Recent window the status is judged on. */
export const CHAT_TURN_RECENT_WINDOW_MS = 15 * 60_000;
/**
 * Visitor-visible slow turn: two-thirds of the 12s chat deadline
 * (routes/chat.ts CHAT_DEADLINE_MS) — past this the visitor is
 * staring at a typing indicator long enough to read as broken.
 */
export const CHAT_SLOW_TURN_THRESHOLD_MS = 8_000;
/** Majority-fallback judgement needs at least this many turns. */
const FALLBACK_RATE_MIN_TURNS = 4;
/**
 * Busy rejections in the window that degrade the check. The widget
 * retry ladder (1.5s/4s/8s) absorbs a lone rejection, so one or two
 * stay visible-but-healthy; three can be one visitor exhausting the
 * ladder into the final busy bubble, or the start of saturation.
 */
export const CHAT_BUSY_DEGRADED_THRESHOLD = 3;
const MAX_RETAINED_TURNS = 500;

interface ChatTurnRecord {
  atMs: number;
  latencyMs: number;
  outcome: ChatTurnOutcome;
}

const turns: ChatTurnRecord[] = [];
const busyRejections: number[] = [];
const persistenceDegradedEvents: number[] = [];
const sinceBoot = {
  turns: 0, answered: 0, fallback: 0, errorFallback: 0, busyRejected: 0, persistenceDegraded: 0,
};
let firstTurn: { latencyMs: number; outcome: ChatTurnOutcome; uptimeSeconds: number } | null = null;
let concurrencyGauge: (() => { inFlight: number; maxInFlight: number }) | null = null;

function saneLatency(latencyMs: number): number {
  return Number.isFinite(latencyMs) && latencyMs > 0 ? Math.round(latencyMs) : 0;
}

export function recordChatTurn(
  outcome: ChatTurnOutcome,
  latencyMs: number,
  nowMs: number = Date.now(),
  uptimeSeconds: number = Math.round(process.uptime()),
): void {
  const latency = saneLatency(latencyMs);
  turns.push({ atMs: nowMs, latencyMs: latency, outcome });
  if (turns.length > MAX_RETAINED_TURNS) turns.splice(0, turns.length - MAX_RETAINED_TURNS);
  sinceBoot.turns += 1;
  if (outcome === 'answered') sinceBoot.answered += 1;
  else if (outcome === 'fallback') sinceBoot.fallback += 1;
  else sinceBoot.errorFallback += 1;
  if (!firstTurn) firstTurn = { latencyMs: latency, outcome, uptimeSeconds };
}

/** One 503 CHAT_BUSY rejection at the in-flight cap (chat-load). */
export function recordChatBusyRejection(nowMs: number = Date.now()): void {
  busyRejections.push(nowMs);
  if (busyRejections.length > MAX_RETAINED_TURNS) {
    busyRejections.splice(0, busyRejections.length - MAX_RETAINED_TURNS);
  }
  sinceBoot.busyRejected += 1;
}

/**
 * One answered-but-unstored turn (chat route persistenceDegraded,
 * or the deferred assistant store failing after the answer). The
 * two paths are mutually exclusive per turn — the deferred store is
 * skipped when the turn already ran degraded — so one event is one
 * owner-blind conversation.
 */
export function recordChatPersistenceDegraded(nowMs: number = Date.now()): void {
  persistenceDegradedEvents.push(nowMs);
  if (persistenceDegradedEvents.length > MAX_RETAINED_TURNS) {
    persistenceDegradedEvents.splice(0, persistenceDegradedEvents.length - MAX_RETAINED_TURNS);
  }
  sinceBoot.persistenceDegraded += 1;
}

/**
 * The concurrency cap registers its live gauge at construction
 * (production mounts exactly one, index.ts; last registered wins).
 * Until then stats report concurrency null — unavailable, not zero.
 */
export function registerChatConcurrencyGauge(
  gauge: () => { inFlight: number; maxInFlight: number },
): void {
  concurrencyGauge = gauge;
}

export interface ChatTurnStats {
  status: 'healthy' | 'degraded';
  recent: {
    windowMs: number;
    turns: number;
    answered: number;
    fallback: number;
    errorFallback: number;
    slowTurns: number;
    slowThresholdMs: number;
    latencyP95Ms: number | null;
    latencyMaxMs: number | null;
    lastFallbackAt: string | null;
    lastTurnAt: string | null;
    busyRejected: number;
    lastBusyAt: string | null;
    persistenceDegraded: number;
    lastPersistenceDegradedAt: string | null;
  };
  sinceBoot: {
    turns: number; answered: number; fallback: number;
    errorFallback: number; busyRejected: number; persistenceDegraded: number;
  };
  firstTurn: { latencyMs: number; outcome: ChatTurnOutcome; uptimeSeconds: number } | null;
  concurrency: { inFlight: number; maxInFlight: number } | null;
}

export function chatTurnStats(nowMs: number = Date.now()): ChatTurnStats {
  const cutoff = nowMs - CHAT_TURN_RECENT_WINDOW_MS;
  const recent = turns.filter((t) => t.atMs >= cutoff);
  const answered = recent.filter((t) => t.outcome === 'answered').length;
  const fallback = recent.filter((t) => t.outcome === 'fallback').length;
  const errorFallback = recent.filter((t) => t.outcome === 'error_fallback').length;
  const latencies = recent.map((t) => t.latencyMs).sort((a, b) => a - b);
  const lastFallback = [...recent].reverse().find((t) => t.outcome !== 'answered');
  const recentBusy = busyRejections.filter((atMs) => atMs >= cutoff);
  const recentPersistenceDegraded = persistenceDegradedEvents.filter((atMs) => atMs >= cutoff);
  // Any deadline/error fallback means a visitor got the unavailable
  // bubble — degraded immediately. Heuristic fallback (LLM down /
  // unparseable) degrades only as a majority, so one odd turn on a
  // quiet tenant never pages anyone. Busy rejections degrade at the
  // ladder-exhaustion threshold (see CHAT_BUSY_DEGRADED_THRESHOLD):
  // admitted turns answering fine must not mask saturation. One
  // persistence-degraded turn degrades outright — the visitor was
  // answered but the owner will never see that conversation.
  const degraded = errorFallback > 0
    || recentPersistenceDegraded.length > 0
    || recentBusy.length >= CHAT_BUSY_DEGRADED_THRESHOLD
    || (recent.length >= FALLBACK_RATE_MIN_TURNS && fallback / recent.length >= 0.5);
  return {
    status: degraded ? 'degraded' : 'healthy',
    recent: {
      windowMs: CHAT_TURN_RECENT_WINDOW_MS,
      turns: recent.length,
      answered,
      fallback,
      errorFallback,
      slowTurns: recent.filter((t) => t.latencyMs >= CHAT_SLOW_TURN_THRESHOLD_MS).length,
      slowThresholdMs: CHAT_SLOW_TURN_THRESHOLD_MS,
      latencyP95Ms: latencies.length
        ? latencies[Math.min(latencies.length - 1, Math.ceil(0.95 * latencies.length) - 1)]
        : null,
      latencyMaxMs: latencies.length ? latencies[latencies.length - 1] : null,
      lastFallbackAt: lastFallback ? new Date(lastFallback.atMs).toISOString() : null,
      lastTurnAt: recent.length ? new Date(recent[recent.length - 1].atMs).toISOString() : null,
      busyRejected: recentBusy.length,
      lastBusyAt: recentBusy.length
        ? new Date(recentBusy[recentBusy.length - 1]).toISOString() : null,
      persistenceDegraded: recentPersistenceDegraded.length,
      lastPersistenceDegradedAt: recentPersistenceDegraded.length
        ? new Date(recentPersistenceDegraded[recentPersistenceDegraded.length - 1]).toISOString()
        : null,
    },
    sinceBoot: { ...sinceBoot },
    firstTurn: firstTurn ? { ...firstTurn } : null,
    concurrency: concurrencyGauge ? concurrencyGauge() : null,
  };
}

/** Test seam only — production code never resets the evidence. */
export function resetChatTurnStats(): void {
  turns.length = 0;
  busyRejections.length = 0;
  persistenceDegradedEvents.length = 0;
  sinceBoot.turns = 0;
  sinceBoot.answered = 0;
  sinceBoot.fallback = 0;
  sinceBoot.errorFallback = 0;
  sinceBoot.busyRejected = 0;
  sinceBoot.persistenceDegraded = 0;
  firstTurn = null;
  concurrencyGauge = null;
}
