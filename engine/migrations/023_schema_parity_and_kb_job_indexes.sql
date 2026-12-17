-- Migration 023: SQLite/PostgreSQL schema parity + kb_jobs hot-path indexes.
--
-- Parity gaps found by diffing the PostgreSQL migration chain against the
-- SQLite schema built in saas-core/src/db/database.ts:
--   * widget_configs.suggested_actions existed only on SQLite, so saving
--     suggested actions (WidgetConfigRepository.upsert) failed on the
--     production PostgreSQL backend with "column does not exist".
--   * messages.tokens_used / messages.cost_usd existed only on SQLite.
-- (The reverse gap, widget_configs.locale from 014 missing on SQLite, is
-- fixed in database.ts, which is the SQLite schema source.)
-- All statements are idempotent so a partially-applied/manual schema can
-- be re-migrated safely.
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS suggested_actions TEXT;
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS locale TEXT;
-- accent_color was missing on BOTH backends (repository writes it).
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS accent_color TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS tokens_used INTEGER DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS cost_usd NUMERIC DEFAULT 0;

-- kb_jobs queries that run per enqueue / dashboard poll:
--   dedupe:  WHERE tenant_id = ? AND website_url = ? AND status IN (...)
--   list:    WHERE tenant_id = ? ORDER BY created_at DESC
-- 011 only indexed status, tenant_id alone, and (status, next_retry_at).
CREATE INDEX IF NOT EXISTS idx_kb_jobs_tenant_status_created
  ON kb_jobs (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_kb_jobs_tenant_url_status
  ON kb_jobs (tenant_id, website_url, status);
