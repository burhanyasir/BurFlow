import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { createHealthRoutes } from '../routes/health';

// Team4 ops gates: migration 025 must be verifiable read-only from
// /health/detailed (version strings only), unknown stays null.
async function detailed(db: Database.Database): Promise<any> {
  const app = express();
  app.use(createHealthRoutes(db as any));
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      http.get({ hostname: '127.0.0.1', port, path: '/health/detailed' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
      }).on('error', reject);
    });
  });
}

describe('health detailed migration status', () => {
  let db: Database.Database;
  afterEach(() => { try { db.close(); } catch {} });

  it('reports 025 applied + latest version', async () => {
    db = new Database(':memory:');
    db.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, name TEXT, applied_at TEXT)");
    db.exec("INSERT INTO schema_migrations VALUES ('024','a',NULL),('025','b',NULL)");
    const body = await detailed(db);
    expect(body.checks.migrations).toEqual({ latestApplied: '025', qualityTurns025Applied: true });
  });

  it('reports false before 025, null when table absent', async () => {
    db = new Database(':memory:');
    db.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, name TEXT, applied_at TEXT)");
    db.exec("INSERT INTO schema_migrations VALUES ('024','a',NULL)");
    expect((await detailed(db)).checks.migrations.qualityTurns025Applied).toBe(false);
    db.exec('DROP TABLE schema_migrations');
    expect((await detailed(db)).checks.migrations).toEqual({ latestApplied: null, qualityTurns025Applied: null });
  });
});
