/**
 * PostgreSQL async pool: `AsyncSqlDatabase` over `pg.Pool` on the main
 * thread — no worker, no shared memory, no Atomics.wait. This is stage 1
 * of the migration planned in the core-safe report: it lives BESIDE the
 * sync bridge (`PgDatabase`), which keeps serving every unconverted call
 * site unchanged. Only flag-gated, read-only paths use the pool until
 * repositories convert package by package.
 *
 * Parity with the bridge is deliberate, so a converted call site observes
 * the same values it did through the worker:
 * - `?` placeholders are rewritten to `$n` by the same `placeholder.ts`.
 * - Numeric OIDs / bigints come back as JS numbers and Dates as ISO
 *   strings, mirroring worker-source.ts normalisation (via `coerceRows`
 *   from protocol.ts plus the Date pass the worker also does).
 * - BigInt params are bound as strings, as the worker does.
 * - No `statement_timeout` startup parameter (transaction-mode poolers
 *   such as Neon's can reject it); per-query bounds use node-postgres
 *   `query_timeout`, and transactions may `SET LOCAL statement_timeout`.
 * - Every query carries a `query_timeout` by default (lat1432): the
 *   knowledge/health callers always passed explicit bounds, but the
 *   repository *Async calls on the request path (auth tenant/user,
 *   widget config, chat writes) passed none, so one wedged cold-wake
 *   socket held the request forever and stale-on-error catches never
 *   ran. The sync bridge's 3.5s op watchdog is the parity anchor; the
 *   pool default is a little more generous. Explicit per-query
 *   `timeoutMs` wins, `null`/`0` opts out, `exec()` (DDL) is unbounded
 *   by design.
 *
 * The connection string is never logged.
 */
import { Pool } from 'pg';
import type {
  AsyncPoolStats,
  AsyncQueryOptions,
  AsyncSqlDatabase,
  AsyncTransactionOptions,
  SqlRunResult,
} from '../types';
import { rewritePlaceholders } from './placeholder';
import { coerceRows } from './protocol';

export interface PgPoolOptions {
  /**
   * Pool ceiling. Small on purpose: the sync bridge still holds its own
   * connection, and Neon/PgBouncer transaction pooling multiplexes
   * server-side. Default 5; raise only with pool metrics to justify it.
   */
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  /**
   * Default per-query `query_timeout` when a caller passes no
   * `timeoutMs` (lat1432). Default 5000; `null` disables the default
   * (explicit per-query bounds still apply).
   */
  defaultQueryTimeoutMs?: number | null;
  /** Test seam: inject a pool-like object instead of constructing pg.Pool. */
  poolFactory?: () => PgPoolLike;
  /** Sink for idle-client errors (never receives the connection string). */
  onPoolError?: (err: Error) => void;
}

/** Minimal structural subset of pg.Pool / pg.PoolClient this class uses. */
export interface PgPoolClientLike {
  query(config: { text: string; values?: unknown[]; query_timeout?: number }): Promise<{
    rows: any[];
    fields?: Array<{ name: string; dataTypeID?: number }>;
    rowCount: number | null;
  }>;
  release(err?: Error): void;
}

export interface PgPoolLike {
  query(config: { text: string; values?: unknown[]; query_timeout?: number }): Promise<{
    rows: any[];
    fields?: Array<{ name: string; dataTypeID?: number }>;
    rowCount: number | null;
  }>;
  connect(): Promise<PgPoolClientLike>;
  end(): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): unknown;
  totalCount?: number;
  idleCount?: number;
  waitingCount?: number;
}

const STATEMENT_CACHE_MAX = 512;

/** Default per-query bound; see the header note (lat1432). */
export const DEFAULT_QUERY_TIMEOUT_MS = 5_000;

function normalizeParams(params?: unknown[]): unknown[] {
  if (!params || params.length === 0) return [];
  // pg binds BigInt most reliably as a string (same as the sync worker).
  return params.map((p) => (typeof p === 'bigint' ? p.toString() : p));
}

function normalizeRows(
  rows: any[],
  fields?: Array<{ name: string; dataTypeID?: number }>,
): any[] {
  const coerced = fields && fields.length > 0 ? coerceRows(rows, fields) : rows;
  // Dates -> ISO strings, mirroring the worker, so timestamp columns read
  // identically through either seam.
  let out: any[] | null = null;
  for (let i = 0; i < coerced.length; i++) {
    const row = coerced[i];
    if (!row || typeof row !== 'object') continue;
    let patched: any = null;
    for (const key of Object.keys(row)) {
      const value = row[key];
      if (value instanceof Date) {
        if (!patched) patched = { ...row };
        patched[key] = value.toISOString();
      }
    }
    if (patched) {
      if (!out) out = coerced.slice();
      out[i] = patched;
    }
  }
  return out ?? coerced;
}

