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
  const production = env.NODE_ENV === 'production';
  const get = (key) => (env[key] || '').trim();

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
  if (production && get('EMAIL_FROM').includes('resend.dev')) {
    warnings.push('EMAIL_FROM: on resend.dev — Resend only delivers to the account owner; verify a sending domain');
  }
  if (get('DATA_SOURCE_ENCRYPTION_KEY')) {
    const v = get('DATA_SOURCE_ENCRYPTION_KEY');
    const hexOk = /^[0-9a-fA-F]{64}$/.test(v);
    let b64Ok = false;
    try { b64Ok = Buffer.from(v, 'base64').length === 32; } catch { b64Ok = false; }
    if (!hexOk && !b64Ok) {
      errors.push('DATA_SOURCE_ENCRYPTION_KEY: set but invalid — expected base64-encoded 32 bytes or a 64-character hex string');
    }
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

module.exports = { validateEnv, DANGEROUS_PRODUCTION_FLAGS };
