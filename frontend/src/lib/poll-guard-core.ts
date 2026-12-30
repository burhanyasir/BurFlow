// Poll pile-up guards (lat0232). A fixed-interval poll whose fetch
// hangs — cold-wake socket that never answers, not even 502 — stacks
// one hung request per tick on the browser's per-host connection
// pool until the pool starves the page's own actions on that host.
// Two primitives bound it: SingleFlight joins concurrent ticks onto
// the one in-flight attempt, and timeoutSignal aborts an attempt
// that outlives its bound so the next tick can retry fresh. Same
// hung-socket class already fixed on the widget config/token/
// operator-history polls (lat0032/lat2032/lat0053).

/** Join concurrent calls for the same key onto one in-flight promise. */
export class SingleFlight {
  private pending = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const attempt = (async () => fn())();
    this.pending.set(key, attempt);
    const clear = () => {
      if (this.pending.get(key) === attempt) this.pending.delete(key);
    };
    // Clear on settle either way: a failure must not latch the key,
    // the next poll tick is the retry.
    attempt.then(clear, clear);
    return attempt;
  }

  inFlight(key: string): boolean {
    return this.pending.has(key);
  }
}

export interface TimeoutSignal {
  signal: AbortSignal;
  /** Clear the timer + unlink the outer signal once settled. */
  cleanup: () => void;
  /** True only when our bound fired (not an outer abort). */
  timedOut: () => boolean;
}

/**
 * AbortSignal that fires after `timeoutMs`, or when `outer` aborts.
 * Callers must cleanup() on settle so a fast answer never aborts
 * late and settled attempts do not accumulate outer listeners.
 */
export function timeoutSignal(timeoutMs: number, outer?: AbortSignal): TimeoutSignal {
  const controller = new AbortController();
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    controller.abort();
  }, timeoutMs);
  const onOuter = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', onOuter, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onOuter);
    },
    timedOut: () => fired,
  };
}

export interface IdleTimeoutSignal {
  signal: AbortSignal;
  /** Reset the idle window — call on every received chunk. */
  touch: () => void;
  /** Disarm once settled so a finished stream never aborts late. */
  cleanup: () => void;
  /** True only when the idle bound fired. */
  timedOut: () => boolean;
}

/**
 * AbortSignal that fires after `idleMs` of silence (lat0753-1230).
 * For streamed responses a total bound would cut a slow-but-
 * progressing stream, while no bound leaves a hung socket (no
 * headers, or headers then silence) unsettled forever. touch() on
 * each chunk resets the window, so only true silence aborts.
 * cleanup() on settle; touch() after cleanup never re-arms.
 */
export function idleTimeoutSignal(idleMs: number): IdleTimeoutSignal {
  const controller = new AbortController();
  let fired = false;
  let cleaned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      fired = true;
      controller.abort();
    }, idleMs);
  };
  arm();
  return {
    signal: controller.signal,
    touch: () => { if (!cleaned && !fired) arm(); },
    cleanup: () => {
      cleaned = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    timedOut: () => fired,
  };
}

/**
 * Run one poll attempt bounded at `timeoutMs` (lat0353). The attempt
 * receives the abort signal so a hung socket is actually torn down,
 * and the race settles the caller at the bound even if the attempt
 * ignores the signal — a self-rescheduling poller awaiting the attempt
 * (useBackoffPolling) must always get its next tick scheduled, or one
 * hung load kills polling for the whole session. A bound expiry maps
 * to a REQUEST_TIMEOUT error; an outer (unmount) abort stays an abort.
 * Cleanup on settle so a fast answer never aborts late.
 */
export async function withTimeout<T>(
  timeoutMs: number,
  outer: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const bound = timeoutSignal(timeoutMs, outer);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('Aborted'));
    if (bound.signal.aborted) onAbort();
    else bound.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([fn(bound.signal), aborted]);
  } catch (err) {
    if (bound.timedOut()) {
      const timeoutErr = new Error('Request timed out — the server took too long to answer. Retrying…');
      (timeoutErr as any).code = 'REQUEST_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    bound.signal.removeEventListener('abort', onAbort);
    bound.cleanup();
  }
}

