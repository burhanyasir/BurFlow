/**
 * Team 7 ops (2026-12-22 16:32): 14:32 bounded the migration
 * advisory-lock wait (120s) and connect is bounded too, but the
 * supervisor's migration child itself had NO overall timeout. A
 * hung query / dead DB socket mid-migration hung boot forever:
 * API never listens, supervisor never exits, Render never restarts
 * — cold wake becomes infinite. The child wait must be bounded,
 * escalate SIGTERM -> SIGKILL, and reject loudly so main() exits
 * non-zero and the platform restarts the instance.
 */
import { describe, it, expect } from 'vitest';

// engine/scripts (CommonJS, outside the TS project)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const startProd = require('../../../../scripts/start-prod.js');

describe('migration child overall timeout', () => {
  it('exports a bounded default and a sane env resolver', () => {
    expect(startProd.MIGRATION_TIMEOUT_MS).toBeGreaterThan(120_000);
    expect(startProd.resolveMigrationTimeoutMs(undefined)).toBe(startProd.MIGRATION_TIMEOUT_MS);
    expect(startProd.resolveMigrationTimeoutMs('60000')).toBe(60_000);
    // garbage / disabling values fall back to the bounded default,
    // never to "no timeout"
    expect(startProd.resolveMigrationTimeoutMs('0')).toBe(startProd.MIGRATION_TIMEOUT_MS);
    expect(startProd.resolveMigrationTimeoutMs('-5')).toBe(startProd.MIGRATION_TIMEOUT_MS);
    expect(startProd.resolveMigrationTimeoutMs('abc')).toBe(startProd.MIGRATION_TIMEOUT_MS);
  });

  it('kills a hung migration child (SIGTERM ignored -> SIGKILL) and rejects', async () => {
    const started = Date.now();
    await expect(
      startProd.runMigration({
        command: process.execPath,
        args: ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        timeoutMs: 200,
        killGraceMs: 200,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);

  it('fast success still resolves and non-zero still rejects', async () => {
    await expect(
      startProd.runMigration({
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: 5_000,
      }),
    ).resolves.toBeUndefined();
    await expect(
      startProd.runMigration({
        command: process.execPath,
        args: ['-e', 'process.exit(3)'],
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow(/code 3/);
  }, 10_000);
});
