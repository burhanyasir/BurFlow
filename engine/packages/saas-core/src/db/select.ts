/**
 * Primary SaaS database selection — shared by saas-api and pipeline-orchestrator
 * so both services always talk to the SAME database backend:
 *
 *   DATABASE_URL set → PostgreSQL via `PgDatabase` (production/Neon).
 *   otherwise       → SQLite at `sqlitePath` (local/test fallback).
 *
 * Exactly one backend is ever active and DATABASE_URL always wins. In
 * production, DATABASE_URL is MANDATORY — a production process must never
 * silently fall back to SQLite for the primary SaaS database (that could make
 * production look healthy while writing to the wrong database).
 *
 * The app never auto-migrates: use `assertSaaSMigrationsApplied` to fail
 * loudly when a PostgreSQL database has not been migrated, and run
 * `npm run db:migrate` as an explicit deployment step.
 */
import { createDatabase } from './database';
import { PgDatabase } from './pg/pg-database';
import { PgPoolDatabase } from './pg/pg-pool';
import { AsyncSqliteDatabase } from './async-sqlite';
import type { AsyncSqlDatabase, SqlDatabase } from './types';
import { isPostgresDatabase } from './types';

export interface CreatePrimaryDatabaseOptions {
  /** postgres:// or postgresql:// URL. When present, PostgreSQL is used. */
  databaseUrl?: string;
  /** Local SQLite fallback path — used ONLY when databaseUrl is absent. */
  sqlitePath: string;
  /**
   * Anything other than explicit 'development'/'test' (including unset
   * or typo'd values) makes DATABASE_URL mandatory — no SQLite
   * fallback on a deployed box whose NODE_ENV was mistyped.
   */
  nodeEnv?: string;
  /** Test seam: inject a PgDatabase factory instead of constructing one. */
  pgFactory?: (url: string) => SqlDatabase;
  /** PgDatabase connection timeout (test seam, default 10s). */
  connectionTimeoutMillis?: number;
}

export function createPrimaryDatabase(opts: CreatePrimaryDatabaseOptions): SqlDatabase {
  const { sqlitePath } = opts;
  // Surrounding whitespace (pasted trailing newline) used to pass
  // preflight — which trims — then fail the postgres:// shape check
  // here and crash-loop boot; whitespace-only read as "set" and
  // crashed instead of the clear production-required error. Trim:
  // blank is unset (fail closed in production, SQLite locally).
  const databaseUrl = (opts.databaseUrl || '').trim() || undefined;

  const normalizedEnv = (opts.nodeEnv || '').trim().toLowerCase();
  if (normalizedEnv !== 'development' && normalizedEnv !== 'test' && !databaseUrl) {
    throw new Error(
      'DATABASE_URL is required in production (PostgreSQL; NODE_ENV is not explicit development/test). Refusing to start with the SQLite fallback for the primary SaaS database.',
    );
  }

  if (databaseUrl) {
    if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
      throw new Error('DATABASE_URL must be a postgres:// or postgresql:// URL.');
    }
    const makePg = opts.pgFactory ?? ((url: string) => new PgDatabase({ url }, { connectionTimeoutMillis: opts.connectionTimeoutMillis }));
    return makePg(databaseUrl);
  }

  return createDatabase(sqlitePath);
}

/**
 * Fail loudly when the primary database is PostgreSQL but has not been
 * migrated. No-op for SQLite (createDatabase applies the schema locally).
 * The application never auto-migrates on startup — migrations are an explicit
 * `npm run db:migrate` deployment step.
 */
/**
 * Latest migration this build's code depends on. Bump together with every
 * new file in engine/migrations — the migrations test asserts this matches
 * the highest version on disk, so the two cannot drift silently.
 */
export const LATEST_REQUIRED_MIGRATION = '025';

