-- Migration 019: Google subject binding + access-JWT revocation.
-- google_sub stores the Google OIDC subject id bound at first Google
-- sign-in so a later sign-in with the same email but a different Google
-- account cannot silently link. token_version is bumped to revoke every
-- outstanding access JWT (tokens carry it as the `tv` claim); refresh
-- tokens were already revocable, access JWTs previously lived out their
-- full 7-day expiry after password rotation / pre-hijack link.
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;
