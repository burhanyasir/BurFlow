/**
 * Background-job start-state + tick-staleness registry (ops 0553, 0632).
 *
 * The four background jobs start non-fatally inside the listen callback
 * in index.ts: a start failure was log-only, so /health/detailed
 * reported status ok while webhook delivery / autopilot / booking
 * reminders / KB indexing were dead — the exact silent-degradation
 * class the email/encryption/migration checks already expose for
 * config. index.ts records each start outcome here; health.ts reads
 * the snapshot. States only — no tenant data, no error text (this
 * feeds an unauthenticated endpoint).
 *
 * Tick staleness (0632): start state alone still reads running while a
 * tick is wedged — the autopilot/reminder intervals stay armed and the
 * kb/webhook isRunning probes only prove the timer exists. Each loop
 * therefore heartbeats via recordBackgroundJobTick and the snapshot
 * carries lastTickAt per job plus staleJobs (running, but last tick
 * older than a generous multiple of the job's cadence). Heartbeat
 * semantics per loop, chosen so a wedge cannot mask itself:
 * - webhookDelivery (15s pass, overlap-guarded): heartbeat when a pass
 *   actually begins; a skipped pass while one is wedged records nothing.
 * - kbIndex (15s poll, backoff cap 5min): heartbeat at each poll.
 * - bookingReminders (5min, NOT overlap-guarded): heartbeat on tick
 *   completion only — starts keep firing while every tick hangs, so a
 *   start heartbeat would never go stale. Seeded once at scheduler
 *   start so a first tick that wedges still ages into stale.
 * - autopilot (hourly, overlap-guarded): seeded at scheduler start
 *   (first tick is an hour out), then heartbeat when a tick begins and
 *   when it finishes; a skipped overlap records nothing.
 * A job that has never ticked (lastTickAt null) is never stale: the
 * start-state check already covers not_started/failed_to_start, and
 * autopilot legitimately waits an hour for its first tick.
 *
 * Backlog age (1232, kbIndex 1432): a fresh heartbeat still masks a
 * queue draining slower than intake — the webhook pass is
 * sequential (batch 50, 10s timeout per hop) and the kb poll
 * heartbeats even while both concurrency slots sit in crawls that
 * never settle, so due deliveries / kb jobs can pile up for hours
 * while every tick begins on time. Jobs with a queue register a
 * backlog probe (due count + oldest due-since instant); the snapshot
 * carries backlogs per probed job plus backloggedJobs naming a
 * running job whose oldest due item waits past its threshold.
 * Counts/ages only, probe failure reads dueCount -1 (never throws
 * health, never degrades on its own), disabled jobs are never named
 * (operator choice). Same class as pipeline knowledge-queue (0832)
 * and due-scan (1032) backlog in pipeline-orchestrator health.
 *
 * Deliberately NOT part of readiness/allHealthy (ops-0453 health vs
 * readiness distinction): a config-disabled job must not 503 the API,
 * and restarting does not fix a failed start caused by config — a
 * monitor keyword-checks '"backgroundJobs":{"status":"degraded"'
 * instead, same pattern as checks.eventLoop.
 */
export type BackgroundJobName =
  | 'webhookDelivery'
  | 'autopilot'
  | 'bookingReminders'
  | 'kbIndex';

export type BackgroundJobState =
  | 'running'
  | 'disabled'
  | 'failed_to_start'
  | 'not_started'
  | 'stopped';

export const BACKGROUND_JOB_NAMES: BackgroundJobName[] = [
  'webhookDelivery',
  'autopilot',
  'bookingReminders',
  'kbIndex',
];

/**
 * Stale thresholds: generous multiples of each cadence so a slow tick,
 * KB poll backoff (cap 5min, poll interval env-capped at 5min), or a
 * busy event loop never false-degrades — only a genuinely wedged loop.
 */
export const BACKGROUND_JOB_STALE_AFTER_MS: Record<BackgroundJobName, number> = {
  webhookDelivery: 5 * 60_000, // 15s pass -> 20x
  autopilot: 3 * 60 * 60_000, // hourly tick -> 3x
  bookingReminders: 30 * 60_000, // 5min tick -> 6x
  kbIndex: 15 * 60_000, // 15s poll, 5min backoff cap -> 3x worst legit gap
};

/**
 * Backlog thresholds: beyond one worst-case legit drain so a single
 * slow batch never false-degrades — webhook pass is batch 50
 * sequential at 10s/hop, so 60m oldest-due means intake is beating
 * throughput (or flood-deferred rows came due faster than they
 * drain), not one slow receiver. kbIndex drains ~2 concurrent
 * crawls at a 3min default job timeout (~40/hr ceiling), so 60m
 * oldest-due means a burst far beyond drain capacity or wedged
 * concurrency slots — tenant knowledge stale past an hour either
 * way (pipeline knowledge-queue 0832 uses the same 60m).
 * bookingReminders (1632): due entries expire unsent after the 2h
 * grace, so 60m oldest-due = half the window burned while the tick
 * heartbeats fine (email unconfigured / flood ceiling / provider
 * retry) — a monitor can still act before expiry; a legit retry
 * chain (3 attempts, 15m apart) resolves inside ~45m. Its probe is
 * the tick's own last-scan snapshot, not a health-time scan (the
 * queue lives in lead metadata, no index). autopilot deliberately
 * has no threshold/probe: it queues follow-ups for owner approval,
 * so queued age is owner inaction, not drain failure.
 */
