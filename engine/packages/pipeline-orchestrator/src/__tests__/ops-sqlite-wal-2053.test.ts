import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SqliteDedupStore } from '@conversation-engine/dedup-store';
import { SqliteSessionStore } from '@conversation-engine/session-store';
import { SqliteTenantRegistry } from '@conversation-engine/tenant-registry';
import { AdminStore } from '../admin-store';

/**
 * Ops 2053: the pipeline-orchestrator runs in prod as a sibling process
 * (scripts/start-prod.js spawns it beside saas-api) and opens FIVE
 * SQLite files — tenant-registry.db, sessions.db, admin.db, dedup.db
 * and knowledge.db. Every open set journal_mode=WAL + busy_timeout
 * only (the residual named in hunt-1953-ops, which fixed the saas-api
 * knowledge db): no journal_size_limit (SQLite default -1, so each
 * WAL file stayed at its burst high-water mark for the process
 * lifetime), no checkpoint interval (autocheckpoint fires only on
 * later writes), foreign_keys left OFF despite REFERENCES clauses,
 * and graceful shutdown closed NONE of the five — SIGTERM left every
 * WAL un-checkpointed on disk.
 */

const dirs: string[] = [];
const closers: Array<() => void> = [];

function tmpDbPath(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ops2053-'));
  dirs.push(dir);
  return join(dir, name);
}

function pragmaValue(db: any, name: string): unknown {
  const rows = db.pragma(name) as Array<Record<string, unknown>>;
  return rows[0] ? Object.values(rows[0])[0] : undefined;
}

afterEach(() => {
  for (const close of closers.splice(0)) { try { close(); } catch { /* noop */ } }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('orchestrator SQLite WAL configuration (ops 2053)', () => {
  it.each([
    ['dedup', () => new SqliteDedupStore(tmpDbPath('dedup.db'))],
    ['session', () => new SqliteSessionStore(tmpDbPath('sessions.db'))],
    ['tenant-registry', () => new SqliteTenantRegistry(tmpDbPath('tenant-registry.db'))],
    ['admin', () => new AdminStore(tmpDbPath('admin.db'))],
  ])('%s store caps WAL growth and enables FK/sync/temp pragmas', (_name, make) => {
    const store: any = make();
    closers.push(() => store.close());
    expect(pragmaValue(store.db, 'journal_size_limit')).toBe(64 * 1024 * 1024);
    expect(pragmaValue(store.db, 'foreign_keys')).toBe(1);
    expect(pragmaValue(store.db, 'synchronous')).toBe(1); // NORMAL
    expect(pragmaValue(store.db, 'temp_store')).toBe(2); // MEMORY
    expect(pragmaValue(store.db, 'busy_timeout')).toBe(5000);
  });

  it('shared helper checkpoints on an interval and close-all is best-effort', async () => {
    const core: any = await import('@conversation-engine/core-types');
    expect(typeof core.configureSqliteWalConnection).toBe('function');
    expect(typeof core.startSqliteWalCheckpointing).toBe('function');
    expect(typeof core.closeSqliteStoresBestEffort).toBe('function');

    const Database = (await import('better-sqlite3')).default;
    const path = tmpDbPath('knowledge.db');
    const db = new Database(path);
    closers.push(() => db.close());
    core.configureSqliteWalConnection(db);
    expect(pragmaValue(db, 'journal_size_limit')).toBe(64 * 1024 * 1024);
    db.pragma('wal_autocheckpoint = 0');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)');
    const insert = db.prepare('INSERT INTO t (body) VALUES (?)');
    const body = 'x'.repeat(4096);
    db.transaction(() => { for (let i = 0; i < 200; i++) insert.run(body); })();
    expect(existsSync(`${path}-wal`) && statSync(`${path}-wal`).size).toBeGreaterThan(0);

    const handle = core.startSqliteWalCheckpointing(db, { initialDelayMs: 10, intervalMs: 60_000 });
    closers.push(() => handle.stop());
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && handle.status().attempts === 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(handle.status().attempts).toBeGreaterThan(0);
    expect(handle.status().totalCheckpointedFrames).toBeGreaterThan(0);
    handle.stop();

    // One throwing close must not strand the remaining stores.
    const closed: string[] = [];
    const errors: string[] = [];
    core.closeSqliteStoresBestEffort(
      [
        { name: 'a', close: () => { closed.push('a'); } },
        { name: 'b', close: () => { throw new Error('boom'); } },
        { name: 'c', close: () => { closed.push('c'); } },
      ],
      (name: string) => errors.push(name),
    );
    expect(closed).toEqual(['a', 'c']);
    expect(errors).toEqual(['b']);
  });

  it('server.ts wires knowledge.db through the helper and closes every store on shutdown', () => {
    const src = readFileSync(join(__dirname, '..', 'server.ts'), 'utf8');
    expect(src).toContain('configureSqliteWalConnection(knowledgeDb)');
    expect(src).toContain('startSqliteWalCheckpointing(knowledgeDb)');
    expect(src).toContain('closeSqliteStoresBestEffort');
    for (const name of ['tenantRegistry', 'sessionStore', 'adminStore', 'dedupStore', 'knowledgeDb']) {
      expect(src).toContain(name);
    }
    // The close-all must run on the drained path before exit, not only
    // be defined: it appears inside the shutdown function body.
    const shutdownBody = src.slice(src.indexOf('function shutdown'));
    expect(shutdownBody).toContain('closeSqliteStoresBestEffort');
  });
});
