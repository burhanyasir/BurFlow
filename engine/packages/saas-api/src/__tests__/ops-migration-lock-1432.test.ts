/**
 * Team 7 ops (2026-12-22 14:32): withMigrationLock took
 * pg_advisory_lock with no lock_timeout. start-prod runs migration
 * BEFORE the API listens, so a stuck lock holder (hung deploy
 * overlap / dead session not yet reaped) hung boot forever — cold
 * wake became infinite, supervisor never exited, Render never
 * restarted it. The lock wait must be bounded so boot fails loudly
 * and Render restarts the instance instead.
 */
import { describe, it, expect } from 'vitest';

// engine/scripts (CommonJS, outside the TS project)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { withMigrationLock, MIGRATION_LOCK_TIMEOUT_MS } = require('../../../../scripts/migrate-core.js');

function fakeAdapter(failOnLock = false) {
  const queries: string[] = [];
  return {
    kind: 'pg',
    queries,
    async query(sql: string) {
      queries.push(sql);
      if (failOnLock && sql.includes('pg_advisory_lock')) {
        throw new Error('canceling statement due to lock timeout');
      }
      return { rows: [] };
    },
    async exec() {},
  };
}

describe('withMigrationLock bounded wait', () => {
  it('sets a finite lock_timeout before taking the advisory lock', async () => {
    const adapter = fakeAdapter();
    const out = await withMigrationLock(adapter, async () => 'ran');
    expect(out).toBe('ran');
    const setIdx = adapter.queries.findIndex((q) => /SET lock_timeout/i.test(q));
    const lockIdx = adapter.queries.findIndex((q) => q.includes('pg_advisory_lock'));
    expect(setIdx).toBeGreaterThanOrEqual(0);
    expect(setIdx).toBeLessThan(lockIdx);
    expect(MIGRATION_LOCK_TIMEOUT_MS).toBeGreaterThan(0);
    expect(adapter.queries[setIdx]).toContain(String(MIGRATION_LOCK_TIMEOUT_MS));
    // lock still released on the happy path
    expect(adapter.queries.some((q) => q.includes('pg_advisory_unlock'))).toBe(true);
  });

  it('propagates a lock-timeout error and never runs the migration body', async () => {
    const adapter = fakeAdapter(true);
    let ran = false;
    await expect(
      withMigrationLock(adapter, async () => { ran = true; }),
    ).rejects.toThrow(/lock timeout/);
    expect(ran).toBe(false);
  });

  it('non-pg adapters still run unlocked (unchanged)', async () => {
    const adapter = { kind: 'sqlite', queries: [] as string[], async query() { return { rows: [] }; }, async exec() {} };
    await expect(withMigrationLock(adapter, async () => 42)).resolves.toBe(42);
  });
});
