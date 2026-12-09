/**
 * Production secret-strength and proxy configuration helpers.
 *
 * Secrets are never logged or echoed in error messages — only the variable
 * name and the rule it failed.
 */

const BLOCKED_EXACT = new Set([
  'secret',
  'changeme',
  'change-me',
  'password',
  'jwt-secret',
  'internal-sync-key',
  'development-widget-secret-do-not-use-in-production',
  'dev-widget-secret',
  'local-dev-widget-secret-1234567890123456789012345678901234567890',
]);

const BLOCKED_SUBSTRINGS = [
  'changeme',
  'change-me',
  'change_me',
  'placeholder',
  'example-secret',
  'generate-a-',
  'your-secret',
  'your_secret',
  'do-not-use-in-production',
  'replace-me',
  'replace_me',
];

export const MIN_PRODUCTION_SECRET_LENGTH = 32;

/**
 * Throws when a production secret is missing, too short, or a known
 * placeholder/development value. Call only in production — local dev and
 * tests legitimately use short throwaway secrets.
 */
export function assertStrongProductionSecret(name: string, value: string | undefined): void {
  if (!value) {
    throw new Error(`${name} environment variable is required in production. Refusing to start.`);
  }
  if (value.length < MIN_PRODUCTION_SECRET_LENGTH) {
    throw new Error(
      `${name} is too short for production (minimum ${MIN_PRODUCTION_SECRET_LENGTH} characters). ` +
      'Generate a fresh random secret. Refusing to start.',
    );
  }
  const lower = value.toLowerCase();
  if (BLOCKED_EXACT.has(lower) || BLOCKED_SUBSTRINGS.some((s) => lower.includes(s))) {
    throw new Error(
      `${name} is set to a known placeholder/development value. ` +
      'Generate a fresh random secret. Refusing to start in production.',
    );
  }
  // All-same-character or trivially sequential values pass length checks but
  // carry no entropy.
  if (/^(.)\1+$/.test(value)) {
    throw new Error(`${name} has no entropy (repeated character). Generate a fresh random secret. Refusing to start.`);
  }
}

/**
 * Parses TRUST_PROXY for Express `trust proxy`.
 *
 * Behind a single reverse proxy (Render/Railway/nginx) the correct value is
 * `1` (trust exactly one hop) so `req.ip` is the real client IP for rate
 * limiting without letting clients spoof X-Forwarded-For past the proxy.
 * `true` (trust all hops) is accepted only when explicitly configured.
 *
 * Default: 1 in production, false elsewhere.
 */
export function parseTrustProxy(raw: string | undefined, nodeEnv: string): boolean | number {
  if (raw === undefined || raw === '') return nodeEnv === 'production' ? 1 : false;
  const v = raw.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 10) return n;
  throw new Error('TRUST_PROXY must be "true", "false", or an integer hop count (0-10)');
}
