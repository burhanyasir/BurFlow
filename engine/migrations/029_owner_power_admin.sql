-- Migration 029: owner power admin (dashAB dec31).
--
-- 1. subscriptions.chat_limit_override: owner-set monthly chat cap
--    that replaces the plan limit in the quota guard. NULL = plan
--    limit (today's behaviour for every existing row).
-- 2. owner_announcements: platform announcements the owner posts to
--    all tenants or one tenant (audience = 'all' or a tenant id).
-- 3. tenant_feature_flag_overrides: per-tenant flag overrides the
--    owner records; global env flags are never flipped from the API.
-- 4. owner_audit_logs: platform-scope audit for owner actions.
--    audit_logs.tenant_id is NOT NULL REFERENCES tenants, so
--    platform actions (export, announcement to all) cannot land
--    there; tenant_id here is nullable and carries no FK so the
--    record survives tenant deletion.
-- Idempotent; SQLite local/test schema mirrors this in database.ts,
-- and owner-admin lazily ensures the same objects so a deploy that
-- has not run this migration yet still works.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS chat_limit_override INTEGER;

CREATE TABLE IF NOT EXISTS owner_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'all',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_owner_announcements_created
  ON owner_announcements(created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_feature_flag_overrides (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, flag_key)
);

CREATE TABLE IF NOT EXISTS owner_audit_logs (
  id TEXT PRIMARY KEY,
  actor_email TEXT,
  action TEXT NOT NULL,
  tenant_id TEXT,
  tenant_name TEXT,
  before_summary TEXT,
  after_summary TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_owner_audit_logs_created
  ON owner_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_owner_audit_logs_tenant
  ON owner_audit_logs(tenant_id);
