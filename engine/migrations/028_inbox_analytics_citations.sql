-- Migration 028: shared inbox + workflows + resolution analytics (comp-d).
--
-- Crisp-style triage on conversations (priority, snooze), an honest
-- resolution stamp (who closed it: ai|human, when, by whom) for
-- Intercom-style resolution analytics, and tenant-scoped inbox
-- workflow rules (condition -> action JSON, evaluated in code).
-- Idempotent; SQLite local/test schema mirrors this in database.ts.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS priority TEXT DEFAULT 'normal';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS snoozed_until TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolved_at TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolution TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolved_by TEXT;
CREATE INDEX IF NOT EXISTS idx_conversations_tenant_priority
  ON conversations(tenant_id, priority);
CREATE INDEX IF NOT EXISTS idx_conversations_tenant_resolved
  ON conversations(tenant_id, resolved_at);

CREATE TABLE IF NOT EXISTS inbox_workflow_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  conditions TEXT NOT NULL DEFAULT '{}',
  actions TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbox_workflows_tenant
  ON inbox_workflow_rules(tenant_id);
