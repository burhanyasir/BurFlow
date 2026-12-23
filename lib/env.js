// Fail-closed NODE_ENV classification for the legacy demo server,
// mirroring engine/packages/saas-api/src/utils/env-config.ts
// (security21) and engine/scripts/seed-guard.js (security22).
//
// Security guards must key off "not explicit development/test", never an
// exact `NODE_ENV === "production"` comparison: that failed OPEN on a
// deployed copy with NODE_ENV unset or typo'd ('prodution', 'staging'),
// reflecting localhost CORS origins in server.js and running the logger
// at debug level. Local demo launchers (npm start, start-demo.ps1) pin
// NODE_ENV=development explicitly, so failing closed breaks neither.
function isExplicitDevOrTestEnv(env = process.env) {
  const value = (env.NODE_ENV || "").trim().toLowerCase();
  return value === "development" || value === "test";
}

function requiresProductionHardening(env = process.env) {
  return !isExplicitDevOrTestEnv(env);
}

module.exports = { isExplicitDevOrTestEnv, requiresProductionHardening };
