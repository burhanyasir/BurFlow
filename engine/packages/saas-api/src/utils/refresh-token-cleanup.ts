/**
 * Hourly expired-refresh-token sweep (ops 0853, 1753).
 *
 * The sweep is pure maintenance: if it fails, expired rows simply
 * survive until the next tick. It must therefore never take the
 * process down — but the old bare
 * `setInterval(() => refreshTokenRepo.cleanExpired(), 3600000)` in
 * index.ts let a throwing sync DELETE (Postgres bridge stall in
 * prod, locked/full SQLite locally) escape the timer callback as
 * uncaughtException, and the process handler shut the whole API
 * down (exit 1) for a transient DB hiccup. Every sibling loop
 * already guards (kb_jobs cleanup, WAL checkpoint, knowledge poll,
 * webhook pass, reminder/autopilot ticks); this was the last bare
 * DB interval.
 *
 * Ops 1753: the guarded failure was still log-only, retrying a
 * full hour later, and the sweep was absent from the background-
 * jobs registry — a cleanup-specific persistent failure (DELETE
 * denied/timing out on a bloated refresh_tokens) accumulated
 * expired rows forever while /health/detailed read healthy, the
 * silent-retention class ops 1653 closed for the kb_jobs purge.
 * The sweep now reschedules itself: hourly after success,
 * 10m/20m/40m retry capped at the hourly cadence after failure,
 * stop() cancels a pending retry. Every attempt records into the
 * registry (cleanupLastSuccessAt + cleanupFailingJobs degrade at
 * >=3 consecutive failures, success resets); heartbeat on success
 * only, seeded at start, so a sweep failing from boot also ages
 * into staleJobs. Timer stays unref'd: cleanup never holds the
 * process open during shutdown drain.
 */
import {
  recordBackgroundJobCleanup,
  recordBackgroundJobTick,
} from './background-jobs';

export const REFRESH_TOKEN_CLEANUP_INTERVAL_MS = 3600000;

export interface RefreshTokenCleanupHandle {
  stop(): void;
  unref(): void;
  hasRef(): boolean;
}

export function startRefreshTokenCleanup(
  cleanExpired: () => void,
  onError: (err: unknown) => void,
  intervalMs: number = REFRESH_TOKEN_CLEANUP_INTERVAL_MS,
): RefreshTokenCleanupHandle {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let consecutiveFailures = 0;
  // Seed the heartbeat so a sweep failing from boot ages into
  // stale instead of reading never-ticked forever (first sweep is
  // one interval out).
  recordBackgroundJobTick('refreshTokenCleanup');
  const schedule = (delayMs: number): void => {
    timer = setTimeout(run, delayMs);
    timer.unref?.();
  };
  const run = (): void => {
    if (stopped) return;
    try {
      cleanExpired();
    } catch (err) {
      consecutiveFailures += 1;
      recordBackgroundJobCleanup('refreshTokenCleanup', false);
      // Retry at interval/6 doubling (10m/20m/40m hourly), capped
      // at the normal cadence. Schedule before onError so a
      // throwing logger cannot kill the chain.
      schedule(Math.min(
        intervalMs,
        (intervalMs / 6) * 2 ** (consecutiveFailures - 1),
      ));
      onError(err);
      return;
    }
    consecutiveFailures = 0;
    recordBackgroundJobCleanup('refreshTokenCleanup', true);
    recordBackgroundJobTick('refreshTokenCleanup');
    schedule(intervalMs);
  };
  schedule(intervalMs);
  return {
    stop(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    unref(): void {
      timer?.unref?.();
    },
    hasRef(): boolean {
      return timer?.hasRef() ?? false;
    },
  };
}
