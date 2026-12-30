/**
 * Team 7 ops (2026-12-22 22:32): gracefulShutdown's escalation
 * timer sent SIGKILL and called exit(0) in the same tick — child
 * death was never confirmed. SIGKILL sent is not child dead: the
 * supervisor exiting orphans a still-dying child, which can hold
 * its port / DB connections into the next instance's boot (same
 * orphan class as the migration timeout fix, 20:32). After
 * escalation, shutdown must wait for the exit events (bounded
 * confirm window, then exit anyway so shutdown cannot hang past
 * the platform's own kill window).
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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function spawnSigtermIgnoringMigration(startProd: any): Promise<number> {
  const pidFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ops2232-')),
    'pid',
  );
  const migration = startProd.runMigration({
    command: process.execPath,
    args: [
      '-e',
      `const fs=require('fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));` +
        "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);",
    ],
    timeoutMs: 30_000,
  });
  migration.catch(() => {});
  const end = Date.now() + 5_000;
  while (Date.now() < end) {
    if (fs.existsSync(pidFile)) return Number(fs.readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('migration child never wrote pid');
}

describe('gracefulShutdown confirms child death after SIGKILL escalation', () => {
  it('child is dead by the time shutdown exits, not just SIGKILLed', async () => {
    const startProd = freshStartProd();
    const pid = await spawnSigtermIgnoringMigration(startProd);

    let aliveAtExit: boolean | null = null;
    const exits: number[] = [];
    const started = Date.now();
    startProd.gracefulShutdown('SIGTERM', {
      exit: (code: number) => {
        // Old bug: exit fired in the same tick SIGKILL was sent,
        // while the child was still alive — supervisor exit then
        // orphans it with its port/DB connections.
        aliveAtExit = isAlive(pid);
        exits.push(code);
      },
      timeoutMs: 300,
      confirmMs: 5_000,
    });

    const end = Date.now() + 8_000;
    while (exits.length === 0 && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 25));
    }
    // Ops 0453: SIGKILL escalation = failed drain, supervisor exit
    // is 1 (was pinned 0 when every shutdown path exited 0).
    expect(exits).toEqual([1]);
    expect(aliveAtExit).toBe(false);
    // Prompt once death is confirmed — does not burn the full
    // confirm window, and stays bounded overall.
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 15_000);

  it('SIGTERM-honouring child still exits promptly, no escalation wait', async () => {
    const startProd = freshStartProd();
    const pidFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ops2232-')),
      'pid',
    );
    const migration = startProd.runMigration({
      command: process.execPath,
      args: [
        '-e',
        `const fs=require('fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));` +
          'setInterval(()=>{},1000);',
      ],
      timeoutMs: 30_000,
    });
    migration.catch(() => {});
    const end0 = Date.now() + 5_000;
    while (!fs.existsSync(pidFile) && Date.now() < end0) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(fs.existsSync(pidFile)).toBe(true);

    const exits: number[] = [];
    const started = Date.now();
    startProd.gracefulShutdown('SIGTERM', {
      exit: (code: number) => exits.push(code),
      timeoutMs: 5_000,
      confirmMs: 5_000,
    });
    const end = Date.now() + 8_000;
    while (exits.length === 0 && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(exits).toEqual([0]);
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 15_000);
});
