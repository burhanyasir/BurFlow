/**
 * Async wrapper over the synchronous SQLite `SqlDatabase`, so converted
 * call sites run through ONE code path on both dialects (PostgreSQL pool
 * in production, SQLite locally / in tests).
 *
 * Honest limits: better-sqlite3 statements still execute synchronously
 * under the hood, so a slow statement still occupies the event loop for
 * its own duration — this wrapper buys API parity, not concurrency. That
 * is fine for local/dev; production concurrency comes from PgPoolDatabase.
 *
 * Serialisation: every operation runs through a promise-chain mutex.
 * Without it, an awaited transaction callback would let unrelated
 * statements interleave INSIDE the open transaction on the single SQLite
 * connection (they would silently join it and commit/roll back with it).
 * `withTransaction` therefore holds the mutex for the whole callback and
 * the `tx` handle bypasses it. Using the OUTER handle inside a
 * transaction callback deadlocks by design — use `tx`.
 */
import type {
  AsyncSqlDatabase,
  AsyncTransactionOptions,
  SqlDatabase,
  SqlRunResult,
} from './types';

export interface AsyncSqliteOptions {
  /**
   * Close the wrapped sync database when this wrapper closes. Default
   * false: in the API process the wrapper shares the primary sync
   * database, which the sync seam still owns and closes itself.
   */
  closeUnderlying?: boolean;
}

export class AsyncSqliteDatabase implements AsyncSqlDatabase {
  readonly dialect = 'sqlite' as const;

  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly db: SqlDatabase,
    private readonly opts: AsyncSqliteOptions = {},
  ) {}

  private enqueue<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    // Keep the chain alive after a failure without swallowing it for the
    // caller: `run` still rejects to whoever awaited this operation.
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Async SQLite database is closed');
  }

  // Direct (mutex-bypassing) statement runners. Only safe inside
  // withTransaction, where the mutex is already held.
  private directQuery(sql: string, params?: unknown[]): any[] {
    return this.db.prepare(sql).all(...(params ?? []));
  }

  private directRun(sql: string, params?: unknown[]): SqlRunResult {
    const result = this.db.prepare(sql).run(...(params ?? []));
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  }

  async query<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
    this.assertOpen();
    return this.enqueue(() => this.directQuery(sql, params) as T[]);
  }

  async get<T = any>(sql: string, params?: unknown[]): Promise<T | undefined> {
    this.assertOpen();
    return this.enqueue(() => this.db.prepare(sql).get(...(params ?? [])) as T | undefined);
  }

  async run(sql: string, params?: unknown[]): Promise<SqlRunResult> {
    this.assertOpen();
    return this.enqueue(() => this.directRun(sql, params));
  }

  async exec(sql: string): Promise<void> {
    this.assertOpen();
    return this.enqueue(() => {
      this.db.exec(sql);
    });
  }

  async withTransaction<T>(
    fn: (tx: AsyncSqlDatabase) => Promise<T>,
    _opts?: AsyncTransactionOptions,
  ): Promise<T> {
    this.assertOpen();
    // statementTimeoutMs is PostgreSQL-only; SQLite has no equivalent
    // per-transaction bound and the option is ignored here.
    return this.enqueue(async () => {
      this.db.exec('BEGIN');
      const tx: AsyncSqlDatabase = {
        dialect: 'sqlite',
        query: async <R = any>(sql: string, params?: unknown[]) =>
          this.directQuery(sql, params) as R[],
        get: async <R = any>(sql: string, params?: unknown[]) =>
          this.db.prepare(sql).get(...(params ?? [])) as R | undefined,
        run: async (sql: string, params?: unknown[]) => this.directRun(sql, params),
        exec: async (sql: string) => {
          this.db.exec(sql);
        },
        withTransaction: async () => {
          throw new Error(
            'Nested withTransaction is not supported; use the tx handle (savepoints are a later stage)',
          );
        },
        close: async () => {
          throw new Error('Cannot close the database from inside a transaction');
        },
      };
      try {
        const result = await fn(tx);
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Preserve the original error; a failed rollback here means the
          // connection was already out of the transaction.
        }
        throw err;
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // Drain queued operations before closing the underlying handle.
    await this.chain;
    if (this.opts.closeUnderlying) this.db.close();
  }
}
