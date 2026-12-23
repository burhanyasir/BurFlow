/**
 * Team 7 ops (2026-12-23 02:32): spawn-failure class named in the
 * 00:32 hunt. When a child cannot be spawned at all (execPath
 * missing, EMFILE/ENOMEM/EAGAIN under load), Node emits 'error'
 * with child.pid === undefined and 'close' — 'exit' may never
 * fire (verified empirically on this Node: error ENOENT, close
 * -2, no exit). Both death paths in start-prod.js listened only
 * to 'exit': an orchestrator spawn failure never consumed the
 * restart budget / never restarted, and a saas-api spawn failure
 * never terminated the sibling / exited, so Render never
 * restarted the container — supervisor alive, service dead
 * forever. watchChildDeath must treat pid-undefined 'error' as
 * death (code 1) exactly once, keep normal 'exit' semantics,
 * and NOT treat an 'error' on a running child (pid present,
 * e.g. a failed kill) as death. isChildRunning must also be
 * false in the spawn-failed window (pid undefined, exitCode
 * still null) so shutdown does not wait on a child that never
 * existed.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'child_process';

function freshStartProd() {
  const p = require.resolve('../../../../scripts/start-prod.js');
  delete require.cache[p];
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(p);
}

describe('watchChildDeath covers spawn failure', () => {
  it('spawn failure (no exit event) is reported as death code 1, once', async () => {
    const startProd = freshStartProd();
    const child = spawn('/nonexistent/burflow-spawn-failure-0232', [], {
      stdio: 'ignore',
    });
    expect(child.pid).toBeUndefined();

    const calls: Array<{ code: number | null; signal: string | null }> = [];
    await new Promise<void>((resolve) => {
      startProd.watchChildDeath(
        child,
        (code: number | null, signal: string | null) => {
          calls.push({ code, signal });
          resolve();
        },
      );
    });
    // Give 'close' a chance to double-fire if it were wired wrong.
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toEqual([{ code: 1, signal: null }]);
  }, 15_000);

  it('normal exit keeps its code, once', async () => {
    const startProd = freshStartProd();
    const child = spawn(process.execPath, ['-e', 'process.exit(3);'], {
      stdio: 'ignore',
    });
    const calls: Array<{ code: number | null; signal: string | null }> = [];
    await new Promise<void>((resolve) => {
      startProd.watchChildDeath(
        child,
        (code: number | null, signal: string | null) => {
          calls.push({ code, signal });
          resolve();
        },
      );
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([{ code: 3, signal: null }]);
  }, 15_000);

  it('error on a running child (pid present) is NOT death', async () => {
    const startProd = freshStartProd();
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000);'], {
      stdio: 'ignore',
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(child.pid).toBeTypeOf('number');

    const calls: Array<{ code: number | null; signal: string | null }> = [];
    const died = new Promise<void>((resolve) => {
      startProd.watchChildDeath(
        child,
        (code: number | null, signal: string | null) => {
          calls.push({ code, signal });
          resolve();
        },
      );
    });
    // e.g. a failed kill(): 'error' fires but the child lives on.
    child.emit('error', new Error('kill failed'));
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toEqual([]);

    child.kill('SIGTERM');
    await died;
    expect(calls).toEqual([{ code: null, signal: 'SIGTERM' }]);
  }, 15_000);

  it('isChildRunning is false in the spawn-failed window', () => {
    const startProd = freshStartProd();
    // Between spawn() returning and the 'error' event: pid
    // undefined, exitCode/signalCode still null.
    expect(
      startProd.isChildRunning({ pid: undefined, exitCode: null, signalCode: null }),
    ).toBe(false);
    expect(
      startProd.isChildRunning({ pid: 12345, exitCode: null, signalCode: null }),
    ).toBe(true);
  });
});
