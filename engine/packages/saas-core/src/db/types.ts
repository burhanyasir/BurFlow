/**
 * The database seam: a minimal, structural subset of the better-sqlite3 API
 * that both backends satisfy.
 *
 * - SQLite: the raw better-sqlite3 Database instance already conforms (it has
 *   prepare/get/all/run, exec, transaction, close) — no wrapper needed, so
 *   existing behavior is byte-for-byte unchanged.
 * - PostgreSQL: `PgDatabase` (the sync worker bridge) implements this same
 *   surface, so every repository works against either backend without edits.
 *
 * `dialect` is optional so untagged better-sqlite3 instances still satisfy the
 * interface; use `isPostgresDatabase()` to branch on the active backend.
 */

export type DatabaseDialect = 'sqlite' | 'postgres';

export interface SqlRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

export interface SqlStatement {
  get(...params: unknown[]): any;
  all(...params: unknown[]): any[];
  run(...params: unknown[]): SqlRunResult;
}

export interface SqlDatabase {
  readonly dialect?: DatabaseDialect;
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
  transaction<T = any>(fn: (...params: any[]) => T): (...params: any[]) => T;
  close(): void;
}

export function isPostgresDatabase(db: SqlDatabase): boolean {
  return db.dialect === 'postgres';
}

/**
 * Async seam (stage 1 of the pool migration): the non-blocking counterpart
 * of `SqlDatabase`, living BESIDE the sync bridge while call sites convert
 * package by package. SQL is written once in the same SQLite-style `?`
 * placeholder dialect the repositories already use; the PostgreSQL pool
 * implementation rewrites placeholders, the SQLite wrapper passes them
 * through, so one converted call site serves both backends.
 *
 * Rules for converted code (the failure modes this seam must not create):
 * - Every call returns a promise — a dropped `await` is a silent lost
 *   write. Converted packages should enable no-floating-promises lint.
 * - `withTransaction` pins ONE connection for the whole callback. Never
 *   hold it across LLM/network calls; keep transactions short.
 * - During the dual-seam period, one logical transaction must not mix
 *   sync-bridge writes and async-pool writes — they are different
 *   connections and cannot commit/roll back together.
 * - Concurrent requests truly interleave on this seam: anything the sync
 *   bridge accidentally serialised (quota counters, upsert-by-session,
 *   job claiming) must rely on DB constraints / conditional updates.
 */
export interface AsyncQueryOptions {
  /**
   * Client-side bound for this one query. On PostgreSQL an explicit
   * positive value is the caller's TOTAL bound — pool queue wait plus
   * execution (lat1653) — and also maps to node-postgres
   * `query_timeout` (the client is destroyed on expiry, so a wedged
   * query cannot pin a pooled connection forever); it is NOT sent
   * as a startup parameter, which transaction-mode poolers can reject.
   * The SQLite wrapper cannot preempt a running statement and ignores it.
   * Omitted: the pool's default bound applies (lat1432 — request-path
   * repository calls pass nothing and must not await a wedged cold-wake
   * socket forever). Explicit positive wins; `null`/`0` opts out for a
   * genuinely long operation.
   */
  timeoutMs?: number | null;
}

export interface AsyncTransactionOptions {
  /** PostgreSQL `SET LOCAL statement_timeout` inside the transaction. */
  statementTimeoutMs?: number;
}

export interface AsyncPoolStats {
  total: number;
  idle: number;
  waiting: number;
}

export interface AsyncSqlDatabase {
  readonly dialect: DatabaseDialect;
  /** All rows for a SELECT (or RETURNING) statement. */
  query<T = any>(sql: string, params?: unknown[], opts?: AsyncQueryOptions): Promise<T[]>;
  /** First row, or undefined when the statement returns none. */
  get<T = any>(sql: string, params?: unknown[], opts?: AsyncQueryOptions): Promise<T | undefined>;
  /** INSERT/UPDATE/DELETE; `changes` mirrors the sync run result. */
  run(sql: string, params?: unknown[], opts?: AsyncQueryOptions): Promise<SqlRunResult>;
  /** Parameterless (possibly multi-statement) SQL, e.g. DDL in tests. */
  exec(sql: string): Promise<void>;
  /**
   * Run `fn` inside one transaction on one pinned connection: COMMIT on
   * success, ROLLBACK and rethrow on any error. Use the `tx` handle for
   * every statement inside — the outer handle is a different connection
   * (PostgreSQL) or would deadlock the serialising wrapper (SQLite).
   */
  withTransaction<T>(
    fn: (tx: AsyncSqlDatabase) => Promise<T>,
    opts?: AsyncTransactionOptions,
  ): Promise<T>;
  /** Pool occupancy when the backend has one (PostgreSQL); else undefined. */
  poolStats?(): AsyncPoolStats;
  close(): Promise<void>;
}