export function assertSaaSMigrationsApplied(db: SqlDatabase): void {
  if (!isPostgresDatabase(db)) return;
  let rows: { version?: string }[];
  try {
    // Checking only 001 (the previous behaviour) let a half-migrated
    // database start green and then fail per-request on columns/tables
    // from later migrations (google_sub, token_version, data sources…).
    // Require the full chain this build was shipped with: the runner
    // applies in order, so 001 + latest present implies the middle ran,
    // and a hole below latest is reported by db:migrate drift detection.
    rows = db.prepare(
      `SELECT version FROM schema_migrations WHERE version IN ('001', '${LATEST_REQUIRED_MIGRATION}')`,
    ).all() as { version?: string }[];
  } catch (err: any) {
    const msg = err?.message || String(err);
    if (msg.includes('does not exist') || msg.includes('no such table') || msg.includes('relation')) {
      throw new Error('BurFlow PostgreSQL database is not migrated. Run `npm run db:migrate` before starting the application.');
    }
    throw err;
  }
  const applied = new Set((rows || []).map((r) => r.version));
  if (!applied.has('001')) {
    throw new Error('BurFlow PostgreSQL database has no migrations recorded. Run `npm run db:migrate` before starting the application.');
  }
  if (!applied.has(LATEST_REQUIRED_MIGRATION)) {
    throw new Error(
      `BurFlow PostgreSQL database is behind this build (migration ${LATEST_REQUIRED_MIGRATION} not applied). ` +
      'Run `npm run db:migrate` before starting the application.',
    );
  }
}

/**
 * Async pool — default ON when DATABASE_URL is present, so production
 * (PostgreSQL) gets the non-blocking seam without a flag flip; the sync
 * bridge serialises every query behind one worker and is the chat
 * latency bottleneck. Opt out explicitly with
 * BURFLOW_ASYNC_DB_POOL=0/false/no/off. Without DATABASE_URL the pool
 * stays off unless opted in with BURFLOW_ASYNC_DB_POOL=1/true/yes/on
 * (local SQLite wrapper); an unrecognised explicit value stays off.
 *
 * Disabled returns null and opens NO extra connections: behaviour is
 * byte-for-byte the sync bridge alone. Enabled creates the async seam
 * BESIDE the sync primary, against the SAME database:
 *   DATABASE_URL set → PgPoolDatabase (pg.Pool, max from
 *                      BURFLOW_ASYNC_DB_POOL_MAX, default 5, clamped 1–10)
 *   otherwise        → AsyncSqliteDatabase wrapping the sync primary
 *                      (closeUnderlying false — the sync seam owns it)
 *
 * No logical transaction may span the two seams (different connections).
 */
export function isAsyncDbPoolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.BURFLOW_ASYNC_DB_POOL || '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
  if (raw !== '') return false;
  return Boolean((env.DATABASE_URL || '').trim());
}

export function asyncDbPoolMax(env: NodeJS.ProcessEnv = process.env): number {
  // Strict digits only (ops 1832): parseInt turned '3abc' into 3 and
  // '1e9' into 1, silently shrinking the pool the operator sized.
  // Junk is ignored for the default 5; a strict integer still clamps
  // 1-10. validate-env mirrors this exactly.
  const raw = (env.BURFLOW_ASYNC_DB_POOL_MAX || '').trim();
  if (!/^\d+$/.test(raw)) return 5;
  return Math.min(10, Math.max(1, Number(raw)));
}

export interface CreateAsyncDatabaseOptions {
  databaseUrl?: string;
  /** The sync primary; wrapped when there is no databaseUrl. */
  syncDb: SqlDatabase;
  env?: NodeJS.ProcessEnv;
  /** Test seam: inject an async factory instead of constructing one. */
  asyncFactory?: (url: string, max: number) => AsyncSqlDatabase;
}

/**
 * Returns null when disabled — callers keep the sync path. The URL may
 * come from opts.databaseUrl or env.DATABASE_URL; either one present
 * turns the pool on by default (see isAsyncDbPoolEnabled).
 */
export function createAsyncDatabase(opts: CreateAsyncDatabaseOptions): AsyncSqlDatabase | null {
  const env = opts.env ?? process.env;
  const databaseUrl = (opts.databaseUrl || env.DATABASE_URL || '').trim() || undefined;
  if (!isAsyncDbPoolEnabled({ ...env, DATABASE_URL: databaseUrl })) return null;

  if (databaseUrl) {
    if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
      throw new Error('DATABASE_URL must be a postgres:// or postgresql:// URL.');
    }
    const max = asyncDbPoolMax(env);
    if (opts.asyncFactory) return opts.asyncFactory(databaseUrl, max);
    return new PgPoolDatabase(databaseUrl, { max });
  }

  return new AsyncSqliteDatabase(opts.syncDb);
}
