-- Migration 031: typed-plan per-tenant mode override (Phase 4 prep,
-- 2027-01-01).
--
-- tenant_feature_flag_overrides (029) stored only a boolean
-- `enabled`, which cannot express the typed-plan mode
-- off|shadow|live (spec §5.6). This adds a nullable `value` column:
-- the honoured reader (packages/saas-core/src/catalogue/
-- typed-plan-mode.ts) reads the row with flag_key='typed_plan_mode'
-- and resolves tenant value > BURFLOW_TYPED_PLAN_MODE env >
-- default(off). NULL value (every pre-031 row, incl. boolean-only
-- overrides) = no mode override, so existing rows keep today's
-- behaviour exactly. Additive only; idempotent so a partially
-- applied/manual schema re-migrates safely. SQLite mirrors this in
-- db/database.ts (CREATE TABLE value column + ALTER ensure), and
-- owner-admin lazily ensures the same column so a deploy ahead of
-- this migration still works; the chat reader fail-safes to env
-- when the column is absent. Live cutover is NOT enabled by this
-- migration: mode=live still fail-safes to shadow in code until
-- the Phase 4 canary gate.
CREATE TABLE IF NOT EXISTS tenant_feature_flag_overrides (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  value TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, flag_key)
);

ALTER TABLE tenant_feature_flag_overrides
  ADD COLUMN IF NOT EXISTS value TEXT;

-- Only the typed-plan row is mode-constrained; other flags may
-- carry free-form values later without a schema change.
ALTER TABLE tenant_feature_flag_overrides
  DROP CONSTRAINT IF EXISTS tenant_feature_flag_overrides_value_check;
ALTER TABLE tenant_feature_flag_overrides
  ADD CONSTRAINT tenant_feature_flag_overrides_value_check CHECK (
    value IS NULL
    OR flag_key <> 'typed_plan_mode'
    OR value IN ('off', 'shadow', 'live')
  );
