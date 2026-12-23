/**
 * Team 7 ops (2026-12-23 00:32): the two child-death paths in
 * start-prod.js — orchestrator died repeatedly (kill saas-api,
 * exit 1) and saas-api died (kill orchestrator, exit code||1) —
 * sent SIGTERM only and exited on a fixed 2s timer. A sibling
 * that ignores SIGTERM was never SIGKILL-escalated and its death
 * was never confirmed: supervisor exit orphaned it holding its
 * port / DB connections into the next instance's boot (same
 * orphan class as migration-timeout 20:32 and shutdown 22:32).
 * terminateSiblingAndExit must SIGTERM, escalate to SIGKILL after
 * a bounded grace, exit only once death is confirmed (bounded
 * confirm window, then exit anyway), and exit promptly when the
 * sibling obeys SIGTERM instead of burning the old fixed 2s.
 */
import { describe, it, expect } from 'vitest';
import { spawn, ChildProcess } from 'child_process';

// Fresh module per test: shuttingDown / child state is module-global.
function freshStartProd() {
  const p = require.resolve('../../../../scripts/start-prod.js');
  delete require.cache[p];
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(p);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnSibling(script: string): ChildProcess {
  return spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
}

const IGNORE_SIGTERM =
  "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);";
const OBEY_SIGTERM = 'setInterval(()=>{},1000);';

describe('terminateSiblingAndExit confirms sibling death', () => {
  it('SIGTERM-ignoring sibling is SIGKILLed and dead before exit', async () => {
    const startProd = freshStartProd();
    const sibling = spawnSibling(IGNORE_SIGTERM);
    await new Promise((r) => setTimeout(r, 300));
    const pid = sibling.pid as number;
    expect(isAlive(pid)).toBe(true);

    const exitCall = await new Promise<{ code: number; aliveAtExit: boolean }>(
      (resolve) => {
        startProd.terminateSiblingAndExit(sibling, 'saas-api', 1, {
          graceMs: 300,
          confirmMs: 2_000,
          exit: (code: number) => resolve({ code, aliveAtExit: isAlive(pid) }),
        });
      },
    );
    expect(exitCall.code).toBe(1);
    expect(exitCall.aliveAtExit).toBe(false);
  }, 15_000);

  it('SIGTERM-obeying sibling exits promptly with the given code', async () => {
    const startProd = freshStartProd();
    const sibling = spawnSibling(OBEY_SIGTERM);
    await new Promise((r) => setTimeout(r, 300));

    const started = Date.now();
    const code = await new Promise<number>((resolve) => {
      startProd.terminateSiblingAndExit(sibling, 'pipeline-orchestrator', 3, {
        graceMs: 5_000,
        confirmMs: 2_000,
        exit: resolve,
      });
    });
    expect(code).toBe(3);
    // Prompt: death confirmed on exit event, no fixed-timer burn.
    expect(Date.now() - started).toBeLessThan(2_000);
  }, 15_000);

  it('already-dead sibling exits immediately', async () => {
    const startProd = freshStartProd();
    const sibling = spawnSibling('process.exit(0);');
    await new Promise((r) => sibling.on('exit', r));

    const code = await new Promise<number>((resolve) => {
      startProd.terminateSiblingAndExit(sibling, 'saas-api', 1, {
        graceMs: 5_000,
        confirmMs: 2_000,
        exit: resolve,
      });
    });
    expect(code).toBe(1);
  }, 15_000);
});
