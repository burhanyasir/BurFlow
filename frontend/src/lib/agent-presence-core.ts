/**
 * Agent-inbox presence stream reconnect (ops0153).
 *
 * The server holds an agent's human takeovers only while their
 * /sessions/events stream is open; on drop it releases every held
 * session back to the AI after a 30s grace unless the agent
 * reconnects in time (cancelAllPendingReleases). The dashboard
 * client used to fire one fetch and swallow failure, so any
 * transient drop (deploy restart, proxy idle timeout, stream-cap
 * 429) silently handed live conversations back to the AI while
 * the agent sat in the inbox believing they still held them.
 *
 * This loop keeps presence alive until aborted: it consumes the
 * stream body so a clean server close is detected, reconnects
 * with jittered backoff fast enough to beat the grace window,
 * honours the coded EVENT_STREAM_LIMIT wait, and slows right down
 * on auth refusals instead of hammering a dead token.
 *
 * lat1053: silence is bounded too. Reconnect only ran once an
 * attempt *settled*, but a half-open socket (proxy silently drops
 * it, mobile network switch, NAT expiry) never settles
 * reader.read() — presence latched on a dead stream and no
 * reconnect ever ran. The server heartbeats `: ping` every 15s
 * (takeover-events openSessionEventStream), so 45s without a chunk
 * (3 missed heartbeats) proves the path dead: idle-expire the
 * attempt and let the reconnect ladder run inside the grace
 * window. Any chunk (heartbeat or frame) re-arms the bound; the
 * outer abort stays terminal even mid-silence.
 */

export interface AgentPresenceResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: unknown }>;
      cancel(): Promise<void>;
    };
  } | null;
}

export interface AgentPresenceDeps {
  /** One connection attempt; must honour the abort signal. */
  fetchStream: (signal: AbortSignal) => Promise<AgentPresenceResponse>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  /** Idle bound per attempt phase (headers / each chunk). Test seam;
   *  production uses PRESENCE_IDLE_TIMEOUT_MS. */
  idleTimeoutMs?: number;
}

/** 3 x the server's 15s `: ping` heartbeat (lat1053). */
export const PRESENCE_IDLE_TIMEOUT_MS = 45_000;

const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 15_000;
const AUTH_DELAY_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;
/** A stream that lived this long proved the path healthy. */
const HEALTHY_STREAM_MS = 30_000;

export function agentPresenceReconnectDelayMs(
  attempt: number,
  retryAfterSeconds?: number,
  random: () => number = Math.random,
): number {
  const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt));
  const jittered = backoff + Math.floor(random() * BASE_DELAY_MS);
  if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    // Honour the server's wait, capped so a bogus value cannot
    // kill presence for the rest of the page session.
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(jittered, retryAfterSeconds * 1_000));
  }
  return jittered;
}

async function retryAfterSecondsOf(res: AgentPresenceResponse): Promise<number | undefined> {
  const header = res.headers.get('Retry-After');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  try {
    const body = JSON.parse(await res.text());
    const seconds = Number(body?.retryAfterSeconds);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  } catch { /* non-JSON refusal: plain backoff */ }
  return undefined;
}

/** Sleep that also settles the moment the owner aborts (unmount). */
function abortableSleep(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => resolve();
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => { signal.removeEventListener('abort', onAbort); resolve(); },
      () => { signal.removeEventListener('abort', onAbort); resolve(); },
    );
  });
}

type IdleRace<T> =
  | { kind: 'value'; value: T }
  | { kind: 'idle' }
  | { kind: 'aborted' };

/**
 * Race one attempt phase against the idle bound and the outer
 * abort (lat1053): a half-open socket settles neither the fetch
 * nor reader.read(), and the outer abort alone cannot interrupt a
 * pending read either — both must be able to end the phase. The
 * losing promise is left to settle on its own (the attempt abort
 * in the caller closes the real socket); its rejection is absorbed
 * by the race handlers below.
 */
