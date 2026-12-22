/**
 * Team 7 ops (2026-12-22 20:32): the migration timeout path
 * rejected immediately, so main() exited(1) at once and the 10s
 * SIGKILL escalation timer died with the supervisor. A migration
 * child ignoring SIGTERM was orphaned, still holding its DB
 * connection / advisory lock into the next instance's boot.
 * The timeout path must confirm child death (bounded grace)
 * before rejecting.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// engine/scripts (CommonJS, outside the TS project)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const startProd = require('../../../../scripts/start-prod.js');

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('migration timeout confirms child death before rejecting', () => {
  it('SIGTERM-ignoring child is dead by the time runMigration rejects', async () => {
    const pidFile = path.join(os.tmpdir(), `burflow-mig-orphan-${process.pid}.pid`);
    const childScript =
      `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));` +
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const started = Date.now();
    await expect(
      startProd.runMigration({
        command: process.execPath,
        args: ['-e', childScript],
        timeoutMs: 1500,
        killGraceMs: 300,
      }),
    ).rejects.toThrow(/timed out/i);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    fs.unlinkSync(pidFile);
    // At reject time main() exits immediately — if the child is
    // still alive here, it is orphaned with the DB lock.
    expect(isAlive(pid)).toBe(false);
    // Still bounded: timeout + grace + small confirm window.
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);

  it('child that honours SIGTERM rejects promptly, not after full grace', async () => {
    const started = Date.now();
    await expect(
      startProd.runMigration({
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000);'],
        timeoutMs: 1500,
        killGraceMs: 5_000,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 10_000);
});
