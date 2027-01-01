-- Migration 032: feature typed records (Phase 4 listing/feature
-- slice, 2027-01-01).
--
-- A standalone FeatureRecord kind joins tenant_catalogue storage:
-- one unpriced row per feature, form 'feature', statement in
-- payload. Decided under Burhan's delegated-decisions order
-- (diagnosis-2153): product-level feature facts (homepage visitor
-- signals: page journeys, dwell time, add-to-cart, bought,
-- aggregate only) must enter through a typed record, not the
-- code-injected legacy supplement and not PlanRecord.features
-- (which would imply a plan tier includes them). Additive only:
-- form/kind CHECKs widened, no column, no data change. Existing
-- rows read unchanged. Idempotent. SQLite schema is ensured by
-- ensureCatalogueSchema().

ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_form_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_form_check CHECK (
    form IN ('single', 'service', 'menu', 'monthly', 'annual',
             'one-time', 'policy', 'booking-option', 'feature')
    OR form ~ '^pack[0-9]+$'
  );

ALTER TABLE tenant_catalogue
  DROP CONSTRAINT IF EXISTS tenant_catalogue_kind_check;
ALTER TABLE tenant_catalogue
  ADD CONSTRAINT tenant_catalogue_kind_check CHECK (
    kind IN ('product', 'service', 'plan', 'policy',
             'booking-option', 'feature')
  );
