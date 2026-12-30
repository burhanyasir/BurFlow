import type { Server } from 'node:http';

/**
 * HTTP server timeouts for the visitor-facing API (load-test 502s,
 * 2026-12-20).
 *
 * Production path: browser/widget -> Vercel rewrite (/api/*) ->
 * Render edge -> this Node server. Both proxies pool keep-alive
 * connections to the instance. Node's default keepAliveTimeout is
 * only 5s, so an idle pooled socket is closed by Node while a proxy
 * still believes it is usable; the next request written into that
 * half-closed socket gets a connection reset and the proxy answers
 * the visitor with its own 502 — the request never reaches Express,
 * so no route/middleware can map it to the honest 200 fallback or
 * the 503 CHAT_BUSY response. That is exactly what the 2026-12-20
 * staged load test saw: 2 fast HTTP 502s at ~1-2 truly in-flight
 * turns (18/min pacing), no restart, same question 200 immediately
 * after, and no code path in the chat mount that can emit a 502
 * (route failures are 200 fallbacks, the in-flight cap is 503).
 *
 * The sync DB bridge (Atomics.wait) makes the race worse: while the
 * event loop is blocked on a DB op, keep-alive timers fire late, so
 * a socket can be closed underneath a request the proxy has already
 * written into it.
 *
 * Fix: keep idle sockets alive far longer than any proxy idle
 * timeout (65s, the usual load-balancer guidance is "origin
 * keep-alive > proxy idle timeout"), and headersTimeout strictly
 * above it so a slow-but-legitimate header write on a reused socket
 * is never cut first. Env override is clamped: a typo must never
 * reintroduce the 5s race or pin sockets forever.
 */
export const DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
export const MIN_HTTP_KEEP_ALIVE_TIMEOUT_MS = 10_000;
export const MAX_HTTP_KEEP_ALIVE_TIMEOUT_MS = 300_000;

// Strict digits only for env overrides (ops 1832): Number() turned
// '1e9' into the clamped max and '65000.9' into a floored value the
// operator never set. Junk is ignored for the default; a strict
// integer still clamps. validate-env mirrors this exactly.
function strictEnvMs(value: string | undefined): number {
  const raw = (value || '').trim();
  return /^\d+$/.test(raw) ? Number(raw) : NaN;
}