export class PgPoolDatabase implements AsyncSqlDatabase {
  readonly dialect = 'postgres' as const;

  private readonly pool: PgPoolLike;
  private readonly defaultQueryTimeoutMs: number | null;
  private readonly statements = new Map<string, string>();
  private closed = false;
  private closePromise: Promise<void> | null = null;

  constructor(url: string, opts: PgPoolOptions = {}) {
    this.defaultQueryTimeoutMs =
      opts.defaultQueryTimeoutMs === undefined
        ? DEFAULT_QUERY_TIMEOUT_MS
        : opts.defaultQueryTimeoutMs;
    if (opts.poolFactory) {
      this.pool = opts.poolFactory();
    } else {
      this.pool = new Pool({
        connectionString: url,
        max: opts.max ?? 5,
        idleTimeoutMillis: opts.idleTimeoutMillis ?? 30_000,
        connectionTimeoutMillis: opts.connectionTimeoutMillis ?? 4_000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
        application_name: 'burflow-async-pool',
        // Deliberately no statement_timeout startup parameter: see the
        // header note on pooler-rejected startup parameters. The
        // per-query query_timeout default is applied in execute(), not
        // here, so explicit caller bounds and opt-outs stay possible.
        // sslmode is honoured from the connection string.
      }) as unknown as PgPoolLike;
    }
    // An idle pooled client that errors (pooler drop, compute suspend)
    // emits 'error' on the pool; without a listener Node treats it as an
    // uncaught exception and the whole API dies for one dropped socket.
    // The pool discards the dead client itself; the next query reconnects.
    this.pool.on?.('error', (err: Error) => {
      if (opts.onPoolError) opts.onPoolError(err);
      else console.error(`[async-pool] idle client error (discarded): ${err.message}`);
    });
  }

  private rewrite(sql: string): string {
    const cached = this.statements.get(sql);
    if (cached !== undefined) return cached;
    const { sql: rewritten } = rewritePlaceholders(sql);
    if (this.statements.size >= STATEMENT_CACHE_MAX) this.statements.clear();
    this.statements.set(sql, rewritten);
    return rewritten;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Async PostgreSQL pool is closed');
  }

  /**
   * Resolve the query_timeout for one statement (lat1432): explicit
   * positive wins, explicit null/0 opts out, omitted takes the pool
   * default. Returns undefined only for a deliberate opt-out/disabled
   * default.
   */
  private resolveQueryTimeout(opts?: AsyncQueryOptions): number | undefined {
    if (opts && opts.timeoutMs !== undefined) {
      return opts.timeoutMs && opts.timeoutMs > 0
        ? Math.floor(opts.timeoutMs)
        : undefined;
    }
    return this.defaultQueryTimeoutMs && this.defaultQueryTimeoutMs > 0
      ? Math.floor(this.defaultQueryTimeoutMs)
      : undefined;
  }