/**
 * One-shot read bound (lat0653). The polled dashboard paths were
 * already bounded (action-inbox 30s, scan-status 15s, presence 20s,
 * agent polls 10s, auth getMe 15s) but one-shot GET loads through
 * fetchWithAuth carried no signal at all: shell billing (refetched
 * per navigation), Dashboard/Executive, Citations, Insights,
 * Unanswered, Knowledge, KnowledgeQuality, Autopilot overview. One
 * hung cold-wake socket left those pages on their loading skeleton
 * forever — Promise.allSettled never settles, so even the
 * per-section error states never render. 30s matches
 * DASHBOARD_POLL_TIMEOUT_MS so a one-shot is never tighter than its
 * polled equivalent on the same surface.
 */
export const ONE_SHOT_READ_TIMEOUT_MS = 30_000;

/**
 * Public lead POST bound (lat0853). Mutations are unbounded by
 * default (lat0453 double-apply), but POST /public/leads is the
 * exception: the server dedupes identical captures (same email +
 * source + slot within 10 minutes returns the existing lead), and
 * every latched lead form requires an email, so bounding the attempt
 * lets a hung cold-wake socket settle and the visitor retry without
 * a duplicate row or second sales-notification email. 30s matches
 * the one-shot read ladder — generous for a cold wake, finite so
 * isSubmitting never latches for the whole page view.
 */
export const PUBLIC_LEAD_TIMEOUT_MS = 30_000;

/**
 * Decide the bound for one fetchWithAuth attempt, or null for
 * unbounded. Idempotent reads (GET/HEAD, fetch's default) bound by
 * default; mutations stay unbounded (lat0453: aborting the client
 * does not cancel the server and a retry could double-apply); a
 * caller-supplied signal keeps its own ladder and is never
 * double-bound (scan-status/presence polls); an explicit timeoutMs
 * opts in (idempotent POST) or out with null/0 (bulk downloads
 * whose body legitimately streams in after headers).
 */
export function oneShotReadTimeoutMs(
  method: string | undefined,
  hasCallerSignal: boolean,
  explicitTimeoutMs: number | null | undefined,
): number | null {
  if (hasCallerSignal) return null;
  if (explicitTimeoutMs !== undefined) {
    return explicitTimeoutMs && explicitTimeoutMs > 0 ? explicitTimeoutMs : null;
  }
  const normalized = (method ?? 'GET').toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD' ? ONE_SHOT_READ_TIMEOUT_MS : null;
}

/**
 * Compose the one-shot decision with its timer (lat1353): an
 * explicit positive timeoutMs wins and stays linked with a caller
 * signal; otherwise oneShotReadTimeoutMs decides (GET/HEAD 30s
 * default, caller-signal ladder untouched, null/0 opts out,
 * mutations unbounded). Returns null when the attempt must run
 * unbounded on the caller's signal (or none). Callers map a
 * timedOut() expiry to REQUEST_TIMEOUT and cleanup() on settle.
 * The admin bypass clients (authClient, conversation-intelligence
 * fetchJson) share this so their reads settle like apiClient's.
 */
export function boundedOneShotRead(
  method: string | undefined,
  callerSignal: AbortSignal | undefined,
  explicitTimeoutMs: number | null | undefined,
): TimeoutSignal | null {
  const boundMs = explicitTimeoutMs !== undefined && explicitTimeoutMs !== null && explicitTimeoutMs > 0
    ? explicitTimeoutMs
    : oneShotReadTimeoutMs(method, !!callerSignal, explicitTimeoutMs);
  return boundMs !== null ? timeoutSignal(boundMs, callerSignal) : null;
}

/**
 * Upload bound (lat0753). The XHR upload paths registered ontimeout
 * handlers but never set xhr.timeout, so a hung upload socket never
 * settled and the progress UI spun forever. xhr.timeout covers the
 * whole transfer plus server processing, so the bound is generous
 * (10 min) — it exists to settle a dead socket, not to police slow
 * uplinks. Explicit null/0 opts out (XHR no-timeout), a number wins.
 */
export const UPLOAD_TIMEOUT_MS = 600_000;

export function uploadTimeoutMs(explicitTimeoutMs: number | null | undefined): number {
  if (explicitTimeoutMs !== undefined) {
    return explicitTimeoutMs && explicitTimeoutMs > 0 ? explicitTimeoutMs : 0;
  }
  return UPLOAD_TIMEOUT_MS;
}
