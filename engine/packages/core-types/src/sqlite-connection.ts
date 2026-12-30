/**
 * Ops 2053: one WAL configuration for the pipeline-orchestrator's
 * SQLite files (tenant-registry, sessions, admin, dedup, knowledge).
 * The orchestrator runs in prod as a sibling process beside saas-api
 * (scripts/start-prod.js), but every one of its opens set
 * journal_mode=WAL + busy_timeout only — the residual named in
 * hunt-1953-ops after the saas-api knowledge db was fixed:
 *   - no journal_size_limit (SQLite default -1): each WAL file stayed
 *     at its burst high-water mark for the whole process lifetime;
 *   - no checkpoint interval: autocheckpoint fires only on later
 *     writes, so post-burst frames sat in the WAL indefinitely;
 *   - foreign_keys left OFF despite REFERENCES clauses in the schemas;
 *   - graceful shutdown closed none of the five databases, leaving
 *     every WAL un-checkpointed on disk.
 * These packages cannot import saas-core (dependency direction), so
 * the shared helper lives here in core-types — the one package every
 * store already depends on — behind a structural interface so
 * core-types itself takes no better-sqlite3 dependency.
 */

export interface SqlitePragmaConnection {
  pragma(sql: string): unknown;
  readonly open?: boolean;
}

export const SQLITE_WAL_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

export function configureSqliteWalConnection(db: SqlitePragmaConnection): void {
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');
  db.pragma(`journal_size_limit = ${SQLITE_WAL_JOURNAL_SIZE_LIMIT_BYTES}`);
}

export interface SqliteWalCheckpointStatus {
  attempts: number;
  consecutiveFailures: number;
  lastCheckpointAt: string | null;
  lastErrorAt: string | null;
  totalCheckpointedFrames: number;
  lastBusyFrames: number;
}

export interface SqliteWalCheckpointHandle {
  stop: () => void;
  status: () => SqliteWalCheckpointStatus;
}

const DEFAULT_INITIAL_DELAY_MS = 30 * 1000;
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Periodic PASSIVE checkpoint per database handle. Timers are
 * unref'd (maintenance must never keep the process alive) and a
 * closed database self-stops instead of recording phantom failures
 * during shutdown/teardown.
 */
export function startSqliteWalCheckpointing(
  db: SqlitePragmaConnection,
  opts?: { initialDelayMs?: number; intervalMs?: number },
): SqliteWalCheckpointHandle {
  const state: SqliteWalCheckpointStatus = {
    attempts: 0,
    consecutiveFailures: 0,
    lastCheckpointAt: null,
    lastErrorAt: null,
    totalCheckpointedFrames: 0,
    lastBusyFrames: 0,
  };
  let stopped = false;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;

  const stop = (): void => {
    stopped = true;
    if (initialTimer) clearTimeout(initialTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    initialTimer = null;
    intervalTimer = null;
  };

  const tick = (): void => {
    if (stopped) return;
    if (db.open === false) { stop(); return; }
    state.attempts += 1;
    try {
      const rows = db.pragma('wal_checkpoint(PASSIVE)') as
        Array<Record<string, unknown>> | undefined;
      const row = Array.isArray(rows) ? rows[0] : undefined;
      const checkpointed = Number(row?.checkpointed ?? 0);
      const busy = Number(row?.busy ?? 0);
      if (Number.isFinite(checkpointed)) state.totalCheckpointedFrames += checkpointed;
      state.lastBusyFrames = Number.isFinite(busy) ? busy : 0;
      state.consecutiveFailures = 0;
      state.lastCheckpointAt = new Date().toISOString();
    } catch {
      if ((db as { open?: boolean }).open === false) { stop(); return; }
      state.consecutiveFailures += 1;
      state.lastErrorAt = new Date().toISOString();
    }
  };

  initialTimer = setTimeout(tick, opts?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
  if (initialTimer.unref) initialTimer.unref();
  intervalTimer = setInterval(tick, opts?.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (intervalTimer.unref) intervalTimer.unref();

  return { stop, status: () => ({ ...state }) };
}

export interface NamedSqliteStore {
  name: string;
  close: () => void;
}

/**
 * Close every store even if one throws — a failing close must not
 * strand the remaining databases with un-checkpointed WALs.
 */
export function closeSqliteStoresBestEffort(
  stores: NamedSqliteStore[],
  onError?: (name: string, err: unknown) => void,
): void {
  for (const store of stores) {
    try {
      store.close();
    } catch (err) {
      if (onError) onError(store.name, err);
    }
  }
}