  private async execute(
    runner: PgPoolLike | PgPoolClientLike,
    sql: string,
    params?: unknown[],
    opts?: AsyncQueryOptions,
  ): Promise<{ rows: any[]; rowCount: number }> {
    const queryTimeout = this.resolveQueryTimeout(opts);
    const pending = runner.query({
      text: this.rewrite(sql),
      values: normalizeParams(params),
      ...(queryTimeout ? { query_timeout: queryTimeout } : {}),
    });
    // lat1653: query_timeout starts only once a pooled client starts
    // executing; the pg-pool queue wait for a free client is bounded
    // separately by connectionTimeoutMillis (4s), so an explicit
    // 400/700ms knowledge-read bound could still block a chat turn
    // ~4.7s under pool contention (cold wake, dashboard polls) —
    // long after the turn's own budget abandoned it, and the queued
    // query then still ran. An explicit positive timeoutMs is the
    // caller's total bound (queue wait + execution), so race it
    // here; query_timeout still destroys a wedged executing client.
    // The pool DEFAULT bound is deliberately not raced: default
    // callers include writes, and rejecting a write that later lands
    // invites duplicate retries. Transaction-client statements are
    // not raced either (pinned client, no queue; a statement that
    // lands after a raced rejection would corrupt tx bookkeeping).
    // A late settle after the deadline is absorbed, never unhandled.
    const explicitBound =
      runner === this.pool && opts?.timeoutMs && opts.timeoutMs > 0
        ? Math.floor(opts.timeoutMs)
        : undefined;
    const result = explicitBound
      ? await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(
              () =>
                reject(
                  new Error(
                    `async pool query timed out after ${explicitBound}ms (queue wait + execution)`,
                  ),
                ),
              explicitBound,
            );
            if (typeof timer.unref === 'function') timer.unref();
            pending.then(
              () => clearTimeout(timer),
              () => clearTimeout(timer),
            );
          }),
        ]).catch((err) => {
          pending.catch(() => {});
          throw err;
        })
      : await pending;
    return {
      rows: normalizeRows(result.rows ?? [], result.fields),
      rowCount: result.rowCount ?? 0,
    };
  }

  async query<T = any>(sql: string, params?: unknown[], opts?: AsyncQueryOptions): Promise<T[]> {
    this.assertOpen();
    const { rows } = await this.execute(this.pool, sql, params, opts);
    return rows as T[];
  }

  async get<T = any>(
    sql: string,
    params?: unknown[],
    opts?: AsyncQueryOptions,
  ): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params, opts);
    return rows[0];
  }

  async run(sql: string, params?: unknown[], opts?: AsyncQueryOptions): Promise<SqlRunResult> {
    this.assertOpen();
    const { rowCount } = await this.execute(this.pool, sql, params, opts);
    // No lastInsertRowid: PostgreSQL has no rowid; converted code that
    // needs an id must use RETURNING, exactly as on the sync bridge.
    return { changes: rowCount };
  }

  async exec(sql: string): Promise<void> {
    this.assertOpen();
    // Parameterless: sent as-is (no placeholder rewriting — DDL may
    // legitimately contain '?' inside literals, and pg runs the whole
    // multi-statement string when no values are bound). Deliberately
    // no default query_timeout (lat1432): exec is the DDL/long-op
    // escape hatch, never a request-path read.
    await this.pool.query({ text: sql });
  }

  async withTransaction<T>(
    fn: (tx: AsyncSqlDatabase) => Promise<T>,
    opts?: AsyncTransactionOptions,
  ): Promise<T> {
    this.assertOpen();
    const client = await this.pool.connect();
    let released = false;
    const release = (err?: Error) => {
      if (released) return;
      released = true;
      client.release(err);
    };
    // Transaction control statements carry the same default bound as
    // ordinary queries (lat1432): a socket wedging on BEGIN/COMMIT/
    // ROLLBACK must not pin the pinned client — and the request —
    // forever. On expiry pg destroys the client and the existing
    // release(err) path discards it.
    const control = async (text: string) => {
      const queryTimeout = this.resolveQueryTimeout();
      await client.query({
        text,
        ...(queryTimeout ? { query_timeout: queryTimeout } : {}),
      });
    };
    try {
      await control('BEGIN');
      if (opts?.statementTimeoutMs && opts.statementTimeoutMs > 0) {
        // SET LOCAL is transaction-scoped, so it is safe under
        // transaction-mode pooling (unlike a startup parameter).
        const ms = Math.floor(opts.statementTimeoutMs);
        await control(`SET LOCAL statement_timeout = ${ms}`);
      }
      const tx: AsyncSqlDatabase = {
        dialect: 'postgres',
        query: async <R = any>(sql: string, params?: unknown[], qOpts?: AsyncQueryOptions) =>
          (await this.execute(client, sql, params, qOpts)).rows as R[],
        get: async <R = any>(sql: string, params?: unknown[], qOpts?: AsyncQueryOptions) =>
          (await this.execute(client, sql, params, qOpts)).rows[0] as R | undefined,
        run: async (sql: string, params?: unknown[], qOpts?: AsyncQueryOptions) => ({
          changes: (await this.execute(client, sql, params, qOpts)).rowCount,
        }),
        exec: async (sql: string) => {
          await client.query({ text: sql });
        },
        withTransaction: async () => {
          throw new Error(
            'Nested withTransaction is not supported; use the tx handle (savepoints are a later stage)',
          );
        },
        close: async () => {
          throw new Error('Cannot close the pool from inside a transaction');
        },
      };
      const result = await fn(tx);
      await control('COMMIT');
      release();
      return result;
    } catch (err) {
      try {
        await control('ROLLBACK');
        release();
      } catch {
        // Rollback itself failed: the connection state is unknown, so
        // destroy the client instead of returning it to the pool.
        release(err instanceof Error ? err : new Error(String(err)));
      }
      throw err;
    }
  }

  poolStats(): AsyncPoolStats {
    return {
      total: this.pool.totalCount ?? 0,
      idle: this.pool.idleCount ?? 0,
      waiting: this.pool.waitingCount ?? 0,
    };
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = this.pool.end();
    return this.closePromise;
  }
}
