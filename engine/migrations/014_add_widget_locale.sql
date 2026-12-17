-- IF NOT EXISTS: every other ADD COLUMN migration is idempotent; this one
-- was not, so a database where the column already existed (manual fix /
-- restored dump) failed here forever and blocked all later migrations.
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS locale TEXT;
