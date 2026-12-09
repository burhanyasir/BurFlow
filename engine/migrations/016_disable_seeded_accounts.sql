-- 016_disable_seeded_accounts.sql
-- P0 security fix: disable every account that was seeded with a
-- repository-known password (old 012, ensureDemoTenant's placeholder user,
-- and the old seed scripts), so no seeded account can log in with a
-- repo-known password after this migration.
--
-- Design choice — disable in place, do NOT delete:
--   * The owner account in this list may be the real operator account and
--     owns real tenants (tenants.owner_id FK). Deleting it could cascade or
--     fail and lock the operator out of their own data.
--   * Instead the password hash is replaced with a non-bcrypt sentinel
--     ('disabled-seeded-account', not a valid bcrypt hash, so password
--     comparison always fails), the account is unverified, outstanding
--     verification/reset tokens are cleared, and all refresh tokens are
--     revoked. Tenant rows and their data are untouched, so demo widgets
--     keep working.
--   * Recovery for a real owner: use the password-reset flow for the
--     account email, or the owner panel (which authenticates against the
--     OWNER_PASSWORD env hash, independent of this row's password_hash).
--   * Matching is by seeded email (plus the placeholder user id), not by
--     the old committed hashes — embedding those hashes here would keep
--     them in the repo. Consequence: if the owner already changed their
--     password after seeding, this still forces one reset. That is the
--     safe trade-off; a changed password cannot be distinguished from the
--     seeded one without keeping the seeded hash around.
--
-- On a fresh database (012 is now a no-op) this matches zero rows.

DO $disable$
DECLARE
  v_seeded_emails TEXT[] := ARRAY[
    'ecom@burflow-demo.com',
    'dentist@burflow-demo.com',
    'burhanyasir82@gmail.com',
    'burflow-demo@internal.local',
    'demo@burflow.ai',
    'admin@example.com',
    'demo@example.com'
  ];
BEGIN
  -- Revoke sessions first so no live refresh token survives the disable.
  UPDATE refresh_tokens
  SET revoked_at = NOW()::TEXT
  WHERE revoked_at IS NULL
    AND user_id IN (
      SELECT id FROM users
      WHERE email = ANY (v_seeded_emails) OR id = 'user-burflow-demo'
    );

  UPDATE users
  SET password_hash = 'disabled-seeded-account',
      email_verified = 0,
      verification_token = NULL,
      verification_token_expiry = NULL,
      reset_token = NULL,
      reset_token_expiry = NULL,
      updated_at = NOW()::TEXT
  WHERE email = ANY (v_seeded_emails) OR id = 'user-burflow-demo';
END $disable$;
