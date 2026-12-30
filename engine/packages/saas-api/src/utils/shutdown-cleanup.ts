/**
 * Shutdown cleanup primitives (ops 2253).
 *
 * The orchestrator shutdown already treats worker stops as
 * best-effort and closes its SQLite stores on both the drained and
 * force-exit paths (ops 1053/2053); saas-api did neither — a
 * throwing stop() escaped the signal handler with shuttingDown
 * already set (so the uncaughtException re-entry no-opped and the
 * process hung until the supervisor SIGKILL), the force-exit left
 * both WALs un-checkpointed, and the async pool close was
 * fire-and-forget immediately before process.exit, so pool.end()
 * never completed.
 */

export interface ShutdownStep {
  name: string;
  run: () => void;
}

/** Run every step; one throwing step never blocks the rest. */
export function bestEffortShutdownSteps(
  steps: ShutdownStep[],
  onError?: (name: string, err: unknown) => void,
): void {
  for (const step of steps) {
    try {
      step.run();
    } catch (err) {
      onError?.(step.name, err);
    }
  }
}

export type AsyncStoreCloseOutcome = 'closed' | 'timed-out' | 'failed';

/**
 * Await an async store close, bounded: shutdown must finish inside
 * the platform kill window even if pool.end() wedges on a dead
 * socket, and a rejecting close must not mask the exit code.
 */
export async function closeAsyncStoreBounded(
  close: (() => Promise<void>) | null | undefined,
  timeoutMs: number,
  onError?: (err: unknown) => void,
): Promise<AsyncStoreCloseOutcome> {
  if (!close) return 'closed';
  let timer: NodeJS.Timeout | undefined;
  try {
    const outcome = await Promise.race([
      close().then((): AsyncStoreCloseOutcome => 'closed'),
      new Promise<AsyncStoreCloseOutcome>((resolve) => {
        // Ref'd on purpose: if the close hangs with no other
        // handles left, an unref'd timer lets Node exit naturally
        // with code 0, masking a crash shutdown's exit 1.
        timer = setTimeout(() => resolve('timed-out'), timeoutMs);
      }),
    ]);
    return outcome;
  } catch (err) {
    onError?.(err);
    return 'failed';
  } finally {
    if (timer) clearTimeout(timer);
  }
}
