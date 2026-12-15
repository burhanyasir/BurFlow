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
  private readonly statements = new Map<string, string>();
  private closed = false;
  private closePromise: Promise<void> | null = null;

  constructor(url: string, opts: PgPoolOptions = {}) {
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
        // Deliberately no statement_timeout / query_timeout defaults:
        // see the header note on pooler-rejected startup parameters.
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

  private async execute(
    runner: PgPoolLike | PgPoolClientLike,
    sql: string,
    params?: unknown[],
    opts?: AsyncQueryOptions,
  ): Promise<{ rows: any[]; rowCount: number }> {
    const result = await runner.query({
      text: this.rewrite(sql),
      values: normalizeParams(params),
      ...(opts?.timeoutMs && opts.timeoutMs > 0
        ? { query_timeout: Math.floor(opts.timeoutMs) }
        : {}),
    });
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
    // multi-statement string when no values are bound).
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
    try {
      await client.query({ text: 'BEGIN' });
      if (opts?.statementTimeoutMs && opts.statementTimeoutMs > 0) {
        // SET LOCAL is transaction-scoped, so it is safe under
        // transaction-mode pooling (unlike a startup parameter).
        const ms = Math.floor(opts.statementTimeoutMs);
        await client.query({ text: `SET LOCAL statement_timeout = ${ms}` });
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
      await client.query({ text: 'COMMIT' });
      release();
      return result;
    } catch (err) {
      try {
        await client.query({ text: 'ROLLBACK' });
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
