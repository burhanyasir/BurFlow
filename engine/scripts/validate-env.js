'use strict';

// ─── Production Environment Validation ───────────────────────────
// Usage: node scripts/validate-env.js
// Checks the environment against what the services actually require at
// startup (saas-api src/index.ts + pipeline-orchestrator), so a deploy
// fails here with a clear list instead of crash-looping on Render.
// Exit code 0 if valid, 1 if invalid.
//
// SECURITY: values are NEVER printed — not even a prefix. The previous
// version echoed the first 8 characters of every secret (and the full
// value when it looked invalid) into deploy logs.

const DANGEROUS_PRODUCTION_FLAGS = [
  'ALLOW_LOCALHOST_CRAWL',
  'ALLOW_PRIVATE_WEBHOOK_URLS',
  'ALLOW_PRIVATE_DB_HOSTS',
  'WEBHOOK_ALLOW_NONSTANDARD_PORTS',
];

const PLACEHOLDER_MARKERS = [
  'changeme', 'change-me', 'change_me', 'placeholder', 'example-secret',
  'generate-a-', 'your-secret', 'your_secret', 'do-not-use-in-production',
  'replace-me', 'replace_me',
];

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/**
 * Mirror of isCustomerDeliverableSender in saas-api services/email.ts:
 * unset/malformed EMAIL_FROM falls back to onboarding@resend.dev, which
 * Resend only delivers to the account owner. Keep the two in sync.
 */
function isCustomerDeliverableSender(from) {
  const value = String(from || '').trim();
  if (!value || /resend\.dev/i.test(value)) return false;
  const match = value.match(/<([^<>]+)>/) || value.match(/^(\S+@\S+)$/);
  return !!match && EMAIL_RE.test(match[1].trim());
}

/**
 * Mirror of parseEncryptionKey in saas-api services/db-connector.ts
 * exactly (charset + decoded length). The previous Buffer-only check
 * accepted values the runtime rejects (e.g. internal whitespace from a
 * wrapped paste), so preflight passed and connectors failed per-request.
 */
function isValidEncryptionKey(value) {
  const v = String(value || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return true;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    return Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64').length === 32;
  }
  return false;
}

function isPlaceholder(value) {
  const lower = value.toLowerCase();
  return PLACEHOLDER_MARKERS.some((marker) => lower.includes(marker));
}

function strongSecret(minLength) {
  return (value) =>
    value.length >= minLength && !isPlaceholder(value) && !/^(.)\1+$/.test(value);
}

/**
 * Validate an env map. Returns { errors: string[], warnings: string[] }
 * with variable NAMES and rules only — never values.
 */
