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
 * BurFlow production has TWO hops (browser -> Vercel rewrite -> Render
 * edge -> Node), so render.yaml pins TRUST_PROXY=2; with 1, req.ip was
 * the Vercel egress IP and per-IP rate limits were shared across
 * visitors (load502b hunt 2026-12-21).
 *
 * Default: 1 in production-like envs (anything not explicit
 * development/test — see requiresProductionHardening), false elsewhere.
 */
export function parseTrustProxy(raw: string | undefined, nodeEnv: string): boolean | number {
  // Whitespace-only is unset, not 0 hops: Number('') === 0 silently
  // disabled proxy trust while preflight claimed the default of 1.
  if (raw === undefined || raw.trim() === '') return isProductionLikeNodeEnv(nodeEnv) ? 1 : false;
  const v = raw.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 10) return n;
  throw new Error('TRUST_PROXY must be "true", "false", or an integer hop count (0-10)');
}

/**
 * Parses CORS_ORIGIN for the credentialed global CORS layer.
 *
 * - unset/empty or the literal "false" → false (block all cross-origin;
 *   .env.example documents "false" but the old inline parse turned it into
 *   an origin list containing the string "false")
 * - "*" → true (reflect any origin) — refused in production, where it was
 *   combined with `credentials: true`, reflecting every site with
 *   credentials. The public widget/chat surface has its own non-credentialed
 *   reflection and does not need this.
 * - otherwise a comma-separated list of exact origins; entries that are not
 *   http(s) origins (or carry a path) are a startup error, not a silently
 *   never-matching allowlist entry.
 * - entries are returned in canonical url.origin form: the cors package
 *   matches the Origin header by exact string equality, so a verbatim
 *   near-miss (trailing slash, uppercase host, explicit default port,
 *   userinfo) passed validation yet could never match — credentialed
 *   dashboard CORS silently blocked. Canonicalising fixes the entry
 *   instead of failing boot; validate-env.js mirrors this parse.
 */
export function parseCorsOrigin(raw: string | undefined, nodeEnv: string): string[] | false | true {
  const value = (raw || '').trim();
  if (!value || value.toLowerCase() === 'false') return false;
  if (value === '*') {
    if (isProductionLikeNodeEnv(nodeEnv)) {
      throw new Error(
        'CORS_ORIGIN="*" is not allowed in production (it reflects any origin with credentials). ' +
        'Set CORS_ORIGIN to a comma-separated list of exact origins, or "false" to block cross-origin.',
      );
    }
    return true;
  }
  const entries = value.split(',').map((s) => s.trim()).filter(Boolean);
  const origins: string[] = [];
  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error('CORS_ORIGIN entry is not a valid origin (expected scheme://host[:port])');
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('CORS_ORIGIN entry is not a valid origin (expected scheme://host[:port], no path)');
    }
    origins.push(url.origin);
  }
  return origins;
}

/**
 * Local-dev escape hatches that must never be honoured in production.
 * Each one disables an SSRF/private-host guard;
 * previously they were checked with a bare `=== 'true'` at each call site,
 * so a value copied from a dev .env into production silently opened the
 * guard. Fail startup instead, naming the offending variable.
 */
export const DANGEROUS_PRODUCTION_FLAGS = [
  'ALLOW_LOCALHOST_CRAWL',
  'ALLOW_PRIVATE_WEBHOOK_URLS',
  'ALLOW_PRIVATE_DB_HOSTS',
  'WEBHOOK_ALLOW_NONSTANDARD_PORTS',
  // ALLOW_DEMO_SEED is deliberately NOT here: it is a documented operator
  // opt-in (default off, render.yaml pins "false"), unlike the SSRF guards.
] as const;

export function assertNoDangerousProductionFlags(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!requiresProductionHardening(env)) return;
  const enabled = DANGEROUS_PRODUCTION_FLAGS.filter(
    (key) => (env[key] || '').trim().toLowerCase() === 'true',
  );
  if (enabled.length > 0) {
    throw new Error(
      `${enabled.join(', ')} must not be "true" in production ` +
      '(local-dev escape hatch: disables a private-host/SSRF guard). Refusing to start.',
    );
  }
}

/**
 * True only for an explicit development/test NODE_ENV. Security guards
 * that unlock local-dev behaviour (debug endpoints, demo seeding,
 * dev-only widget secrets) must key off this, not `!== 'production'`:
 * an unset or typo'd NODE_ENV ('Production', 'prod', 'staging') on a
 * deployed box previously failed OPEN. Deploy configs pin production
 * and local dev pins development (start-local.js) / test (vitest), so
 * failing closed here breaks neither.
 */
export function isExplicitDevOrTestEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.NODE_ENV || '').trim().toLowerCase();
  return value === 'development' || value === 'test';
}

