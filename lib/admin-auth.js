"use strict";

/**
 * Shared admin-token guard for the legacy root server (server.js) and the
 * agency router (lib/agency/routes.js).
 *
 * Configuration:
 *   LEGACY_ADMIN_TOKEN  Shared secret required on every protected route.
 *                       Send it as `x-admin-token: <token>` or
 *                       `Authorization: Bearer <token>`.
 *
 * Behaviour:
 *   - Token set:     requests must present a matching token (timing-safe
 *                    comparison); anything else gets 401.
 *   - Token unset + NODE_ENV=production:
 *                    FAIL CLOSED. Protected routes return 503 and are never
 *                    served unauthenticated.
 *   - Token unset + non-production:
 *                    requests are allowed so the local demo keeps working,
 *                    but a loud warning is logged. Never rely on this
 *                    outside a developer machine.
 */

const crypto = require("crypto");

const IS_PRODUCTION = process.env.NODE_ENV === "production";

function configuredToken() {
  const token = process.env.LEGACY_ADMIN_TOKEN;
  return typeof token === "string" && token.trim() !== "" ? token : null;
}

function isAdminTokenConfigured() {
  return configuredToken() !== null;
}

function presentedToken(req) {
  const headerToken = req.headers["x-admin-token"];
  if (typeof headerToken === "string" && headerToken !== "") return headerToken;
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1].trim();
  }
  return null;
}

// Hash both sides first so timingSafeEqual always compares equal-length
// buffers and the comparison leaks neither length nor prefix information.
function tokensMatch(presented, expected) {
  const a = crypto.createHash("sha256").update(String(presented)).digest();
  const b = crypto.createHash("sha256").update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

let warnedUnconfigured = false;

function warnIfUnconfigured(logger) {
  if (isAdminTokenConfigured() || warnedUnconfigured) return;
  warnedUnconfigured = true;
  const lines = [
    "==================================================================",
    IS_PRODUCTION
      ? "WARNING: LEGACY_ADMIN_TOKEN is not set in production. All admin, agency, CRM, lead-reading, reset and export routes are DISABLED (503) until it is set."
      : "WARNING: LEGACY_ADMIN_TOKEN is not set. Admin/agency/CRM routes are OPEN because NODE_ENV is not production. Set LEGACY_ADMIN_TOKEN before exposing this server anywhere.",
    "=================================================================="
  ];
  for (const line of lines) {
    if (logger && typeof logger.warn === "function") logger.warn(line);
    else console.warn(line);
  }
}

function requireAdmin(req, res, next) {
  const expected = configuredToken();
  if (!expected) {
    if (IS_PRODUCTION) {
      return res.status(503).json({ error: "Admin access is not configured" });
    }
    warnIfUnconfigured();
    return next();
  }
  const presented = presentedToken(req);
  if (!presented || !tokensMatch(presented, expected)) {
    res.setHeader("WWW-Authenticate", "Bearer");
    return res.status(401).json({ error: "Unauthorized" });
  }
  return next();
}

module.exports = { requireAdmin, isAdminTokenConfigured, warnIfUnconfigured };
