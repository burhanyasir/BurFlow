/**
 * Pipeline background-loop visibility (ops 0653) — twin of the
 * saas-api background-jobs registry (ops 0553/0632) for the two loops
 * this process owns:
 *
 * - knowledgeWorker: 5s queue poll. Health previously reported only
 *   running/activeJobs/queued, so a poll throwing every 5s (queue
 *   table/DB broken) read healthy forever while documents never
 *   indexed. Heartbeat semantics: seeded at start(), then recorded
 *   only when a poll COMPLETES (including the saturated all-slots-
 *   busy early return — the loop is alive, jobs are in flight). A
 *   throwing poll records nothing, so the failure ages into stale
 *   instead of masking itself.
 * - websiteScanScheduler: 60s recurring-scan tick, overlap-guarded.
 *   Previously absent from health entirely: a tick wedged inside
 *   processDueScans (past every per-scan deadline, e.g. a DB-bridge
 *   stall) silently stopped all recurring scans while /api/health
 *   and /api/ready said ok. Heartbeat semantics: seeded at start(),
 *   then tick begin + finish; an overlap skip records nothing.
 *
 * Unlike saas-api there is no start registry to drift: both loops
 * start unconditionally at module load (a start throw kills the
 * process, it is not non-fatal), so the snapshot derives state from
 * each loop's live getStatus() probe at health-read time. The scan
 * scheduler is created after the health routes are defined, so
 * server.ts passes it through a holder; null reads not_started.
 *
 * Deliberately NOT part of readiness/allHealthy (ops-0453 health vs
 * readiness distinction, same as saas-api): a wedged scan tick must
 * not 503 the container healthcheck into a restart loop while chat
 * still works, and restarting does not fix a broken queue table. A
 * monitor keyword-checks '"backgroundJobs":{"status":"degraded"'
 * and staleJobs instead. knowledgeWorker not-running stays in
 * dependencyChecks/readiness exactly as ops-0453 put it.
 *
 * States + last-tick timestamps only — no tenant data, no error
 * text (the same shape saas-api exposes unauthenticated; here
 * /api/health is operator-auth anyway).
 *
 * Job-level wedge (ops 0753): the knowledge heartbeat records on a
 * saturated poll too (the loop IS alive), so processItems hanging
 * in every slot — stale-lease reclaim skips in-flight rows — read
 * healthy forever with only activeJobs=3 to show for it. The worker
 * therefore also reports per-job age facts (start recorded at
 * dispatch only, never refreshed by a poll; completion recorded
 * only on settle; stuck = older than the worker's stale-processing
 * lease). The snapshot surfaces stuckJobs + a knowledgeJobs block
 * and degrades on stuck, still outside readiness/allHealthy for
 * the same ops-0453 reason. Counts/ages only, no document ids.
 *
 * Scan-level wedge (ops 0832): the scheduler tick heartbeat is
 * begin+finish with a 4h stale window (legit worst tick 20 due
 * scans x 600s deadline cap), so one scan hanging past its
 * deadline — blocking every later due scan sequentially — read
 * healthy for hours, indistinguishable from a busy tick. The
 * scheduler therefore also reports per-scan facts (start recorded
 * at dispatch only, never refreshed; settled stamp only on settle;
 * stuck = older than reclaimStaleCrawling's 30m stranded bound).
 * The snapshot surfaces a scanJobs block and stuckJobs can name
 * websiteScanScheduler, still outside readiness/allHealthy.
 * Ages/counts only, no tenant or scan ids.
 *
 * Queue backlog (ops 0832 dec28): poll fresh + jobs settling (not
 * stale, not stuck) can still starve the queue when intake beats
 * throughput — queued=<count> alone cannot tell five fresh documents
 * from five waiting six hours. The snapshot surfaces
 * knowledgeJobs.queuedCount + oldestQueuedAgeMs and backloggedJobs
 * names knowledgeWorker past 60m oldest-queued wait (2x the lease,
 * 720 polls), still outside readiness/allHealthy.
 *
 * Due-scan backlog (ops 1032): the scan-side twin. Tick fresh + no
 * active/stuck scan can still starve recurring scans — the tick is
 * sequential, capped at 20 due scans x 600s deadline, and a tick
 * throwing before claiming anything is caught/logged with the
 * heartbeat refreshed, so due scans pile up un-run behind a healthy
 * snapshot while tenant knowledge silently goes stale. The snapshot
 * surfaces scanJobs.dueScanCount + oldestDueScanAgeMs and
 * backloggedJobs names websiteScanScheduler past 4h oldest-due wait
 * (beyond one full worst-case tick, 20 x 600s = 200min, plus
 * margin), still outside readiness/allHealthy.
 */

