-- Migration 030: typed records (Phase 1 slice A, 2027-01-01).
--
-- Spec: goals/burflow-customer-ready-upgrade/hidden_files/
-- phase0-freeze-typed-spec-2027-01-01.md §2. tenant_catalogue
-- (027) becomes the storage family for all five record kinds —
-- product / service / plan / policy / booking-option — one row
-- per option, regrouped by the reader in
-- packages/saas-core/src/catalogue/typed-store.ts. Additive
-- only: four new columns, form CHECK widened (plan periods,
-- policy, booking-option), price_cents/currency nullable
-- (unpriced policy/booking/quote-only rows). Existing rows read
-- unchanged: kind backfills from form, confidence/source_kind
-- stay NULL for legacy rows (reader assigns labelled-record
-- defaults), payload NULL.
--
-- Money stays integer cents + ISO 4217 (validated in code;
-- legacy non-ISO rows from before that validation must not fail
-- this migration, so no currency CHECK here). approved_by_owner
-- keeps its name; ownerApproved is the logical alias (§2.9).
-- Tenant isolation follows the house pattern (no RLS): every
-- query binds tenant_id in typed-store.ts / catalogue-store.ts.
-- Idempotent so a partially-applied/manual schema re-migrates
-- safely. SQLite schema is ensured by ensureCatalogueSchema().

ALTER TABLE tenant_catalogue
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'product';
ALTER TABLE tenant_catalogue
  ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION;
ALTER TABLE tenant_catalogue
  ADD COLUMN IF NOT EXISTS source_kind TEXT;
ALTER TABLE tenant_catalogue
  ADD COLUMN IF NOT EXISTS payload TEXT;

-- Backfill kind for pre-typed rows (service/menu forms are
-- services; everything else was a product row).
UPDATE tenant_catalogue
   SET kind = 'service'
 WHERE form IN ('service', 'menu') AND kind = 'product';

-- Widen form CHECK: plan periods + policy + booking-option rows.
ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_form_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_form_check CHECK (
    form IN ('single', 'service', 'menu', 'monthly', 'annual',
             'one-time', 'policy', 'booking-option')
    OR form ~ '^pack[0-9]+$'
  );

-- Unpriced rows: policy statements, booking options without a
-- fee, quote-only services carry no price.
ALTER TABLE tenant_catalogue ALTER COLUMN price_cents DROP NOT NULL;
ALTER TABLE tenant_catalogue ALTER COLUMN currency DROP NOT NULL;

ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_kind_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_kind_check CHECK (
    kind IN ('product', 'service', 'plan', 'policy', 'booking-option')
  );

ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_confidence_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_confidence_check CHECK (
    confidence IS NULL OR (confidence >= 0 AND confidence <= 1)
  );

ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_source_kind_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_source_kind_check CHECK (
    source_kind IS NULL OR source_kind IN (
      'shopify-feed', 'json-ld', 'page-text', 'whop-page',
      'owner-entry', 'import')
  );

-- Typed reader path: one tenant, one kind, live rows.
CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_kind_status
  ON tenant_catalogue (tenant_id, kind, status);