export const BACKGROUND_JOB_BACKLOG_AFTER_MS: Partial<Record<BackgroundJobName, number>> = {
  webhookDelivery: 60 * 60_000,
  kbIndex: 60 * 60_000,
  bookingReminders: 60 * 60_000,
};

export interface BackgroundJobBacklog {
  dueCount: number;
  /** Epoch ms the oldest due item became claimable, or null. */
  oldestDueAtMs: number | null;
}

interface JobEntry {
  state: BackgroundJobState;
  /** Live liveness probe for workers that expose one (kb/webhook). */
  probe?: () => boolean;
  /** Epoch ms of the last heartbeat (see semantics above). */
  lastTickAtMs?: number;
  /** Queue backlog probe for jobs that drain a due queue (1232). */
  backlogProbe?: () => BackgroundJobBacklog;
}

const entries = new Map<BackgroundJobName, JobEntry>();

/** Record a job's start outcome (or a later stop) from index.ts. */
export function markBackgroundJob(
  name: BackgroundJobName,
  state: BackgroundJobState,
  probe?: () => boolean,
): void {
  // Preserve any heartbeat recorded before the mark: kb/webhook tick
  // synchronously inside worker.start(), before index.ts marks running.
  const prev = entries.get(name);
  entries.set(name, { state, probe, lastTickAtMs: prev?.lastTickAtMs, backlogProbe: prev?.backlogProbe });
}

/** Register a queue backlog probe (1232); survives later state marks. */
export function markBackgroundJobBacklogProbe(
  name: BackgroundJobName,
  backlogProbe: () => BackgroundJobBacklog,
): void {
  const prev = entries.get(name);
  if (prev) {
    prev.backlogProbe = backlogProbe;
  } else {
    entries.set(name, { state: 'not_started', backlogProbe });
  }
}

/** Heartbeat from a job loop (or its scheduler-start seed). */
export function recordBackgroundJobTick(
  name: BackgroundJobName,
  atMs: number = Date.now(),
): void {
  const prev = entries.get(name);
  if (prev) {
    prev.lastTickAtMs = atMs;
  } else {
    entries.set(name, { state: 'not_started', lastTickAtMs: atMs });
  }
}

export function backgroundJobStatuses(nowMs: number = Date.now()): {
  status: 'healthy' | 'degraded';
  jobs: Record<BackgroundJobName, BackgroundJobState>;
  lastTickAt: Record<BackgroundJobName, string | null>;
  staleJobs: BackgroundJobName[];
  backlogs: Partial<Record<BackgroundJobName, { dueCount: number; oldestDueAgeMs: number | null }>>;
  backloggedJobs: BackgroundJobName[];
} {
  const jobs = {} as Record<BackgroundJobName, BackgroundJobState>;
  const lastTickAt = {} as Record<BackgroundJobName, string | null>;
  const staleJobs: BackgroundJobName[] = [];
  const backlogs: Partial<Record<BackgroundJobName, { dueCount: number; oldestDueAgeMs: number | null }>> = {};
  const backloggedJobs: BackgroundJobName[] = [];
  let degraded = false;
  for (const name of BACKGROUND_JOB_NAMES) {
    const entry = entries.get(name);
    let state: BackgroundJobState = entry?.state ?? 'not_started';
    // A job recorded running whose worker no longer reports running
    // died after start — report stopped, never keep claiming running.
    // A throwing probe is a dead worker, not a health-endpoint crash.
    if (state === 'running' && entry?.probe) {
      let alive = false;
      try { alive = entry.probe() === true; } catch { alive = false; }
      if (!alive) state = 'stopped';
    }
    jobs[name] = state;
    const tickMs = entry?.lastTickAtMs;
    lastTickAt[name] = typeof tickMs === 'number' ? new Date(tickMs).toISOString() : null;
    // Wedged tick: still running, but no heartbeat within the stale
    // window. Never-ticked (null) and non-running jobs are not stale —
    // disabled is an operator choice, the rest already degrade below.
    if (state === 'running' && typeof tickMs === 'number'
      && nowMs - tickMs > BACKGROUND_JOB_STALE_AFTER_MS[name]) {
      staleJobs.push(name);
    }
    // Backlog age (1232): counts/ages only; a throwing probe reads
    // dueCount -1 + null age (probe unavailable twin) and never
    // degrades or crashes health on its own.
    if (entry?.backlogProbe) {
      let dueCount = -1;
      let oldestDueAgeMs: number | null = null;
      try {
        const backlog = entry.backlogProbe();
        dueCount = backlog.dueCount;
        oldestDueAgeMs = typeof backlog.oldestDueAtMs === 'number'
          ? Math.max(0, nowMs - backlog.oldestDueAtMs) : null;
      } catch { /* probe unavailable: -1/null above */ }
      backlogs[name] = { dueCount, oldestDueAgeMs };
      const threshold = BACKGROUND_JOB_BACKLOG_AFTER_MS[name];
      if (state === 'running' && threshold !== undefined
        && oldestDueAgeMs !== null && oldestDueAgeMs > threshold) {
        backloggedJobs.push(name);
      }
    }
    // disabled is an operator choice (env off), not degradation.
    if (state !== 'running' && state !== 'disabled') degraded = true;
  }
  if (staleJobs.length > 0) degraded = true;
  if (backloggedJobs.length > 0) degraded = true;
  return { status: degraded ? 'degraded' : 'healthy', jobs, lastTickAt, staleJobs, backlogs, backloggedJobs };
}

/** Test seam: back to the pre-listen all-not_started snapshot. */
export function resetBackgroundJobStatuses(): void {
  entries.clear();
}