export type BackgroundLoopName = 'knowledgeWorker' | 'websiteScanScheduler';
export type BackgroundLoopState = 'running' | 'stopped' | 'not_started';

/**
 * Stale thresholds: generous multiples of each cadence / legit tick
 * length so a slow tick or busy event loop never false-degrades —
 * only a genuinely wedged loop.
 */
export const KNOWLEDGE_WORKER_STALE_AFTER_MS = 5 * 60_000; // 5s poll -> 60x
export const WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS = 4 * 60 * 60_000;
export const WEBSITE_SCAN_STUCK_AFTER_MS = 30 * 60_000;
export const KNOWLEDGE_QUEUE_BACKLOG_AFTER_MS = 60 * 60_000;
export const DUE_SCAN_BACKLOG_AFTER_MS = 4 * 60 * 60_000;
// Per-scan bound: the crawl deadline hard-caps at 600s, and 30m is
// reclaimStaleCrawling's own stranded-crawling bound — past it the
// system already calls the scan stuck, so health may too. Post-crawl
// sync/brand work sits between the two with generous margin.
// 60s tick, but one tick runs up to 20 due scans sequentially, each
// with a per-scan deadline hard-capped at 600s: legit worst tick is
// 20 x 10min = 200min, so the window sits above that at 4h.

const STALE_AFTER_MS: Record<BackgroundLoopName, number> = {
  knowledgeWorker: KNOWLEDGE_WORKER_STALE_AFTER_MS,
  websiteScanScheduler: WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS,
};

export interface BackgroundLoopProbe {
  running: boolean;
  lastTickAtMs: number | null;
  /** Ops 0753 knowledge job-level facts (knowledgeWorker probe only;
   *  absent on the scheduler probe). */
  activeJobs?: number;
  oldestActiveJobStartedAtMs?: number | null;
  stuckJobCount?: number;
  lastJobCompletedAtMs?: number | null;
  /** Ops 0832 backlog facts (knowledgeWorker probe only). */
  queuedCount?: number;
  oldestQueuedAtMs?: number | null;
  /** Ops 0832 per-scan facts (websiteScanScheduler probe only;
   *  absent on the knowledge probe). */
  activeScanStartedAtMs?: number | null;
  lastScanSettledAtMs?: number | null;
  /** Ops 1032 due-scan backlog facts (websiteScanScheduler probe
   *  only; -1 count = probe unavailable). */
  dueScanCount?: number;
  oldestDueScanAtMs?: number | null;
}

