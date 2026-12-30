/**
 * Team 7 ops (2026-12-22 18:32): SIGTERM during boot migration.
 * gracefulShutdown only knew orchestrator + saas-api (both null
 * until migration finishes), so a SIGTERM mid-migration counted
 * zero children, exited 0 instantly, and orphaned the migration
 * child (reproduced live: child reparented to PID 1, still
 * holding its DB connection — in prod it can hold the advisory
 * lock into the next instance's boot or commit schema changes
 * unsupervised). Shutdown must track the migration child too:
 * SIGTERM it, wait for it, SIGKILL-escalate if it ignores.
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

function tmpFile(name: string) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ops1832-')), name);
}

async function waitFor(file: string, ms = 5_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${file}`);
}

describe('SIGTERM during migration', () => {
  it('SIGTERMs the migration child and waits for it before exiting', async () => {
    const startProd = freshStartProd();
    const pidFile = tmpFile('pid');
    const marker = tmpFile('marker');
    const migration = startProd.runMigration({
      command: process.execPath,
      args: [
        '-e',
        `const fs=require('fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));` +
          `process.on('SIGTERM',()=>{fs.writeFileSync(${JSON.stringify(marker)},'term');process.exit(0)});` +
          'setInterval(()=>{},1000);',
      ],
      timeoutMs: 30_000,
    });
    migration.catch(() => {}); // rejection asserted below
    await waitFor(pidFile);

    const exits: number[] = [];
    startProd.gracefulShutdown('SIGTERM', {
      exit: (code: number) => exits.push(code),
      timeoutMs: 5_000,
    });
    // Old bug: exit(0) fired synchronously, child orphaned.
    expect(exits).toEqual([]);

    await waitFor(marker);
    // Child trapped SIGTERM and exited 0, so runMigration resolves;
    // an untrapped child (prod db-migrate) dies by signal and it
    // rejects — main() treats either as shutdown-owned. What
    // matters: it settled because shutdown signalled it.
    await migration.catch(() => {});
    const end = Date.now() + 5_000;
    while (exits.length === 0 && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(exits).toEqual([0]);
  }, 15_000);

  it('SIGKILL-escalates a migration child that ignores SIGTERM', async () => {
    const startProd = freshStartProd();
    const pidFile = tmpFile('pid');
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
    const pid = Number(await waitFor(pidFile));

    const exits: number[] = [];
    startProd.gracefulShutdown('SIGTERM', {
      exit: (code: number) => exits.push(code),
      timeoutMs: 300,
    });

    const end = Date.now() + 5_000;
    let dead = false;
    while (Date.now() < end) {
      try {
        process.kill(pid, 0);
      } catch {
        dead = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(dead).toBe(true);
    // Ops 0453: SIGKILL escalation = failed drain, supervisor
    // exit is 1 (was pinned 0 when every shutdown path exited 0).
    expect(exits).toEqual([1]);
  }, 15_000);

  it('no children at all still exits 0 immediately', () => {
    const startProd = freshStartProd();
    const exits: number[] = [];
    startProd.gracefulShutdown('SIGTERM', {
      exit: (code: number) => exits.push(code),
      timeoutMs: 300,
    });
    expect(exits).toEqual([0]);
  });
});
