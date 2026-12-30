/**
 * Signal -> process exit code for graceful shutdown (ops 0353).
 *
 * SIGTERM/SIGINT are operator/platform-requested stops (every Render
 * deploy sends SIGTERM): once the process has drained, that is a
 * clean exit 0. The old inline mapping exited 1 on SIGTERM, so a
 * cleanly drained API reported failure — on-failure restart
 * policies restart a deliberately stopped process and deploy
 * tooling logs a failed exit. The supervisor (start-prod.js) and
 * the orchestrator already exit 0 on SIGTERM.
 *
 * UNCAUGHT_EXCEPTION (and anything unknown) is a crash: exit 1 so
 * restart policies and alerting see the failure.
 *
 * Mirrored in pipeline-orchestrator/src/shutdown-exit.ts (saas-api
 * has no core-types dependency; ops-shutdown-exit-code-0353 tests
 * both copies agree).
 */
export function shutdownExitCodeFor(signal: string): number {
  return signal === 'SIGTERM' || signal === 'SIGINT' ? 0 : 1;
}
