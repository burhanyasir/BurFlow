-- Migration 018: allow 'paused' on tenants.subscription_status.
-- subscriptions.status already allowed 'paused' (001) and the owner panel
-- offers it, but the tenant-row CHECK did not: pausing a workspace updated
-- the subscription row, then failed on the tenant row (500, split state).
-- Constraint name is auto-generated, so look it up by definition.
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'tenants'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%subscription_status%'
    AND pg_get_constraintdef(oid) NOT LIKE '%paused%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE tenants DROP CONSTRAINT %I', constraint_name);
    ALTER TABLE tenants ADD CONSTRAINT tenants_subscription_status_check
      CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired','paused'));
  END IF;
END $$;
