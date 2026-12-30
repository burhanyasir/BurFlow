import { describe, it, expect } from 'vitest';
import { PgPoolDatabase } from '../index';
import type { PgPoolLike } from '../index';

/**
 * Hunt 1653 (2026-12-30): an explicit per-query `timeoutMs` only became
 * node-postgres `query_timeout`, which starts when a pooled client
 * starts executing — the wait for a free client (pg-pool queue, bounded
 * only by connectionTimeoutMillis=4000) sat OUTSIDE the caller's bound.
 * Knowledge reads asking for 400/700ms could therefore block a chat
 * turn for ~4.7s under pool contention (cold wake, dashboard polls),
 * long after the pre-brain budget abandoned the turn; the queued
 * query then still ran and occupied a client. The health probe had
 * already worked around this with its own race; the pool seam itself
 * must honour an explicit bound as queue-wait + execution.
 *
 * Scope guard: the pool DEFAULT bound (lat1432) is not raced — default
 * callers include writes, and rejecting a write that later lands would
 * invite duplicate retries. Explicit `timeoutMs` callers today are all
 * stale-on-error reads (knowledge, health, db-connector).
 */

function slowPool(settleMs: number, fail = false): PgPoolLike {
  return {
    query: () =>
      new Promise((resolve, reject) =>
        setTimeout(
          () =>
            fail
              ? reject(new Error('late pool failure'))
              : resolve({ rows: [{ ok: 1 }], fields: [], rowCount: 1 }),
          settleMs,
        ),
      ),
    connect: async () => {
      throw new Error('not used');
    },
    end: async () => {},
    on: () => {},
    totalCount: 5,
    idleCount: 0,
    waitingCount: 3,
  };
}

describe('lat1653 explicit timeoutMs bounds queue wait + execution', () => {
  it('rejects at the explicit bound instead of waiting out the queue', async () => {
    const db = new PgPoolDatabase('postgres://unused', {
      poolFactory: () => slowPool(400),
    });
    const start = Date.now();
    await expect(
      db.query('SELECT 1', [], { timeoutMs: 50 }),
    ).rejects.toThrow(/pool.*timed out after 50ms/i);
    expect(Date.now() - start).toBeLessThan(300);
  });

  it('a late failure after the deadline is absorbed, not unhandled', async () => {
    const db = new PgPoolDatabase('postgres://unused', {
      poolFactory: () => slowPool(120, true),
    });
    await expect(
      db.query('SELECT 1', [], { timeoutMs: 30 }),
    ).rejects.toThrow(/timed out/i);
    // Let the abandoned query settle; vitest fails the run on an
    // unhandled rejection, so reaching the assertion is the proof.
    await new Promise((r) => setTimeout(r, 200));
    expect(true).toBe(true);
  });

  it('fast explicit-bound query still resolves with rows', async () => {
    const db = new PgPoolDatabase('postgres://unused', {
      poolFactory: () => slowPool(5),
    });
    await expect(
      db.query('SELECT 1', [], { timeoutMs: 500 }),
    ).resolves.toEqual([{ ok: 1 }]);
  });

  it('default-bound (no explicit timeoutMs) slow query is not raced', async () => {
    const db = new PgPoolDatabase('postgres://unused', {
      poolFactory: () => slowPool(120),
    });
    await expect(db.query('SELECT 1')).resolves.toEqual([{ ok: 1 }]);
  });

  it('explicit opt-out (timeoutMs: null) slow query is not raced', async () => {
    const db = new PgPoolDatabase('postgres://unused', {
      poolFactory: () => slowPool(120),
    });
    await expect(
      db.query('SELECT 1', [], { timeoutMs: null }),
    ).resolves.toEqual([{ ok: 1 }]);
  });
});
