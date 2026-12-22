/**
 * Fail-closed guard for demo-seed / dev-token entrypoint scripts.
 *
 * Demo seeding creates known demo tenants/users and prints API keys, so
 * it is a local-dev convenience only. Keying the refusal off an exact
 * `NODE_ENV === 'production'` comparison failed OPEN on a deployed box
 * with NODE_ENV unset or typo'd ('prodution', 'staging') — the same
 * class security18 closed for the in-server SEED_DEMO path and
 * security21 closed for production boot hardening. Anything that is
 * not explicit development/test is treated as production-like.
 *
 * Returns a refusal message, or null when seeding is allowed.
 */
function seedRefusalReason(env = process.env, action = 'seed demo data') {
  const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'development' || nodeEnv === 'test') return null;
  return `Refusing to ${action} outside development. `
    + 'Set NODE_ENV=development to run this locally.';
}

module.exports = { seedRefusalReason };
