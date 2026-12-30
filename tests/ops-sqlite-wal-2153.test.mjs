/**
 * Ops 2153: remaining direct SQLite opens audit.
 *
 * Engine prod opens are all covered (saas-api knowledge ops1953,
 * orchestrator five ops2053, saas-core createDatabase). The last two
 * direct better-sqlite3 opens in a runnable server path are the legacy
 * root server (package.json main server.js, `start:prod`):
 *   - lib/agency/db.js        WAL + foreign_keys only
 *   - lib/website-scanner.js  WAL only (foreign_keys OFF despite the
 *                             REFERENCES clause on website_scan_pages)
 * Neither set busy_timeout / synchronous / temp_store /
 * journal_size_limit (SQLite default -1: WAL stuck at burst
 * high-water mark for the process lifetime), neither ran a periodic
 * PASSIVE checkpoint (autocheckpoint fires only on later writes), and
 * server.js had no SIGTERM/SIGINT handler at all, so a deploy stop
 * left both WALs un-checkpointed and in-flight requests cut.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { describe, it, expect, afterAll } from 'vitest';

const require = createRequire(import.meta.url);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops2153-'));
process.env.AGENCY_DB_PATH = path.join(tmpDir, 'agency.db');
process.env.WEBSITE_SCANNER_DB_PATH = path.join(tmpDir, 'website-scanner.sqlite');

const agencyDb = require('../lib/agency/db.js');
const scanner = require('../lib/website-scanner.js');

function expectWalConfig(db) {
  expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
  expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  expect(db.pragma('synchronous', { simple: true })).toBe(1); // NORMAL
  expect(db.pragma('temp_store', { simple: true })).toBe(2); // MEMORY
  expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  expect(db.pragma('journal_size_limit', { simple: true })).toBe(64 * 1024 * 1024);
}

afterAll(() => {
  try { agencyDb.close(); } catch { /* already closed */ }
  try { scanner.closeDefaultScannerService?.(); } catch { /* already closed */ }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('ops 2153 legacy SQLite WAL maintenance', () => {
  it('agency db opens with the full WAL configuration', () => {
    expectWalConfig(agencyDb.getDb());
  });

  it('website-scanner service opens with the full WAL configuration and enforces FKs', () => {
    const service = scanner.createWebsiteScannerService({
      dbPath: path.join(tmpDir, 'scanner-instance.sqlite'),
    });
    try {
      expect(service.db).toBeTruthy();
      expectWalConfig(service.db);
      expect(() =>
        service.db
          .prepare(
            "INSERT INTO website_scan_pages (page_id, scan_id, tenant_id, url, content_hash, extracted, created_at) VALUES ('p1', 'no-such-scan', 't1', 'https://example.com/', 'h', '{}', '2026-12-29')",
          )
          .run(),
      ).toThrow(/FOREIGN KEY/);
    } finally {
      service.close();
    }
  });

  it('shared helper checkpoints periodically and stops cleanly', async () => {
    const { configureSqliteWalConnection, startSqliteWalCheckpointing } =
      require('../lib/sqlite-wal.js');
    const Database = require('better-sqlite3');
    const db = new Database(path.join(tmpDir, 'helper.db'));
    configureSqliteWalConnection(db);
    expectWalConfig(db);
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare("INSERT INTO t (v) VALUES ('x')").run();
    const handle = startSqliteWalCheckpointing(db, { initialDelayMs: 10, intervalMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 90));
    const status = handle.status();
    expect(status.attempts).toBeGreaterThanOrEqual(1);
    expect(status.consecutiveFailures).toBe(0);
    expect(status.lastCheckpointAt).toBeTruthy();
    handle.stop();
    db.close();
  });

  it('agency close() is idempotent and getDb() reopens configured', () => {
    agencyDb.close();
    agencyDb.close();
    expectWalConfig(agencyDb.getDb());
  });

  it('server.js shuts down gracefully, closing both SQLite stores', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'server.js'), 'utf8');
    expect(source).toContain("process.on('SIGTERM'");
    expect(source).toContain("process.on('SIGINT'");
    expect(source).toContain('closeDefaultScannerService');
    expect(source).toMatch(/agencyDb\.close|require\(["']\.\/lib\/agency\/db["']\)\.close/);
  });
});
