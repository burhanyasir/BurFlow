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
 *   - Token unset: FAIL CLOSED in every environment. Protected routes
 *                    return 503 and are never served unauthenticated.
 *                    (Previously non-production was open, so a legacy
 *                    server started without NODE_ENV=production on any
 *                    reachable host exposed admin/agency/CRM routes.)
 *   - Token unset + LEGACY_ADMIN_ALLOW_INSECURE=true:
 *                    explicit local-demo opt-in; requests are allowed and
 *                    a loud warning is logged. Never set this on a
 *                    reachable host.
 */

const crypto = require("crypto");

function configuredToken() {
  const token = process.env.LEGACY_ADMIN_TOKEN;
  return typeof token === "string" && token.trim() !== "" ? token : null;
}

function isAdminTokenConfigured() {
  return configuredToken() !== null;
}

function insecureDemoAllowed() {
  return process.env.LEGACY_ADMIN_ALLOW_INSECURE === "true";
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
    insecureDemoAllowed()
      ? "WARNING: LEGACY_ADMIN_ALLOW_INSECURE=true and LEGACY_ADMIN_TOKEN is not set. Admin/agency/CRM routes are OPEN. Never expose this server anywhere."
      : "WARNING: LEGACY_ADMIN_TOKEN is not set. All admin, agency, CRM, lead-reading, reset and export routes are DISABLED (503) until it is set (or LEGACY_ADMIN_ALLOW_INSECURE=true for a local-only demo).",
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
    if (!insecureDemoAllowed()) {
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

module.exports = { requireAdmin, isAdminTokenConfigured, insecureDemoAllowed, warnIfUnconfigured };