function validateEnv(env = process.env) {
  const errors = [];
  const warnings = [];
  // Production rules apply to every env that is not explicit
  // development/test: an unset/typo'd NODE_ENV on a deployed box must
  // not make the preflight validate as dev and pass (security21).
  const normalizedEnv = (env.NODE_ENV || '').trim().toLowerCase();
  const production = normalizedEnv !== 'development' && normalizedEnv !== 'test';
  const get = (key) => (env[key] || '').trim();

  // Every production guard in the runtime keys on the exact
  // production NODE_ENV value (saas-api index.ts: DATABASE_URL /
  // APP_URL / PIPELINE_URL requirements, strong-secret checks,
  // dangerous-flag refusal, Resend-required boot refusal). A
  // near-miss ("Production", " production ", "prod") silently turns
  // ALL of them off — and this preflight too, since `production`
  // above is false, so nothing anywhere said so. Same silently-off
  // class as REQUIRE_EMAIL_VERIFICATION / VALIDATE_ENV_STRICT, but
  // wider: error, not warning (warn-only boot still logs it; strict
  // mode aborts). Never normalise at runtime.
  const nodeEnvNearMiss = get('NODE_ENV').toLowerCase();
  if (get('NODE_ENV') !== 'production' && (nodeEnvNearMiss === 'production' || nodeEnvNearMiss === 'prod')) {
    errors.push('NODE_ENV: only the exact value "production" enables production guards — this near-miss value leaves them ALL off (no DATABASE_URL/strong-secret/dangerous-flag/Resend boot checks)');
  }

  const required = [
    ['JWT_SECRET', 'JWT signing (saas-api + pipeline)', strongSecret(32)],
    ['WIDGET_SECRET', 'widget token signing', strongSecret(32)],
    ['OWNER_EMAIL', 'owner login email (required unconditionally)', (v) => v.includes('@')],
    // Must be a bcrypt hash, never the plaintext password.
    ['OWNER_PASSWORD', 'owner login bcrypt HASH (not plaintext)', (v) => /^\$2[aby]\$\d{2}\$/.test(v)],
  ];
  if (production) {
    required.push(
      ['DATABASE_URL', 'PostgreSQL connection (no SQLite fallback in production)',
        (v) => /^postgres(ql)?:\/\//.test(v)],
      ['APP_URL', 'public frontend URL for email links/redirects',
        (v) => /^https:\/\//.test(v)],
      ['PIPELINE_URL', 'internal pipeline-orchestrator URL', (v) => /^https?:\/\//.test(v)],
      ['INTERNAL_SYNC_KEY', 'saas-api to pipeline sync auth', strongSecret(32)],
    );
    if (!get('OPENROUTER_API_KEY') && !get('OPENAI_API_KEY')) {
      errors.push('OPENROUTER_API_KEY (or OPENAI_API_KEY fallback): required in production for embeddings');
    }
    if (!get('RESEND_API_KEY') && !get('SENDGRID_API_KEY')) {
      errors.push('RESEND_API_KEY (or legacy SENDGRID_API_KEY): required in production for auth email');
    }
    for (const flag of DANGEROUS_PRODUCTION_FLAGS) {
      if (get(flag).toLowerCase() === 'true') {
        errors.push(`${flag}: must not be "true" in production (disables a private-host/SSRF guard)`);
      }
    }
    if (get('CORS_ORIGIN') === '*') {
      errors.push('CORS_ORIGIN: "*" is not allowed in production (reflects any origin with credentials)');
    }
    if (get('SEED_DEMO').toLowerCase() === 'true') {
      warnings.push('SEED_DEMO: ignored in production (demo tenant seeding is disabled there)');
    }
    if (get('ALLOW_DEMO_SEED').toLowerCase() === 'true') {
      warnings.push('ALLOW_DEMO_SEED: demo data seeding endpoint is ENABLED in production');
    }
  }

  for (const [key, purpose, validate] of required) {
    const value = get(key);
    if (!value) {
      errors.push(`${key}: MISSING — ${purpose}`);
    } else if (validate && !validate(value)) {
      errors.push(`${key}: set but invalid — ${purpose}`);
    }
  }

  // Optional-but-degraded warnings (app starts, feature does not work).
  const optional = [
    ['WHOP_WEBHOOK_SECRET', 'Whop webhooks are refused until set'],
    ['DATA_SOURCE_ENCRYPTION_KEY', 'tenant DB connectors fail closed until set (base64 32 bytes or 64-char hex)'],
    ['HOMEPAGE_WIDGET_TENANT_ID', 'homepage widget stays off until set'],
    ['WHOP_API_KEY', 'checkout metadata binding degraded until set (with WHOP_ACCOUNT_ID)'],
    ['WHOP_ACCOUNT_ID', 'checkout metadata binding degraded until set (with WHOP_API_KEY)'],
    ['GOOGLE_CLIENT_ID', 'Google sign-in button stays disabled until set (with GOOGLE_CLIENT_SECRET)'],
    ['GOOGLE_CLIENT_SECRET', 'Google sign-in button stays disabled until set (with GOOGLE_CLIENT_ID)'],
  ];
  for (const [key, purpose] of optional) {
    if (!get(key)) warnings.push(`${key}: not set — ${purpose}`);
  }
  // Unset EMAIL_FROM is the same trap as resend.dev: both mail stacks
  // fall back to onboarding@resend.dev (owner-only delivery). Malformed
  // values are rejected by the provider per-email. Warn on all three.
  const deliverableSender = isCustomerDeliverableSender(get('EMAIL_FROM'));
  if (production && !deliverableSender) {
    warnings.push('EMAIL_FROM: unset, malformed or on resend.dev — Resend only delivers to the account owner; verify a sending domain and set EMAIL_FROM to an address on it');
  }
  // REQUIRE_EMAIL_VERIFICATION is honoured only as the exact string
  // "true" (routes/auth.ts). "True"/"1"/"yes" silently leave it OFF;
  // warn instead of normalising at runtime, which could suddenly lock
  // out unverified users on a value that was previously inert.
  // Raw (untrimmed): the runtime honours only exact "true", so a
  // pasted " true " is OFF there and must not preflight as ON here.
  const requireVerification = env.REQUIRE_EMAIL_VERIFICATION || '';
  if (requireVerification && requireVerification !== 'true' && requireVerification !== 'false') {
    warnings.push('REQUIRE_EMAIL_VERIFICATION: only the exact values "true"/"false" are honoured — this value leaves enforcement OFF');
  }
  if (production && requireVerification === 'true' && !deliverableSender) {
    // Lockout trap: unverified users cannot log in and the fresh
    // verification link cannot reach them. Preflight error, so the
    // flip is blocked until mail delivery on a verified domain works.
    errors.push('REQUIRE_EMAIL_VERIFICATION: "true" while EMAIL_FROM cannot deliver to customers — unverified users would be locked out with no working verification email; verify the sending domain first');
  }
  // VALIDATE_ENV_STRICT is honoured only as exact "true"
  // (scripts/start-prod.js). A typo ("True"/"1"/" true ") silently
  // leaves preflight warn-only — the operator believes a bad env
  // aborts startup when it does not. Same silently-off class as
  // REQUIRE_EMAIL_VERIFICATION above; warn, never normalise.
  const validateStrict = env.VALIDATE_ENV_STRICT || '';
  if (validateStrict && validateStrict !== 'true' && validateStrict !== 'false') {
    warnings.push('VALIDATE_ENV_STRICT: only the exact values "true"/"false" are honoured — this value leaves env preflight warn-only, a bad env will NOT abort startup');
  }
  for (const key of ['EMAIL_REPLY_TO', 'SALES_NOTIFY_EMAIL']) {
    if (get(key) && !EMAIL_RE.test(get(key))) {
      warnings.push(`${key}: set but not a single valid email address — it is silently ignored at runtime`);
    }
  }
  if (production && get('MAILER_SMTP_HOST')) {
    // MailerService.fromEnv prefers SMTP over Resend for lead alerts,
    // while auth mail always uses Resend — a stale SMTP host silently
    // splits the two stacks after a verified-domain switch.
    warnings.push('MAILER_SMTP_HOST: set — lead-alert mail uses SMTP, not Resend (auth mail still uses Resend); unset it unless SMTP is intended');
  }
  if (get('DATA_SOURCE_ENCRYPTION_KEY') && !isValidEncryptionKey(get('DATA_SOURCE_ENCRYPTION_KEY'))) {
    errors.push('DATA_SOURCE_ENCRYPTION_KEY: set but invalid — expected base64-encoded 32 bytes or a 64-character hex string');
  }
  // Mirror parseTrustProxy (saas-api utils/env-config.ts): an invalid
  // value throws at API boot, so catch it in preflight. Unset in
  // production defaults to 1 hop, but the live chain is browser ->
  // Vercel rewrite -> Render edge = 2; with 1 every visitor shares
  // one proxy IP for rate limiting. "true" trusts the whole
  // X-Forwarded-For chain (spoofable) — warn on both.
  const trustProxy = get('TRUST_PROXY').toLowerCase();
  if (trustProxy && trustProxy !== 'true' && trustProxy !== 'false') {
    const hops = Number(trustProxy);
    if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
      errors.push('TRUST_PROXY: set but invalid — expected "true", "false", or an integer hop count (0-10); the API refuses to boot on this value');
    } else if (production && hops !== 2) {
      warnings.push('TRUST_PROXY: production chain is Vercel rewrite + Render edge (2 hops) — a different hop count makes rate limiting key on the wrong IP');
    }
  } else if (production && !trustProxy) {
    warnings.push('TRUST_PROXY: not set — production defaults to 1 hop, but the Vercel rewrite + Render edge chain needs 2 or all visitors share one rate-limit IP');
  } else if (production && trustProxy === 'true') {
    warnings.push('TRUST_PROXY: "true" trusts the entire X-Forwarded-For chain (spoofable) — use the exact hop count 2');
  }

  return { errors, warnings };
}

function main() {
  const { errors, warnings } = validateEnv();
  console.log('');
  console.log('='.repeat(60));
  console.log('  Environment Validation (values are never printed)');
  console.log('='.repeat(60));
  for (const warning of warnings) console.warn(`  WARN ${warning}`);
  for (const error of errors) console.error(`  ERROR ${error}`);
  console.log('');
  if (errors.length === 0) {
    console.log('  All required variables are valid.');
    process.exit(0);
  }
  console.log(`  ${errors.length} required variable(s) missing or invalid.`);
  process.exit(1);
}

if (require.main === module) main();

module.exports = { validateEnv, DANGEROUS_PRODUCTION_FLAGS, isCustomerDeliverableSender, isValidEncryptionKey };
