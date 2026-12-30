/**
 * Ops hunt 0353 (2026-12-29): shutdown exit codes lied in both
 * directions across the two long-lived processes.
 *
 * - saas-api index.ts mapped SIGTERM -> exit 1, SIGINT -> 0. SIGTERM
 *   is the normal platform stop (every Render deploy / container
 *   stop), so a cleanly drained API reported FAILURE: on-failure
 *   restart policies (Docker/systemd) restart a deliberately stopped
 *   process and deploy tooling logs a failed exit. The supervisor
 *   (scripts/start-prod.js gracefulShutdown, pinned exit [0] by
 *   ops-shutdown-confirm-2232) and the orchestrator both exit 0 on
 *   SIGTERM — saas-api was the outlier.
 * - pipeline-orchestrator server.ts exited 0 unconditionally once
 *   server.close() drained, including the uncaughtException path:
 *   a crashed orchestrator reported a CLEAN exit, so an on-failure
 *   restart policy would leave it down. Its shutdown also had no
 *   re-entry guard, so a second signal/uncaught during drain
 *   re-ran server.close() instead of upgrading the exit code.
 *
 * Fix shape: one signal -> exit-code mapping (operator/platform
 * stop = 0, uncaught/unknown = 1) in a small util mirrored in both
 * packages (saas-api has no core-types dependency — same mirror
 * pattern as env-values), wired into both shutdown paths with the
 * uncaught-during-drain upgrade saas-api already had.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { shutdownExitCodeFor } from '../utils/shutdown-exit';
// Mirror copy in the orchestrator package (no shared dep between them).
import { shutdownExitCodeFor as orchestratorShutdownExitCodeFor } from '../../../pipeline-orchestrator/src/shutdown-exit';

const SIGNALS: Array<[string, number]> = [
  ['SIGTERM', 0],
  ['SIGINT', 0],
  ['UNCAUGHT_EXCEPTION', 1],
  ['SIGHUP', 1],
  ['UNKNOWN', 1],
];

describe('ops0353 shutdown exit code honesty', () => {
  it.each(SIGNALS)('saas-api: %s -> exit %i', (signal, code) => {
    expect(shutdownExitCodeFor(signal)).toBe(code);
  });

  it.each(SIGNALS)('orchestrator mirror agrees: %s -> exit %i', (signal, code) => {
    expect(orchestratorShutdownExitCodeFor(signal)).toBe(code);
  });

  it('saas-api shutdown is wired to the mapping, old SIGINT-only-0 rule gone', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toContain('shutdownExitCodeFor(signal)');
    expect(src).not.toContain("if (signal === 'SIGINT') shutdownExitCode = 0;");
  });

  it('orchestrator shutdown exits with the mapped code, not a hardcoded 0', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'pipeline-orchestrator', 'src', 'server.ts'),
      'utf8',
    );
    expect(src).toContain('shutdownExitCodeFor(signal)');
    // The drain-complete exit must use the tracked code so the
    // uncaughtException path reports failure.
    expect(src).not.toMatch(/HTTP server closed'\);\s*\n\s*process\.exit\(0\);/);
    expect(src).toContain('process.exit(shutdownExitCode)');
    // Re-entry guard: a second signal/uncaught during drain upgrades
    // the code instead of re-running server.close().
    expect(src).toContain('if (shuttingDown) return;');
  });
});
