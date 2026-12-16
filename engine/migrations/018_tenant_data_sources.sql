-- 018: Tenant external-database connectors (DB-connector MVP).
-- A tenant admin registers a read-only external database (Postgres/MySQL);
-- allowlisted tables are synced into tenant_synced_records and the chat
-- agent answers visitor questions from those synced records. The raw
-- connection string is NEVER stored: only its encrypted form
-- (encrypted_connection_string, encrypted by the app layer before insert).
--
-- Style follows 001/011: TEXT application-generated ids, TEXT ISO
-- timestamps, JSON-as-TEXT, FKs with ON DELETE CASCADE, named indexes.

CREATE TABLE IF NOT EXISTS tenant_data_sources (
  id                          TEXT PRIMARY KEY,
  tenant_id                   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name                        TEXT NOT NULL,
  dialect                     TEXT NOT NULL CHECK (dialect IN ('postgres','mysql')),
  encrypted_connection_string TEXT NOT NULL,
  allowlist_json              TEXT NOT NULL DEFAULT '[]',   -- JSON: allowlisted tables/columns
  sync_interval_minutes       INTEGER NOT NULL DEFAULT 60,
  last_sync_at                TEXT,                         -- ISO timestamp of last sync attempt
  last_sync_status            TEXT CHECK (last_sync_status IN ('pending','running','ok','success','error')),
  last_sync_error             TEXT,                         -- sanitized error (never a connection string)
  created_at                  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_tenant_data_sources_tenant
  ON tenant_data_sources(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_data_sources_tenant_created
  ON tenant_data_sources(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS tenant_synced_records (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  data_source_id TEXT NOT NULL REFERENCES tenant_data_sources(id) ON DELETE CASCADE,
  table_name     TEXT NOT NULL,
  record_key     TEXT NOT NULL,                             -- primary-key value of the source row
  title          TEXT NOT NULL DEFAULT '',
  fields_json    TEXT NOT NULL DEFAULT '{}',                -- JSON: allowlisted column values
  chunk_text     TEXT NOT NULL DEFAULT '',                  -- searchable text built from the row
  synced_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, data_source_id, table_name, record_key)
);

CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_tenant
  ON tenant_synced_records(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_source
  ON tenant_synced_records(tenant_id, data_source_id);
CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_tenant_table
  ON tenant_synced_records(tenant_id, table_name);
CREATE INDEX IF NOT EXISTS idx_tenant_synced_records_synced_at
  ON tenant_synced_records(tenant_id, synced_at);
