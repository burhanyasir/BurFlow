/**
 * Security96 (sup-0032): workspace/account deletion must not orphan
 * tenant rows in tables that carry a bare tenant_id with no FK
 * cascade. TenantRepository.delete already purges support tickets,
 * payment confirmations, subscription requests and billing events
 * for exactly this reason, but three later tables were never added:
 *
 *  - tenant_data_sources      (encrypted DB connection strings)
 *  - tenant_synced_records    (synced customer/order records)
 *  - conversation_quality_turns (visitor question text)
 *
 * Deleting tenant A must remove A's rows in all three, leave
 * tenant B's rows untouched, and stay a no-op when the tables do
 * not exist (fresh installs that never used those features).
 */
import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';

const NOW = new Date().toISOString();

function seedOrphanTables(db: any) {
  // Exact prod DDL shapes (db-connector.ts / knowledge-quality-store.ts):
  // bare tenant_id TEXT NOT NULL, no REFERENCES tenants(id).
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_data_sources (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
      dialect TEXT NOT NULL, encrypted_connection_string TEXT NOT NULL,
      allowlist_json TEXT NOT NULL DEFAULT '[]',
      sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
      last_sync_at TEXT, last_sync_status TEXT, last_sync_error TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tenant_synced_records (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      data_source_id TEXT NOT NULL, table_name TEXT NOT NULL,
      record_key TEXT NOT NULL, title TEXT NOT NULL,
      fields_json TEXT NOT NULL DEFAULT '{}',
      chunk_text TEXT NOT NULL DEFAULT '', synced_at TEXT NOT NULL,
      UNIQUE (tenant_id, data_source_id, table_name, record_key)
    );
    CREATE TABLE IF NOT EXISTS conversation_quality_turns (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, question TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'general',
      score INTEGER NOT NULL DEFAULT 100,
      flag_unavailable INTEGER NOT NULL DEFAULT 0,
      flag_decline_in_scope INTEGER NOT NULL DEFAULT 0,
      flag_wrong_price INTEGER NOT NULL DEFAULT 0,
      flag_leak INTEGER NOT NULL DEFAULT 0,
      is_knowledge_gap INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
}

function seedTenantRows(db: any, tenantId: string, label: string) {
  db.prepare(
    `INSERT INTO tenant_data_sources
       (id, tenant_id, name, dialect, encrypted_connection_string, created_at, updated_at)
     VALUES (?, ?, ?, 'postgres', ?, ?, ?)`,
  ).run(`src-${label}`, tenantId, `${label} db`, `ENC-SECRET-${label}`, NOW, NOW);
  db.prepare(
    `INSERT INTO tenant_synced_records
       (id, tenant_id, data_source_id, table_name, record_key, title, fields_json, chunk_text, synced_at)
     VALUES (?, ?, ?, 'customers', ?, ?, ?, ?, ?)`,
  ).run(
    `rec-${label}`, tenantId, `src-${label}`, `cust-${label}`,
    `${label} customer`, JSON.stringify({ email: `${label}@example.test` }),
    `${label} synced chunk`, NOW,
  );
  db.prepare(
    `INSERT INTO conversation_quality_turns
       (id, tenant_id, conversation_id, question, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(`qt-${label}`, tenantId, `conv-${label}`, `${label} visitor question`, NOW);
}

function counts(db: any, tenantId: string) {
  const one = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE tenant_id = ?`).get(tenantId) as any).c;
  return {
    sources: one('tenant_data_sources'),
    records: one('tenant_synced_records'),
    qualityTurns: one('conversation_quality_turns'),
  };
}

describe('security96: tenant deletion purges bare-tenant_id tables', () => {
  it('removes data sources, synced records and quality turns of the deleted tenant only', () => {
    const db: any = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const ownerA = userRepo.create({ email: 'a@security96.test', password: 'password123', name: 'A' });
    const ownerB = userRepo.create({ email: 'b@security96.test', password: 'password123', name: 'B' });
    const tenantA = tenantRepo.create({ name: 'Sec96 A', ownerId: ownerA.id });
    const tenantB = tenantRepo.create({ name: 'Sec96 B', ownerId: ownerB.id });

    seedOrphanTables(db);
    seedTenantRows(db, tenantA.id, 'a');
    seedTenantRows(db, tenantB.id, 'b');
    expect(counts(db, tenantA.id)).toEqual({ sources: 1, records: 1, qualityTurns: 1 });

    expect(tenantRepo.delete(tenantA.id)).toBe(true);

    // Nothing of A survives — least of all the encrypted connection string.
    expect(counts(db, tenantA.id)).toEqual({ sources: 0, records: 0, qualityTurns: 0 });
    const leftover = db.prepare(
      "SELECT COUNT(*) AS c FROM tenant_data_sources WHERE encrypted_connection_string LIKE 'ENC-SECRET-a%'",
    ).get() as any;
    expect(leftover.c).toBe(0);
    // B is untouched, tenant row included.
    expect(counts(db, tenantB.id)).toEqual({ sources: 1, records: 1, qualityTurns: 1 });
    expect(tenantRepo.findById(tenantB.id)).not.toBeNull();
    expect(tenantRepo.findById(tenantA.id)).toBeNull();
  });

  it('still deletes cleanly when those tables were never created', () => {
    const db: any = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const owner = userRepo.create({ email: 'c@security96.test', password: 'password123', name: 'C' });
    const tenant = tenantRepo.create({ name: 'Sec96 C', ownerId: owner.id });
    expect(tenantRepo.delete(tenant.id)).toBe(true);
    expect(tenantRepo.findById(tenant.id)).toBeNull();
  });
});