/**
 * Production hardening (required prod env vars, strong-secret checks,
 * RESEND requirement, SSRF escape-hatch refusal, CORS "*" refusal,
 * Secure cookies, no SQLite fallback) applies to every env that is
 * not explicit development/test. Keying it off an exact
 * 'production' comparison failed OPEN on a deployed box with NODE_ENV unset or
 * typo'd ('prodution', 'staging'): weak secrets were accepted, the
 * primary DB silently fell back to SQLite, and auth email fell back
 * to the console provider (reset links in logs). Deploy configs pin
 * production (render.yaml/Dockerfile) and local dev/test pin
 * development/test, so failing closed breaks neither (security21).
 */
export function requiresProductionHardening(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isExplicitDevOrTestEnv(env);
}

/** String form of requiresProductionHardening for nodeEnv parameters. */
export function isProductionLikeNodeEnv(nodeEnv: string | undefined): boolean {
  const value = (nodeEnv || '').trim().toLowerCase();
  return value !== 'development' && value !== 'test';
}

/**
 * Strict digits-only env integer (ops 1232). parseInt/Number turned
 * junk into a silently different bound ('60000abc' -> 60000,
 * '1e9' -> 1, '1e3' -> 1000 uncapping chat concurrency) or a boot
 * throw preflight never predicted ('60s' -> 60 < 1000). Returns
 * undefined for unset/blank/junk; callers keep their existing
 * throw-or-fallback behaviour. validate-env.js mirrors this.
 */
export function parseStrictEnvInt(raw: string | undefined): number | undefined {
  const v = (raw || '').trim();
  if (!/^\d+$/.test(v)) return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : undefined;
}

export const MAX_CHAT_IN_FLIGHT_CAP = 200;
export const DEFAULT_MAX_BODY_SIZE = '10mb';
const MAX_BODY_MIN_BYTES = 1024;
const MAX_BODY_MAX_BYTES = 50 * 1024 * 1024;

/**
 * MAX_BODY_SIZE for express.json (ops 1232): body-parser throws on
 * junk ('banana' crash-looped boot after green preflight), a bare
 * number means BYTES ('10' 413'd every JSON body), and '1gb'
 * silently removed the memory bound. Honour only a bytes-shaped
 * value inside 1kb..50mb; anything else falls back to 10mb and the
 * caller logs it. validate-env.js mirrors this exactly.
 */
export function resolveMaxBodySize(raw: string | undefined): { value: string; honoured: boolean } {
  const v = (raw || '').trim();
  if (!v) return { value: DEFAULT_MAX_BODY_SIZE, honoured: true };
  const m = v.match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i);
  if (!m) return { value: DEFAULT_MAX_BODY_SIZE, honoured: false };
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[(m[2] || 'b').toLowerCase()]!;
  const bytes = Number(m[1]) * mult;
  if (!(bytes >= MAX_BODY_MIN_BYTES && bytes <= MAX_BODY_MAX_BYTES)) {
    return { value: DEFAULT_MAX_BODY_SIZE, honoured: false };
  }
  return { value: v, honoured: true };
}

export const DEFAULT_EMBEDDING_DIMENSION = 1536;

/**
 * EMBEDDING_DIMENSION (ops 1632): parseInt turned '-5' into -5 and
 * '1e9' into 1 (storage-quota estimate silently ~zero, plan limit
 * bypassed), '99999999' into an estimate that 402s every upload,
 * and junk into a silent NaN fallback — preflight green throughout.
 * Vectors are stored at native length, so this value only drives
 * the quota estimate; honour a strict integer 16-8192 (128 mock/dev
 * through 3072 large-model), anything else falls back to 1536
 * (text-embedding-3-small). validate-env.js mirrors this exactly.
 */
export function resolveEmbeddingDimension(raw: string | undefined): number {
  const n = parseStrictEnvInt(raw);
  return n !== undefined && n >= 16 && n <= 8192 ? n : DEFAULT_EMBEDDING_DIMENSION;
}

/**
 * Filesystem path env values (ops0032). Mirror of resolveEnvPath /
 * resolveDatabasePath in core-types env-values.ts (saas-api has no
 * core-types dependency; ops-db-path-env-0032 tests both agree).
 * Blank = unset (fall through), padding/one quote pair stripped,
 * control-char junk ignored for the fallback, internal spaces kept.
 * Raw values let a whitespace DATABASE_PATH shadow DB_PATH into a
 * fresh empty DB health called "connected".
 */
