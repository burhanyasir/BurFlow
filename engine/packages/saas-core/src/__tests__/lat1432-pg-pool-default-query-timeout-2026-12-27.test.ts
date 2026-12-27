import { describe, it, expect } from 'vitest';
import { PgPoolDatabase } from '../index';
import type { PgPoolClientLike, PgPoolLike } from '../index';

/**
 * lat1432 (2026-12-27) — server-side cold-wake/latency class.
 *
 * Overlap audit: server fetch sites are already bounded (LLM providers
 * signal-bound, scanner/webhook/parsers deadline-bound, mailer/WhatsApp/
 * Stripe/Whop/Google/pipeline-sync AbortSignal.timeout), and the async
 * pool's knowledge/health callers pass explicit timeoutMs (400–2500).
 * But PgPoolDatabase.execute only sent query_timeout when the caller
 * opted in, so every repository *Async call on the request path
 * (auth tenant/user lookup, widget config, chat conversation/message/
 * usage writes, lead-notify, webhook dispatch — ~30 call sites, none
 * passing timeoutMs) awaited pg unbounded: one wedged Neon cold-wake
 * socket held the request forever and the stale-on-error catches in
 * auth middleware never ran. The sync bridge has a 3.5s op watchdog;
 * the async pool had no equivalent default.
 *
 * Fix: a default query_timeout in PgPoolDatabase (explicit per-query
 * timeoutMs wins, null/0 opts out, constructor can retune/disable),
 * applied to pool queries and transaction control statements alike.
 * exec() (parameterless DDL/multi-statement) stays unbounded by design.
 */

interface RecordedQuery {
  text: string;
  values?: unknown[];
  query_timeout?: number;
}

function makeFakePool(handler?: (q: RecordedQuery) => any) {
  const queries: RecordedQuery[] = [];
  const clientQueries: RecordedQuery[] = [];
  const respond = (q: RecordedQuery) =>
    handler ? handler(q) : { rows: [], fields: [], rowCount: 0 };
  const client: PgPoolClientLike = {
    query: async (q) => {
      clientQueries.push(q);
      return respond(q);
    },
    release: () => {},
  };
  const pool: PgPoolLike = {
    query: async (q) => {
      queries.push(q);
      return respond(q);
    },
    connect: async () => client,
    end: async () => {},
    on: () => {},
  };
  return { pool, queries, clientQueries };
}

describe('lat1432 PgPoolDatabase default query_timeout', () => {
  it('bounds query/get/run by default when the caller passes no timeoutMs', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await db.query('SELECT * FROM tenants WHERE id = ?', ['t1']);
    await db.get('SELECT * FROM users WHERE id = ?', ['u1']);
    await db.run('UPDATE conversations SET message_count = message_count + ? WHERE id = ?', [1, 'c1']);
    expect(fake.queries.map((q) => q.query_timeout)).toEqual([5000, 5000, 5000]);
    await db.close();
  });

  it('explicit timeoutMs wins; null and 0 opt out (long-op escape hatch)', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await db.query('SELECT 1', [], { timeoutMs: 700 });
    await db.query('SELECT 1', [], { timeoutMs: null });
    await db.query('SELECT 1', [], { timeoutMs: 0 });
    expect(fake.queries.map((q) => q.query_timeout)).toEqual([700, undefined, undefined]);
    await db.close();
  });

  it('constructor defaultQueryTimeoutMs retunes or disables the default', async () => {
    const fake = makeFakePool();
    const tuned = new PgPoolDatabase('postgresql://unused', {
      poolFactory: () => fake.pool,
      defaultQueryTimeoutMs: 1234,
    });
    await tuned.query('SELECT 1');
    const disabled = new PgPoolDatabase('postgresql://unused', {
      poolFactory: () => fake.pool,
      defaultQueryTimeoutMs: null,
    });
    await disabled.query('SELECT 1');
    await disabled.query('SELECT 1', [], { timeoutMs: 250 });
    expect(fake.queries.map((q) => q.query_timeout)).toEqual([1234, undefined, 250]);
    await tuned.close();
    await disabled.close();
  });

  it('a wedged socket rejects at the bound instead of hanging the request forever', async () => {
    // Fake pg: a query with no query_timeout never settles (wedged
    // cold-wake socket); with one, pg destroys the client and rejects.
    const fake = makeFakePool(
      (q) =>
        new Promise((_resolve, reject) => {
          if (q.query_timeout) {
            setTimeout(
              () => reject(new Error(`Query read timeout after ${q.query_timeout}ms`)),
              q.query_timeout,
            );
          }
        }),
    );
    const db = new PgPoolDatabase('postgresql://unused', {
      poolFactory: () => fake.pool,
      defaultQueryTimeoutMs: 25,
    });
    await expect(db.get('SELECT * FROM tenants WHERE id = ?', ['t1'])).rejects.toThrow(
      /Query read timeout/,
    );
    await db.close();
  });

  it('transaction control statements and inner queries carry the default bound', async () => {
    const fake = makeFakePool(() => ({ rows: [{ id: 'x' }], fields: [], rowCount: 1 }));
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await db.withTransaction(
      async (tx) => {
        await tx.run('UPDATE t SET a = ? WHERE id = ?', [1, 'x']);
        await tx.query('SELECT * FROM t', [], { timeoutMs: null });
      },
      { statementTimeoutMs: 9000 },
    );
    expect(fake.clientQueries.map((q) => [q.text, q.query_timeout])).toEqual([
      ['BEGIN', 5000],
      ['SET LOCAL statement_timeout = 9000', 5000],
      ['UPDATE t SET a = $1 WHERE id = $2', 5000],
      ['SELECT * FROM t', undefined],
      ['COMMIT', 5000],
    ]);
    await db.close();
  });

  it('rollback is bounded too, and exec() stays unbounded by design (DDL)', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await expect(
      db.withTransaction(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await db.exec("CREATE TABLE t (note TEXT DEFAULT '?')");
    expect(fake.clientQueries.map((q) => [q.text, q.query_timeout])).toEqual([
      ['BEGIN', 5000],
      ['ROLLBACK', 5000],
    ]);
    expect(fake.queries[0].query_timeout).toBeUndefined();
    await db.close();
  });
});
