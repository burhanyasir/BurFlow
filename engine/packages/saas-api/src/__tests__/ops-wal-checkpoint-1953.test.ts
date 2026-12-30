import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import {
  createDatabase,
  configureSqliteConnection,
  startWalCheckpointing,
  walCheckpointStatus,
  WAL_JOURNAL_SIZE_LIMIT_BYTES,
} from '@conversation-engine/saas-core';

// Ops 1953: the prod knowledge-pipeline SQLite file (knowledge-saas.db,
// the only SQLite file when the primary is PostgreSQL) was opened
// directly with journal_mode=WAL but no checkpoint interval, no
// journal_size_limit and no shutdown close — autocheckpoint only fires
// on later writes, the WAL file never shrank below its burst
// high-water mark, and checkpoint state was invisible in health.
// createDatabase's own checkpoint interval was additionally guarded by
// a module-global boolean, so only the first database in the process
// ever got one.

const dirs: string[] = [];
const handles: Array<{ stop: () => void }> = [];
const dbs: Array<{ close: () => void }> = [];

function tmpDbPath(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ops1953-'));
  dirs.push(dir);
  return join(dir, name);
}

function writeRows(db: Database.Database, rows: number): void {
  db.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, body TEXT)');
  const insert = db.prepare('INSERT INTO t (body) VALUES (?)');
  const body = 'x'.repeat(4096);
  db.transaction(() => {
    for (let i = 0; i < rows; i++) insert.run(body);
  })();
}

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => {
  for (const h of handles.splice(0)) { try { h.stop(); } catch { /* noop */ } }
  for (const db of dbs.splice(0)) { try { db.close(); } catch { /* noop */ } }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('WAL checkpoint maintenance (ops 1953)', () => {
  it('createDatabase caps WAL file growth with journal_size_limit', () => {
    const db = createDatabase(tmpDbPath('primary.db'));
    dbs.push(db);
    const limit = db.pragma('journal_size_limit', { simple: true }) as number;
    expect(limit).toBe(WAL_JOURNAL_SIZE_LIMIT_BYTES);
    expect(limit).toBeGreaterThan(0);
  });

  it('configureSqliteConnection applies the same WAL pragmas to a directly-opened db', () => {
    const db = new Database(tmpDbPath('knowledge.db'));
    dbs.push(db);
    configureSqliteConnection(db);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('journal_size_limit', { simple: true })).toBe(WAL_JOURNAL_SIZE_LIMIT_BYTES);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('interval checkpoint folds WAL frames without a later write', async () => {
    const path = tmpDbPath('knowledge.db');
    const db = new Database(path);
    dbs.push(db);
    configureSqliteConnection(db);
    // Disable autocheckpoint so only the interval can fold the WAL —
    // the prod burst-then-idle shape.
    db.pragma('wal_autocheckpoint = 0');
    writeRows(db, 200);
    const walPath = `${path}-wal`;
    expect(existsSync(walPath) && statSync(walPath).size).toBeGreaterThan(0);

    const handle = startWalCheckpointing(db, path, { intervalMs: 20, initialDelayMs: 10 });
    handles.push(handle);
    await waitFor(() => handle.status().lastCheckpointAt !== null);
    expect(handle.status().attempts).toBeGreaterThanOrEqual(1);
    expect(handle.status().consecutiveFailures).toBe(0);
    expect(handle.status().totalCheckpointedFrames).toBeGreaterThan(0);
    // journal_size_limit lets the checkpoint truncate the WAL back down.
    expect(statSync(walPath).size).toBeLessThanOrEqual(WAL_JOURNAL_SIZE_LIMIT_BYTES);
  });

  it('every database gets its own checkpoint interval (no process-global singleton)', async () => {
    const pathA = tmpDbPath('a.db');
    const pathB = tmpDbPath('b.db');
    const dbA = new Database(pathA); dbs.push(dbA);
    const dbB = new Database(pathB); dbs.push(dbB);
    configureSqliteConnection(dbA);
    configureSqliteConnection(dbB);
    writeRows(dbA, 10);
    writeRows(dbB, 10);
    const a = startWalCheckpointing(dbA, pathA, { intervalMs: 20, initialDelayMs: 10 });
    const b = startWalCheckpointing(dbB, pathB, { intervalMs: 20, initialDelayMs: 10 });
    handles.push(a, b);
    await waitFor(() => a.status().lastCheckpointAt !== null && b.status().lastCheckpointAt !== null);
    expect(walCheckpointStatus().databases).toBeGreaterThanOrEqual(2);
  });

  it('checkpoint failure degrades the aggregate status without leaking paths', async () => {
    const path = tmpDbPath('broken.db');
    const db = new Database(path);
    configureSqliteConnection(db);
    writeRows(db, 10);
    const handle = startWalCheckpointing(db, path, { intervalMs: 20, initialDelayMs: 10 });
    handles.push(handle);
    await waitFor(() => handle.status().lastCheckpointAt !== null);
    // Simulate a wedged connection: pragma throws while db still open.
    const original = db.pragma.bind(db);
    (db as any).pragma = (source: string, options?: unknown) => {
      if (String(source).includes('wal_checkpoint')) throw new Error('disk I/O error');
      return (original as any)(source, options);
    };
    await waitFor(() => handle.status().consecutiveFailures >= 1);
    const aggregate = walCheckpointStatus();
    expect(aggregate.status).toBe('degraded');
    expect(aggregate.maxConsecutiveFailures).toBeGreaterThanOrEqual(1);
    expect(aggregate.lastErrorAt).not.toBeNull();
    expect(JSON.stringify(aggregate)).not.toContain(path);
    expect(JSON.stringify(aggregate)).not.toContain('broken.db');
    dbs.push(db);
  });

  it('stop() halts ticks and unregisters; a closed db self-stops silently', async () => {
    const path = tmpDbPath('stopped.db');
    const db = new Database(path);
    dbs.push(db);
    configureSqliteConnection(db);
    writeRows(db, 10);
    const before = walCheckpointStatus().databases;
    const handle = startWalCheckpointing(db, path, { intervalMs: 15, initialDelayMs: 10 });
    await waitFor(() => handle.status().attempts >= 1);
    handle.stop();
    const attemptsAtStop = handle.status().attempts;
    await new Promise((r) => setTimeout(r, 60));
    expect(handle.status().attempts).toBe(attemptsAtStop);
    expect(walCheckpointStatus().databases).toBe(before);

    // Closing without stop (shutdown path) must not record failures.
    const path2 = tmpDbPath('closed.db');
    const db2 = new Database(path2);
    configureSqliteConnection(db2);
    writeRows(db2, 10);
    const handle2 = startWalCheckpointing(db2, path2, { intervalMs: 15, initialDelayMs: 10 });
    handles.push(handle2);
    await waitFor(() => handle2.status().attempts >= 1);
    db2.close();
    await new Promise((r) => setTimeout(r, 60));
    expect(handle2.status().consecutiveFailures).toBe(0);
  });
});
