import type { Server } from 'node:http';

/**
 * Listen failure must be fatal, runtime error must not (ops 0953).
 *
 * Mirror of saas-api/src/http-server.ts guardServerListenErrors
 * (shutdown-exit precedent: pipeline-orchestrator has no dependency
 * on saas-api; ops-listen-failure-fatal-0953 exercises both copies
 * so they cannot drift).
 *
 * This process binds the fixed internal port 3456. A listen failure
 * before 'listening' (EADDRINUSE — something else already holds
 * 3456 — or EACCES) previously hit the same log-only error handler
 * as a transient accept error: the process stayed alive on its
 * knowledge/scan loops, never answered PIPELINE_URL, and the
 * start-prod supervisor never saw a child death, so its bounded
 * orchestrator restart budget was never consumed and the API's
 * pipeline calls failed permanently instead of the child restarting
 * onto a free port. onFatal fires at most once; the caller logs and
 * exits 1 so the supervisor restart path engages. Errors after
 * listening keep the exact log-only behaviour.
 */
export interface ServerListenErrorHandlers {
  /** Runtime error after listening (accept failure): log, stay up. */
  onError: (err: Error) => void;
  /** Listen failure before listening: caller logs and exits non-zero. */
  onFatal: (err: Error) => void;
}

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
