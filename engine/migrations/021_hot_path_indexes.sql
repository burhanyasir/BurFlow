-- Migration 021: hot-path indexes (load/concurrency batch).
-- Numbered 021 to avoid colliding with parallel batches' 019/020.
-- Each index backs a query that runs per chat turn, per auth check, or
-- per dashboard poll and previously had to scan (001 indexed tenant_id
-- alone, not these composite/expression lookups). Plain CREATE INDEX
-- (not CONCURRENTLY): migrations run in a transaction, and these tables
-- are still small; revisit if a table grows to where the brief write
-- lock matters.
CREATE INDEX IF NOT EXISTS idx_users_lower_email ON users (lower(email));
CREATE INDEX IF NOT EXISTS idx_users_verification_token ON users (verification_token);
CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users (reset_token);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens (token_hash);
CREATE INDEX IF NOT EXISTS idx_conversations_tenant_session ON conversations (tenant_id, session_id);
CREATE INDEX IF NOT EXISTS idx_conversations_tenant_agent ON conversations (tenant_id, assigned_agent_id);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_tenant_created ON kb_chunks (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kb_documents_kb ON kb_documents (knowledge_base_id);
CREATE INDEX IF NOT EXISTS idx_team_members_tenant_user ON team_members (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe_customer ON subscriptions (stripe_customer_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_paddle_customer ON subscriptions (paddle_customer_id);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_session ON leads (tenant_id, session_id);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_email ON leads (tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_unanswered_tenant_resolved_created ON unanswered_questions (tenant_id, resolved_at, created_at);
CREATE INDEX IF NOT EXISTS idx_handoff_tenant_status_created ON handoff_requests (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_retry ON webhook_deliveries (status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_analytics_tenant_occurred ON analytics_events (tenant_id, occurred_at);
