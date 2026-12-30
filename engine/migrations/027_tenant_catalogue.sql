-- Migration 027: typed catalogue (Phase 1, dec30).
--
-- Permanent fix for the 3-vest class: price/pack facts stop being
-- KB chunk text re-parsed per chat turn (ranked retrieval, dump
-- budget and duplicate arbitration each able to drop the pack form)
-- and become typed rows written at scan/rescan time. The quote
-- engine (Phase 2) reads ONLY these rows: cheapest exact
-- combination in integer cents, conflict rows excluded, equation
-- returned. A form with two disagreeing prices is status='conflict'
-- until the owner resolves it — never a canonical guess.
--
-- form: 'single' | 'pack<N>' (pack2, pack3, ...) | 'service' |
-- 'menu'. Generic across business types: commerce packs, service /
-- treatment / course rows and menu dishes share one table; units
-- are derived from form in code (single/service/menu = 1).
-- price_cents is INTEGER minor units — money never floats here.
-- approved_by_owner rows are owner-resolved truth: a disagreeing
-- fresh scan row goes to conflict, the approved row stays active.
-- valid_until bounds sale-window rows; expired rows are excluded
-- from quotes by the reader, stale rows are superseded scans.
--
-- Tenant isolation follows the house pattern (no RLS anywhere in
-- this schema): every query binds tenant_id, enforced in
-- packages/saas-core/src/catalogue/catalogue-store.ts.
-- Idempotent so a partially-applied/manual schema re-migrates
-- safely. SQLite local/test schema is created by
-- ensureCatalogueSchema() in catalogue-store.ts (approved_by_owner
-- is INTEGER 0/1 there; the row mapper accepts both).
CREATE TABLE IF NOT EXISTS tenant_catalogue (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  title TEXT NOT NULL,
  form TEXT NOT NULL CHECK (
    form IN ('single', 'service', 'menu')
    OR form ~ '^pack[0-9]+$'
  ),
  variant TEXT,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency TEXT NOT NULL,
  compare_at_cents INTEGER CHECK (compare_at_cents IS NULL OR compare_at_cents >= 0),
  source_url TEXT,
  source_hash TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  valid_until TEXT,
  approved_by_owner BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'conflict', 'stale')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Quote read path: one tenant, one product, active rows only.
-- Indexed and outside the chat retrieval budget by design —
-- catalogue size must never compete with ranked KB chunks.
CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_product_status
  ON tenant_catalogue (tenant_id, product_id, status);
CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_status
  ON tenant_catalogue (tenant_id, status);