export function resolveEnvPath(raw: string | undefined, fallback: string): string {
  let value = (raw || '').trim();
  if (value.length >= 2
    && ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  if (!value || /[\0\r\n]/.test(value)) return fallback;
  return value;
}

export function resolveDatabasePath(
  databasePath: string | undefined,
  dbPath: string | undefined,
  fallback: string,
): string {
  return resolveEnvPath(databasePath, resolveEnvPath(dbPath, fallback));
}

/**
 * Build-proof canonicalisation (ops 0232, 2026-12-26): the health
 * commit/version fields are what an operator compares against the
 * expected deploy SHA after a ship/rollback. Raw reads broke that
 * proof three ways: a whitespace-only RENDER_GIT_COMMIT shadowed a
 * valid GIT_COMMIT (commit "   "), padded/quoted values sliced raw
 * (" 709ea4") and never equalled the expected short SHA, and non-SHA
 * junk ("main", "unknown") was exposed AS the commit. APP_VERSION
 * was read raw in three places, so whitespace-only showed "   ".
 * Canonical rule, mirrored in scripts/validate-env.js: trim + strip
 * one quote pair, blank = unset (fall through), commit must be
 * 7-40 hex (lowercased, short 7) or honestly null, version with
 * internal whitespace/control chars falls back to the default.
 */
function normalizeProofValue(raw: string | undefined): string {
  let v = (raw || '').trim();
  if (v.length >= 2
    && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

/**
 * Optional env vars whose absence degrades a feature with a safe
 * default: boot warns loudly (index.ts, production hardening only)
 * instead of bricking the API. One home so /health/detailed can report
 * the same missing count after boot (ops 0553) — count only, the
 * names/values never leave the process on that unauthenticated route.
 */
export const OPTIONAL_WARN_ENV_VARS: { key: string; purpose: string }[] = [
  { key: 'APP_URL', purpose: 'Public URL for email links and webhook redirects — safe frontend-origin default used until set, app still starts' },
  { key: 'PIPELINE_URL', purpose: 'Internal URL for pipeline-orchestrator sync — supervisor pins localhost default, app still starts' },
  { key: 'WHOP_WEBHOOK_SECRET', purpose: 'Whop webhook signature verification — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_STARTER_MONTHLY', purpose: 'Whop checkout URL for Starter monthly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_STARTER_MONTHLY', purpose: 'Whop plan ID for Starter monthly webhook mapping — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_STARTER_YEARLY', purpose: 'Whop checkout URL for Starter yearly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_STARTER_YEARLY', purpose: 'Whop plan ID for Starter yearly webhook mapping — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_PRO_MONTHLY', purpose: 'Whop checkout URL for Pro monthly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_PRO_MONTHLY', purpose: 'Whop plan ID for Pro monthly webhook mapping — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_PRO_YEARLY', purpose: 'Whop checkout URL for Pro yearly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_PRO_YEARLY', purpose: 'Whop plan ID for Pro yearly webhook mapping — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_ADVANCED_MONTHLY', purpose: 'Whop checkout URL for Advanced monthly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_ADVANCED_MONTHLY', purpose: 'Whop plan ID for Advanced monthly webhook mapping — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_CHECKOUT_ADVANCED_YEARLY', purpose: 'Whop checkout URL for Advanced yearly — checkout/webhook degraded until set, app still starts' },
  { key: 'WHOP_PLAN_ADVANCED_YEARLY', purpose: 'Whop plan ID for Advanced yearly webhook mapping — checkout/webhook degraded until set, app still starts' },
];

/**
 * Is an env value actually configured? Whitespace-only (a blank or
 * newline paste in a dashboard) is NOT: consumers of the optional
 * vars do not trim (PIPELINE_URL "   " fetches "   /api/...",
 * WHOP_WEBHOOK_SECRET "   " HMACs with spaces and refuses every
 * webhook), so raw truthiness claimed configured while the feature
 * was dead. Mirrors validate-env.js get() trimming, so preflight
 * and runtime agree on "not set" (ops 0032). A real value with
 * surrounding whitespace still counts as set here; validate-env
 * separately warns to fix the dashboard value.
 */
export function isEnvValueConfigured(raw: string | undefined): boolean {
  return typeof raw === 'string' && raw.trim().length > 0;
}

/** How many optional-warn vars are unset/blank right now (boot parity). */
export function optionalEnvMissingCount(env: NodeJS.ProcessEnv = process.env): number {
  return OPTIONAL_WARN_ENV_VARS.filter(({ key }) => !isEnvValueConfigured(env[key])).length;
}

export const DEFAULT_APP_VERSION = '1.0.0';

export function resolveAppVersion(env: NodeJS.ProcessEnv = process.env): string {
  const v = normalizeProofValue(env.APP_VERSION);
  if (!v || /[\s\u0000-\u001f\u007f]/.test(v)) return DEFAULT_APP_VERSION;
  return v;
}

export function resolveBuildCommit(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const raw of [env.RENDER_GIT_COMMIT, env.GIT_COMMIT]) {
    const v = normalizeProofValue(raw).toLowerCase();
    if (/^[0-9a-f]{7,40}$/.test(v)) return v.slice(0, 7);
  }
  return null;
}
