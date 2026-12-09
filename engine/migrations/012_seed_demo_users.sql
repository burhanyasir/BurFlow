-- 012_seed_demo_users.sql
-- NEUTRALIZED (P0 security fix): this migration previously seeded verified
-- demo and owner accounts with password hashes committed to the repository,
-- and reset those passwords on every re-apply. Anyone with repo access knew
-- working credentials for production accounts.
--
-- It is now a deliberate no-op so fresh databases get NO seeded accounts.
-- The filename/version is kept so migration history stays intact for
-- databases that already applied the original version; those databases are
-- cleaned up by 016_disable_seeded_accounts.sql, which disables every
-- account this migration (or the old seed scripts) may have created.
--
-- Demo tenants are bootstrapped at runtime by ensureDemoTenant(), which now
-- creates only a non-loginable system user (random unknown password,
-- unverified) purely to satisfy the tenants.owner_id FK. Real accounts must
-- be created through signup or an operator-run seed with an env-supplied
-- password outside production.

SELECT 1;
