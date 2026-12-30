/**
 * Ops hunt 0453 (2026-12-29): a FAILED drain reported a clean exit.
 *
 * Ops 0353 made the signal -> exit-code mapping honest in saas-api
 * and the orchestrator (drained SIGTERM = 0, crash = 1), but two
 * layers still masked a shutdown that did not drain:
 *
 * - Supervisor (scripts/start-prod.js gracefulShutdown): every path
 *   exited 0 — a child crashing during drain (saas-api uncaught
 *   during shutdown exits 1 per 0353), a child ignoring SIGTERM
 *   until SIGKILL escalation, and even death-unconfirmed after
 *   SIGKILL. The supervisor is the container's exit code, so the
 *   0353 honesty never reached deploy tooling / restart policies:
 *   a forced kill read exactly like a clean deploy stop.
 * - saas-api force-exit: when server.close() did not drain in 10s,
 *   in-flight work was cut and the process exited with the SIGTERM
 *   code 0 (info log). The orchestrator twin already exits 1 on
 *   force — saas-api was the outlier.
 *
 * Clean stops stay 0: child exits 0, or dies by the SIGTERM we sent
 * (migration child has no handler — platform stop mid-migration is
 * not a crash, ops-migration-sigterm-1832). Failure is: non-zero
 * child exit, death by any other signal (SIGKILL escalation, OOM,
 * segfault), SIGKILL escalation needed at all, or death unconfirmed.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Fresh module per test: shuttingDown / child state is module-global.
// eslint-disable-next-line @typescript-eslint/no-var-requires
function freshStartProd() {
  const p = require.resolve('../../../../scripts/start-prod.js');
  delete require.cache[p];
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(p);
}

async function spawnMigrationChild(startProd: any, body: string): Promise<void> {
  const pidFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ops0453-')),
    'pid',
  );
  const migration = startProd.runMigration({
    command: process.execPath,
    args: [
      '-e',
      `const fs=require('fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));` +
        body,
    ],
    timeoutMs: 30_000,
  });
  migration.catch(() => {});
  const end = Date.now() + 5_000;
  while (Date.now() < end) {
    if (fs.existsSync(pidFile)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('migration child never wrote pid');
}

async function shutdownExits(startProd: any, timeoutMs = 5_000): Promise<number[]> {
  const exits: number[] = [];
  startProd.gracefulShutdown('SIGTERM', {
    exit: (code: number) => exits.push(code),
    timeoutMs,
    confirmMs: 5_000,
  });
  const end = Date.now() + 8_000;
  while (exits.length === 0 && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 25));
  }
  return exits;
}

describe('ops0453 failed drain exits non-zero, clean drain stays 0', () => {
  it('child crashing during drain (exit 1) -> supervisor exit 1', async () => {
    const startProd = freshStartProd();
    await spawnMigrationChild(
      startProd,
      "process.on('SIGTERM',()=>process.exit(1));setInterval(()=>{},1000);",
    );
    expect(await shutdownExits(startProd)).toEqual([1]);
  }, 15_000);

  it('child ignoring SIGTERM until SIGKILL escalation -> supervisor exit 1', async () => {
    const startProd = freshStartProd();
    await spawnMigrationChild(
      startProd,
      "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);",
    );
    expect(await shutdownExits(startProd, 300)).toEqual([1]);
  }, 15_000);

  it('child draining cleanly (exit 0) -> supervisor exit 0', async () => {
    const startProd = freshStartProd();
    await spawnMigrationChild(
      startProd,
      "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);",
    );
    expect(await shutdownExits(startProd)).toEqual([0]);
  }, 15_000);

  it('child dying by the SIGTERM we sent (no handler) -> supervisor exit 0', async () => {
    const startProd = freshStartProd();
    await spawnMigrationChild(startProd, 'setInterval(()=>{},1000);');
    expect(await shutdownExits(startProd)).toEqual([0]);
  }, 15_000);

  it('saas-api force-exit after failed drain is failure, like the orchestrator twin', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
    const force = /const forceExit = setTimeout\(\(\) => \{([\s\S]*?)\}, 10000\)/.exec(src);
    expect(force).not.toBeNull();
    // Drain timed out = in-flight work cut: not the clean SIGTERM 0.
    expect(force![1]).toContain('process.exit(1)');
    expect(force![1]).not.toContain('process.exit(shutdownExitCode)');
    expect(force![1]).toContain('logger.error');
  });
});
