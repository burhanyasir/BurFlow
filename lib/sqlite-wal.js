'use strict';

/**
 * Ops 2153: one WAL configuration for the legacy root server's SQLite
 * files (agency.db, website-scanner.sqlite) — the last direct
 * better-sqlite3 opens after the engine prod paths were covered
 * (saas-api knowledge ops1953, orchestrator five ops2053).
 *
 * This mirrors engine/packages/core-types/src/sqlite-connection.ts
 * (configureSqliteWalConnection / startSqliteWalCheckpointing /
 * closeSqliteStoresBestEffort). The legacy server is plain CommonJS
 * with no engine dependency, so it cannot import the TypeScript
 * helper; keep the pragma set, journal size limit and checkpoint
 * cadence in sync with core-types when either changes.
 */

const SQLITE_WAL_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

function configureSqliteWalConnection(db) {
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');
  db.pragma(`journal_size_limit = ${SQLITE_WAL_JOURNAL_SIZE_LIMIT_BYTES}`);
}

const DEFAULT_INITIAL_DELAY_MS = 30 * 1000;
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Periodic PASSIVE checkpoint per database handle. Timers are
 * unref'd (maintenance must never keep the process alive) and a
 * closed database self-stops instead of recording phantom failures
 * during shutdown/teardown.
 */
function startSqliteWalCheckpointing(db, opts) {
  const state = {
    attempts: 0,
    consecutiveFailures: 0,
    lastCheckpointAt: null,
    lastErrorAt: null,
    totalCheckpointedFrames: 0,
    lastBusyFrames: 0,
  };
  let stopped = false;
  let initialTimer = null;
  let intervalTimer = null;

  const stop = () => {
    stopped = true;
    if (initialTimer) clearTimeout(initialTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    initialTimer = null;
    intervalTimer = null;
  };

  const tick = () => {
    if (stopped) return;
    if (db.open === false) { stop(); return; }
    state.attempts += 1;
    try {
      const rows = db.pragma('wal_checkpoint(PASSIVE)');
      const row = Array.isArray(rows) ? rows[0] : undefined;
      const checkpointed = Number((row && row.checkpointed) || 0);
      const busy = Number((row && row.busy) || 0);
      if (Number.isFinite(checkpointed)) state.totalCheckpointedFrames += checkpointed;
      state.lastBusyFrames = Number.isFinite(busy) ? busy : 0;
      state.consecutiveFailures = 0;
      state.lastCheckpointAt = new Date().toISOString();
    } catch {
      if (db.open === false) { stop(); return; }
      state.consecutiveFailures += 1;
      state.lastErrorAt = new Date().toISOString();
    }
  };

  initialTimer = setTimeout(tick, (opts && opts.initialDelayMs) ?? DEFAULT_INITIAL_DELAY_MS);
  if (initialTimer.unref) initialTimer.unref();
  intervalTimer = setInterval(tick, (opts && opts.intervalMs) ?? DEFAULT_INTERVAL_MS);
  if (intervalTimer.unref) intervalTimer.unref();

  return { stop, status: () => ({ ...state }) };
}

/**
 * Close every store even if one throws — a failing close must not
 * strand the remaining databases with un-checkpointed WALs.
 */
function closeSqliteStoresBestEffort(stores, onError) {
  for (const store of stores) {
    try {
      store.close();
    } catch (err) {
      if (onError) onError(store.name, err);
    }
  }
}

module.exports = {
  SQLITE_WAL_JOURNAL_SIZE_LIMIT_BYTES,
  configureSqliteWalConnection,
  startSqliteWalCheckpointing,
  closeSqliteStoresBestEffort,
};