export function backgroundLoopStatuses(
  probes: Record<BackgroundLoopName, BackgroundLoopProbe | null>,
  nowMs: number = Date.now(),
): {
  status: 'healthy' | 'degraded';
  jobs: Record<BackgroundLoopName, BackgroundLoopState>;
  lastTickAt: Record<BackgroundLoopName, string | null>;
  staleJobs: BackgroundLoopName[];
  stuckJobs: BackgroundLoopName[];
  backloggedJobs: BackgroundLoopName[];
  knowledgeJobs: {
    activeJobs: number | null;
    oldestActiveJobAgeMs: number | null;
    stuckJobCount: number;
    lastJobCompletedAt: string | null;
    queuedCount: number | null;
    oldestQueuedAgeMs: number | null;
  };
  scanJobs: {
    activeScanAgeMs: number | null;
    stuckScanCount: number;
    lastScanSettledAt: string | null;
    dueScanCount: number | null;
    oldestDueScanAgeMs: number | null;
  };
} {
  const jobs = {} as Record<BackgroundLoopName, BackgroundLoopState>;
  const lastTickAt = {} as Record<BackgroundLoopName, string | null>;
  const staleJobs: BackgroundLoopName[] = [];
  let degraded = false;
  for (const name of Object.keys(STALE_AFTER_MS) as BackgroundLoopName[]) {
    const probe = probes[name];
    const state: BackgroundLoopState = !probe
      ? 'not_started'
      : probe.running ? 'running' : 'stopped';
    jobs[name] = state;
    const tickMs = probe?.lastTickAtMs;
    lastTickAt[name] = typeof tickMs === 'number' ? new Date(tickMs).toISOString() : null;
    // Wedged loop: still running, but no heartbeat within the stale
    // window. Never-ticked (null) and non-running loops are not
    // stale — those already degrade via state below.
    if (state === 'running' && typeof tickMs === 'number'
      && nowMs - tickMs > STALE_AFTER_MS[name]) {
      staleJobs.push(name);
    }
    if (state !== 'running') degraded = true;
  }
  if (staleJobs.length > 0) degraded = true;
  // Ops 0753 job-level wedge: running worker with jobs stuck past
  // the stale-processing lease. Distinct from staleJobs (loop
  // wedge) — here the poll is fresh, the jobs are not. Non-running
  // workers already degrade via state, so they are not listed, but
  // the raw count stays visible in knowledgeJobs.
  const knowledge = probes.knowledgeWorker;
  const stuckJobCount = typeof knowledge?.stuckJobCount === 'number' ? knowledge.stuckJobCount : 0;
  // Ops 0832 scan-level wedge: same shape as the knowledge job
  // wedge — tick not yet stale (4h window), the active scan is.
  // Sequential due scans mean at most one active scan, so the
  // count is 0/1. Non-running schedulers already degrade via
  // state, so they are not listed, but the raw count stays visible.
  const scheduler = probes.websiteScanScheduler;
  const activeScanStartedMs = scheduler?.activeScanStartedAtMs;
  const activeScanAgeMs = typeof activeScanStartedMs === 'number'
    ? Math.max(0, nowMs - activeScanStartedMs) : null;
  const stuckScanCount = activeScanAgeMs !== null
    && activeScanAgeMs > WEBSITE_SCAN_STUCK_AFTER_MS ? 1 : 0;
  const stuckJobs: BackgroundLoopName[] = [
    ...(knowledge?.running && stuckJobCount > 0 ? ['knowledgeWorker' as const] : []),
    ...(scheduler?.running && stuckScanCount > 0 ? ['websiteScanScheduler' as const] : []),
  ];
  if (stuckJobs.length > 0) degraded = true;
  // Ops 0832 backlog: oldest queued document waiting past the bound
  // while the worker runs. Non-running workers already degrade via
  // state, so they are not listed, but the raw age stays visible.
  const oldestQueuedMs = knowledge?.oldestQueuedAtMs;
  const oldestQueuedAgeMs = typeof oldestQueuedMs === 'number'
    ? Math.max(0, nowMs - oldestQueuedMs) : null;
  // Ops 1032 due-scan backlog: oldest already-due scan waiting
  // past one full worst-case tick while the scheduler runs.
  // Non-running schedulers already degrade via state, so they are
  // not listed, but the raw count/age stay visible.
  const oldestDueMs = scheduler?.oldestDueScanAtMs;
  const oldestDueScanAgeMs = typeof oldestDueMs === 'number'
    ? Math.max(0, nowMs - oldestDueMs) : null;
  const backloggedJobs: BackgroundLoopName[] = [
    ...(knowledge?.running && oldestQueuedAgeMs !== null
      && oldestQueuedAgeMs > KNOWLEDGE_QUEUE_BACKLOG_AFTER_MS
      ? ['knowledgeWorker' as const] : []),
    ...(scheduler?.running && oldestDueScanAgeMs !== null
      && oldestDueScanAgeMs > DUE_SCAN_BACKLOG_AFTER_MS
      ? ['websiteScanScheduler' as const] : []),
  ];
  if (backloggedJobs.length > 0) degraded = true;
  const oldestStartedMs = knowledge?.oldestActiveJobStartedAtMs;
  const knowledgeJobs = {
    activeJobs: typeof knowledge?.activeJobs === 'number' ? knowledge.activeJobs : null,
    // Clamp at 0: a future start (clock skew) is not negative age.
    oldestActiveJobAgeMs: typeof oldestStartedMs === 'number'
      ? Math.max(0, nowMs - oldestStartedMs) : null,
    stuckJobCount,
    lastJobCompletedAt: typeof knowledge?.lastJobCompletedAtMs === 'number'
      ? new Date(knowledge.lastJobCompletedAtMs).toISOString() : null,
    queuedCount: typeof knowledge?.queuedCount === 'number' ? knowledge.queuedCount : null,
    oldestQueuedAgeMs,
  };
  const scanJobs = {
    activeScanAgeMs,
    stuckScanCount,
    lastScanSettledAt: typeof scheduler?.lastScanSettledAtMs === 'number'
      ? new Date(scheduler.lastScanSettledAtMs).toISOString() : null,
    dueScanCount: typeof scheduler?.dueScanCount === 'number' ? scheduler.dueScanCount : null,
    oldestDueScanAgeMs,
  };
  return { status: degraded ? 'degraded' : 'healthy', jobs, lastTickAt, staleJobs, stuckJobs, backloggedJobs, knowledgeJobs, scanJobs };
}