export function resolveHttpKeepAliveTimeoutMs(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = explicit !== undefined
    ? explicit
    : strictEnvMs(env.BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS;
  return Math.min(
    MAX_HTTP_KEEP_ALIVE_TIMEOUT_MS,
    Math.max(MIN_HTTP_KEEP_ALIVE_TIMEOUT_MS, Math.floor(raw)),
  );
}

/**
 * Bound on receiving a complete request (headers + body). Node's
 * default is 300s: a slow-loris / wedged upload held a socket (and,
 * behind the sync DB bridge, could pin work) for five minutes while
 * the proxy had long given up with its own 502 — invisible here.
 * 120s is far above any legitimate widget/chat/dashboard request
 * (LLM provider timeout is 8s; body limits cap uploads) and far
 * below the default. Env override clamped like keep-alive.
 */
export const DEFAULT_HTTP_REQUEST_TIMEOUT_MS = 120_000;
export const MIN_HTTP_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_HTTP_REQUEST_TIMEOUT_MS = 600_000;

export function resolveHttpRequestTimeoutMs(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = explicit !== undefined
    ? explicit
    : strictEnvMs(env.BURFLOW_HTTP_REQUEST_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_HTTP_REQUEST_TIMEOUT_MS;
  return Math.min(
    MAX_HTTP_REQUEST_TIMEOUT_MS,
    Math.max(MIN_HTTP_REQUEST_TIMEOUT_MS, Math.floor(raw)),
  );
}

export interface HttpServerTimeoutOptions {
  /** Test seam / explicit override; clamped like the env value. */
  keepAliveTimeoutMs?: number;
  /** Test seam / explicit override; clamped like the env value. */
  requestTimeoutMs?: number;
  /**
   * Observer for clientError (malformed request line, aborted socket,
   * header timeout). Node's default destroys the socket silently, so
   * aborted/malformed connections — part of the proxy-502 picture —
   * left no trace in the logs at all.
   */
  onClientError?: (err: Error) => void;
}

/**
 * Apply proxy-safe keep-alive timeouts to a listening (or about to
 * listen) HTTP server. Returns the values applied, for logging/tests.
 */
export function configureHttpServer(
  server: Server,
  opts: HttpServerTimeoutOptions = {},
): { keepAliveTimeoutMs: number; headersTimeoutMs: number; requestTimeoutMs: number } {
  const keepAliveTimeoutMs = resolveHttpKeepAliveTimeoutMs(opts.keepAliveTimeoutMs);
  // Must exceed keepAliveTimeout: Node closes a reused socket whose
  // headers do not arrive within headersTimeout, which would reopen
  // the same reset race for slow header writes.
  const headersTimeoutMs = keepAliveTimeoutMs + 1_000;
  // requestTimeout must exceed headersTimeout, or a slow header write
  // on a reused socket is cut by the wrong bound first.
  const requestTimeoutMs = Math.max(
    resolveHttpRequestTimeoutMs(opts.requestTimeoutMs),
    headersTimeoutMs + 1_000,
  );
  server.keepAliveTimeout = keepAliveTimeoutMs;
  server.headersTimeout = headersTimeoutMs;
  server.requestTimeout = requestTimeoutMs;
  server.on('clientError', (err: Error, socket) => {
    try { opts.onClientError?.(err); } catch { /* observer must not break socket handling */ }
    if (socket.writable && !socket.destroyed) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
      socket.destroy();
    }
  });
  return { keepAliveTimeoutMs, headersTimeoutMs, requestTimeoutMs };
}

/**
 * Graceful close that actually drains: server.close() alone waits
 * for idle keep-alive sockets, and with the 65s proxy-safe keep-alive
 * that meant every shutdown hit the 10s force-exit and cut in-flight
 * requests anyway. closeIdleConnections() drops only idle pooled
 * sockets; in-flight requests complete, then the callback fires.
 */
export function closeHttpServerGracefully(server: Server, callback: () => void): void {
  // Sweep repeatedly, not once: a socket busy at shutdown becomes
  // idle when its response finishes and then holds server.close()
  // for the full keep-alive timeout (verified on Node 24).
  const sweep = (): void => {
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  };
  const timer = setInterval(sweep, 250);
  if (typeof timer.unref === 'function') timer.unref();
  server.close(() => {
    clearInterval(timer);
    callback();
  });
  sweep();
}

export interface ServerListenErrorHandlers {
  /** Runtime error after listening (accept failure): log, stay up. */
  onError: (err: Error) => void;
  /** Listen failure before listening: caller logs and exits non-zero. */
  onFatal: (err: Error) => void;
}

/**
 * Listen failure must be fatal, runtime error must not (ops 0953).
 *
 * Both children wired one log-only `server.on('error')` handler for
 * two different failures. An accept error after listening is
 * transient — log and stay up. A listen failure before listening
 * (EADDRINUSE on the orchestrator's fixed internal port, a PORT
 * collision in self-host/docker, EACCES) means the service will
 * never answer a request, yet the process stays alive (DB pool /
 * sync-bridge worker / background loops hold the event loop), so
 * the start-prod supervisor's child-death watch never fires, its
 * restart budget is never consumed, and the platform sees a running
 * container whose port never answers — permanent silent outage
 * instead of a restart that could land on a free port.
 *
 * onFatal fires at most once: the caller exits on it, and a second
 * pre-listening error must not re-enter teardown. Mirrored in
 * pipeline-orchestrator/src/http-listen-guard.ts (shutdown-exit
 * precedent); ops-listen-failure-fatal-0953 exercises both copies.
 */
export function guardServerListenErrors(
  server: Server,
  handlers: ServerListenErrorHandlers,
): void {
  let listening = server.listening;
  let fatalFired = false;
  server.once('listening', () => { listening = true; });
  server.on('error', (err: Error) => {
    if (listening) {
      handlers.onError(err);
    } else if (!fatalFired) {
      fatalFired = true;
      handlers.onFatal(err);
    }
  });
}
