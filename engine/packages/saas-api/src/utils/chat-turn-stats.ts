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
 *
 * Admission failures (ops 1853): the pre-route half CHAT_BUSY
 * started. A visitor POST rejected by a DB error in the /api/chat
 * mount chain — widget-token account lookup or API-key lookup
 * (middleware/auth.ts publicChatAuth), tenant-row read
 * (middleware/tenant.ts requireTenant next(err) → 500),
 * origin/widget-config lookup (requireAllowedOrigin 503), or quota
 * verification (middleware/quota-guard.ts fail-closed 503) — never
 * became a turn, so checks.chat read healthy while the widget
 * retried into the unavailable bubble. The database probe beside
 * it only proves SELECT-1 liveness; a failing quota-count or
 * widget-config read passes it, which is how the intermittent
 * rounds stayed invisible. Server-side admission failures count in
 * the same recent window by coarse kind and degrade at the
 * retry-ladder threshold (CHAT_BUSY rationale: the 1.5s/4s/8s
 * ladder absorbs a lone blip; three is one visitor exhausting it
 * or the start of an outage). Client faults stay out — 401/403/404
 * auth/origin rejections and 429 quota/rate limits are plan or
 * caller states, not system failures — and only chat-turn POSTs
 * count, so the same middleware failing on dashboard/behaviour
 * mounts or history polls never pollutes the signal.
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
/**
 * Pre-route admission failures in the window that degrade the
 * check. Same widget retry ladder as CHAT_BUSY (1.5s/4s/8s on
 * 5xx): one or two stay visible-but-healthy, three can be one
 * visitor exhausting the ladder into the unavailable bubble.
 */
export const CHAT_ADMISSION_DEGRADED_THRESHOLD = 3;
/**
 * Coarse admission-failure kinds (ops 1853). Kind names avoid
 * tenant/session/IP wording: this payload is unauthenticated and
 * carries counts only. account_lookup = tenant-row resolution.
 */
export type ChatAdmissionFailureKind =
  | 'auth_lookup' | 'account_lookup' | 'origin_lookup' | 'quota_check';
const MAX_RETAINED_TURNS = 500;

interface ChatTurnRecord {
  atMs: number;
  latencyMs: number;
  outcome: ChatTurnOutcome;
}

const turns: ChatTurnRecord[] = [];
const busyRejections: number[] = [];
const persistenceDegradedEvents: number[] = [];
const admissionFailures: { atMs: number; kind: ChatAdmissionFailureKind }[] = [];
const emptyAdmissionByKind = (): Record<ChatAdmissionFailureKind, number> => ({
  auth_lookup: 0, account_lookup: 0, origin_lookup: 0, quota_check: 0,
});
const sinceBoot = {
  turns: 0, answered: 0, fallback: 0, errorFallback: 0, busyRejected: 0, persistenceDegraded: 0,
  admissionFailed: 0, admissionByKind: emptyAdmissionByKind(),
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

/** Structural request shape — no express import in this util. */
export interface ChatAdmissionRequestShape {
  method?: string;
  baseUrl?: string;
  originalUrl?: string;
}

/**
 * One server-side admission failure in the /api/chat mount chain
 * (ops 1853). The middleware involved is shared with dashboard,
 * behaviour and widget mounts, so only a chat-turn POST counts:
 * history/events polls and other mounts failing the same lookup
 * are not visitor-turn failures. Callers pass their req; a
 * missing req (direct unit calls) counts unconditionally.
 */
export function recordChatAdmissionFailure(
  kind: ChatAdmissionFailureKind,
  req?: ChatAdmissionRequestShape,
  nowMs: number = Date.now(),
): void {
  if (req) {
    if (req.method !== 'POST') return;
    const base = req.baseUrl || '';
    const path = (req.originalUrl || '').split('?')[0];
    const onChatMount = base === '/api/chat' || base.endsWith('/api/chat')
      || path === '/api/chat' || path.startsWith('/api/chat/');
    if (!onChatMount) return;
  }
  admissionFailures.push({ atMs: nowMs, kind });
  if (admissionFailures.length > MAX_RETAINED_TURNS) {
    admissionFailures.splice(0, admissionFailures.length - MAX_RETAINED_TURNS);
  }
  sinceBoot.admissionFailed += 1;
  sinceBoot.admissionByKind[kind] += 1;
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
    admissionFailed: number;
    admissionByKind: Record<ChatAdmissionFailureKind, number>;
    lastAdmissionFailureAt: string | null;
  };
  sinceBoot: {
    turns: number; answered: number; fallback: number;
    errorFallback: number; busyRejected: number; persistenceDegraded: number;
    admissionFailed: number;
    admissionByKind: Record<ChatAdmissionFailureKind, number>;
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
  const recentAdmission = admissionFailures.filter((e) => e.atMs >= cutoff);
  const admissionByKind = emptyAdmissionByKind();
  for (const e of recentAdmission) admissionByKind[e.kind] += 1;
  // Any deadline/error fallback means a visitor got the unavailable
  // bubble — degraded immediately. Heuristic fallback (LLM down /
  // unparseable) degrades only as a majority, so one odd turn on a
  // quiet tenant never pages anyone. Busy rejections degrade at the
  // ladder-exhaustion threshold (see CHAT_BUSY_DEGRADED_THRESHOLD):
  // admitted turns answering fine must not mask saturation. One
  // persistence-degraded turn degrades outright — the visitor was
  // answered but the owner will never see that conversation.
  // Admission failures degrade at the ladder threshold like busy
  // rejections: admitted turns answering fine must not mask a
  // mount-chain DB failure rejecting visitors before the route.
  const degraded = errorFallback > 0
    || recentPersistenceDegraded.length > 0
    || recentBusy.length >= CHAT_BUSY_DEGRADED_THRESHOLD
    || recentAdmission.length >= CHAT_ADMISSION_DEGRADED_THRESHOLD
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
      admissionFailed: recentAdmission.length,
      admissionByKind,
      lastAdmissionFailureAt: recentAdmission.length
        ? new Date(recentAdmission[recentAdmission.length - 1].atMs).toISOString()
        : null,
    },
    sinceBoot: { ...sinceBoot, admissionByKind: { ...sinceBoot.admissionByKind } },
    firstTurn: firstTurn ? { ...firstTurn } : null,
    concurrency: concurrencyGauge ? concurrencyGauge() : null,
  };
}

/** Test seam only — production code never resets the evidence. */
export function resetChatTurnStats(): void {
  turns.length = 0;
  busyRejections.length = 0;
  persistenceDegradedEvents.length = 0;
  admissionFailures.length = 0;
  sinceBoot.turns = 0;
  sinceBoot.answered = 0;
  sinceBoot.fallback = 0;
  sinceBoot.errorFallback = 0;
  sinceBoot.busyRejected = 0;
  sinceBoot.persistenceDegraded = 0;
  sinceBoot.admissionFailed = 0;
  sinceBoot.admissionByKind = emptyAdmissionByKind();
  firstTurn = null;
  concurrencyGauge = null;
}
