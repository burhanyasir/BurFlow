-- Migration 025: Competitor P0 Phase 1 — Knowledge gaps + Quality score.
--
-- Knowledge gaps reuse the existing unanswered_questions /
-- unanswered_question_clusters / knowledge_suggestions tables (no change).
-- The only new storage is per-turn quality flags so the owner dashboard can
-- show a per-chat quality badge and a weekly summary:
--   wrong-price / decline-in-scope / unavailable / leak, tenant-scoped.
-- Idempotent so a partially-applied/manual schema can be re-migrated safely.
-- SQLite local/test schema is created by ensureKnowledgeQualitySchema() in
-- saas-api/src/services/knowledge-quality/knowledge-quality-store.ts.
CREATE TABLE IF NOT EXISTS conversation_quality_turns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  question TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT 'general',
  score INTEGER NOT NULL DEFAULT 100,
  flag_unavailable INTEGER NOT NULL DEFAULT 0,
  flag_decline_in_scope INTEGER NOT NULL DEFAULT 0,
  flag_wrong_price INTEGER NOT NULL DEFAULT 0,
  flag_leak INTEGER NOT NULL DEFAULT 0,
  is_knowledge_gap INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Dashboard reads: weekly summary (tenant + time) and per-chat badge
-- (tenant + conversation). Both must stay tenant-scoped.
CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_created
  ON conversation_quality_turns (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_quality_turns_tenant_conversation
  ON conversation_quality_turns (tenant_id, conversation_id);

-- Ranked gap list joins clusters to unresolved questions per tenant.
CREATE INDEX IF NOT EXISTS idx_unanswered_tenant_cluster_resolved
  ON unanswered_questions (tenant_id, cluster_id, resolved_at);
