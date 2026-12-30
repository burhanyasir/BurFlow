/**
 * Signal -> process exit code for graceful shutdown (ops 0353).
 * Mirror of saas-api/src/utils/shutdown-exit.ts (no shared
 * dependency between the packages; ops-shutdown-exit-code-0353 in
 * saas-api tests both copies agree).
 *
 * SIGTERM/SIGINT are operator/platform-requested stops: once the
 * process has drained, that is a clean exit 0. UNCAUGHT_EXCEPTION
 * (and anything unknown) is a crash: exit 1 so on-failure restart
 * policies and alerting see the failure — this process previously
 * exited 0 even on the uncaughtException path, reporting a crash
 * as a clean stop.
 */
export function shutdownExitCodeFor(signal: string): number {
  return signal === 'SIGTERM' || signal === 'SIGINT' ? 0 : 1;
}