function raceIdle<T>(promise: Promise<T>, idleMs: number, signal: AbortSignal): Promise<IdleRace<T>> {
  if (signal.aborted) {
    // The phase promise may already be rejecting (abort fired
    // inside fetchStream itself): absorb it, nobody else awaits it.
    promise.catch(() => {});
    return Promise.resolve({ kind: 'aborted' });
  }
  return new Promise<IdleRace<T>>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve({ kind: 'idle' }); }, idleMs);
    const onAbort = () => { cleanup(); resolve({ kind: 'aborted' }); };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { cleanup(); resolve({ kind: 'value', value }); },
      (err) => { cleanup(); reject(err); },
    );
  });
}

/**
 * Runs the presence stream until `signal` aborts. Resolves (never
 * rejects) on abort; every other drop/refusal schedules a reconnect.
 */
export async function runAgentPresenceStream(
  deps: AgentPresenceDeps,
  signal: AbortSignal,
): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const idleMs = deps.idleTimeoutMs !== undefined && deps.idleTimeoutMs > 0
    ? deps.idleTimeoutMs
    : PRESENCE_IDLE_TIMEOUT_MS;
  let attempt = 0;

  while (!signal.aborted) {
    let retryAfterSeconds: number | undefined;
    let authRefused = false;
    const connectedAt = now();
    // Per-attempt controller (lat1053): idle expiry aborts only this
    // attempt's socket so the server sees the drop and starts its
    // grace window; the outer signal still ends the whole loop.
    const attemptController = new AbortController();
    const onOuterAbort = () => attemptController.abort();
    signal.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const head = await raceIdle(deps.fetchStream(attemptController.signal), idleMs, signal);
      if (head.kind === 'aborted' || signal.aborted) return;
      if (head.kind === 'idle') {
        attemptController.abort();
      } else {
        const res = head.value;
        if (!res.ok) {
          authRefused = res.status === 401 || res.status === 403;
          if (res.status === 429) {
            const wait = await raceIdle(retryAfterSecondsOf(res), idleMs, signal);
            if (wait.kind === 'aborted' || signal.aborted) return;
            if (wait.kind === 'value') retryAfterSeconds = wait.value;
            else attemptController.abort();
          } else {
            await raceIdle(res.text().catch(() => ''), idleMs, signal);
            if (signal.aborted) return;
          }
        } else if (res.body) {
          // Consume (and discard) frames: fetch resolves at headers,
          // so without this a server close is never observed and the
          // body can be GC-cancelled under a live-looking presence.
          // Each chunk (heartbeat ping or frame) re-arms the idle
          // bound; silence past it ends the attempt (lat1053).
          const reader = res.body.getReader();
          try {
            for (;;) {
              const chunk = await raceIdle(reader.read(), idleMs, signal);
              if (chunk.kind === 'aborted' || signal.aborted) return;
              if (chunk.kind === 'idle') { attemptController.abort(); break; }
              if (chunk.value.done) break;
            }
          } finally {
            // Fire-and-forget: the attempt abort already closes the
            // real socket, and a cancel() that itself hangs must not
            // stall the reconnect past the server grace window.
            void reader.cancel().catch(() => {});
          }
        } else {
          await raceIdle(res.text().catch(() => ''), idleMs, signal);
          if (signal.aborted) return;
        }
      }
    } catch {
      if (signal.aborted) return;
      // Network drop / reset: fall through to reconnect.
    } finally {
      signal.removeEventListener('abort', onOuterAbort);
    }
    if (signal.aborted) return;
    if (now() - connectedAt >= HEALTHY_STREAM_MS) attempt = 0;
    const delay = authRefused
      ? AUTH_DELAY_MS
      : agentPresenceReconnectDelayMs(attempt, retryAfterSeconds, random);
    attempt += 1;
    await abortableSleep(sleep, delay, signal);
  }
}
