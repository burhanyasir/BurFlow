-- Migration 017: allow modern plan ids ('pro', 'advanced') on tenants.plan.
-- The legacy CHECK only allowed free/starter/professional/enterprise, so
-- manual plan approval / owner plan changes failed when writing the tenant
-- row (subscriptions was already relaxed in 001). Constraint name is
-- auto-generated, so look it up by definition.
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'tenants'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%plan%'
    AND pg_get_constraintdef(oid) NOT LIKE '%advanced%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE tenants DROP CONSTRAINT %I', constraint_name);
    ALTER TABLE tenants ADD CONSTRAINT tenants_plan_check
      CHECK (plan IN ('free','starter','professional','enterprise','pro','advanced'));
  END IF;
END $$;
