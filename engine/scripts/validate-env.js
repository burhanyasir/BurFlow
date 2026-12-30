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

const LOCAL_PART_RE = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/;
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TLD_RE = /^(?:[A-Za-z]{2,}|xn--[A-Za-z0-9-]+)$/i;

/** Mirror of parseMailbox in saas-api services/email.ts exactly:
 *  one bare address or `Display <address>` mailbox, nothing beside
 *  it. Keep the two in sync. */
function parseMailbox(value) {
  // Surrounding whitespace (incl. a pasted trailing newline) is
  // trimmed by both mail stacks before sending; CR/LF INSIDE the
  // trimmed value is header injection / junk and stays malformed.
  const text = String(value || '').trim();
  if (/[\r\n]/.test(text)) return undefined;
  if (!text) return undefined;
  const strict = (email) => {
    if (!email || email.length > 254) return false;
    const at = email.lastIndexOf('@');
    if (at < 1 || at !== email.indexOf('@')) return false;
    const local = email.slice(0, at);
    const labels = email.slice(at + 1).split('.');
    return local.length <= 64 && LOCAL_PART_RE.test(local)
      && labels.length >= 2 && labels.every((l) => DOMAIN_LABEL_RE.test(l))
      && TLD_RE.test(labels[labels.length - 1]);
  };
  if (strict(text)) return text;
  const match = text.match(/^([^<>]*)<([^<>]+)>$/);
  if (!match) return undefined;
  const display = match[1].trim();
  const address = match[2].trim();
  if (!strict(address)) return undefined;
  if (!display) return address;
  if (/^"(?:[^"\\]|\\.)*"$/.test(display)) return address;
  if (/[,;:"()[\]<>@\\]/.test(display)) return undefined;
  return address;
}

/**
 * Mirror of isCustomerDeliverableSender in saas-api services/email.ts:
 * unset/malformed EMAIL_FROM falls back to onboarding@resend.dev, which
 * Resend only delivers to the account owner. Keep the two in sync.
 */
// Mirror of NEVER_VERIFIABLE_SUFFIXES in email.ts: reserved/example
// domains and platform subdomains with no operator DNS control can
// never be verified in Resend. Keep the two lists in sync.
const NEVER_VERIFIABLE_SUFFIXES = [
  'resend.dev', 'example.com', 'example.org', 'example.net',
  'example.co.uk', 'example', 'invalid', 'test', 'localhost',
  'local', 'internal', 'onrender.com', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'github.io', 'pages.dev',
];

function isCustomerDeliverableSender(from) {
  const address = parseMailbox(from);
  if (!address) return false;
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return !NEVER_VERIFIABLE_SUFFIXES.some(
    (suffix) => domain === suffix || domain.endsWith(`.${suffix}`),
  );
}

/** Mirror of isPlaceholderMailKey in email.ts. Keep in sync. */
function isPlaceholderMailKey(value) {
  const key = String(value || '').trim();
  if (!key) return false;
  const lower = key.toLowerCase();
  return ['changeme', 'change-me', 'change_me', 'placeholder',
    'your-', 'your_', 'replace-me', 'replace_me', 'example-secret',
    'do-not-use-in-production'].some((m) => lower.includes(m))
    || /x{4,}/.test(lower)
    || /^(.)\1+$/.test(key);
}

/** Mirror of isMalformedMailKey in email.ts: a SendGrid-shaped
 *  (SG.…) key in the legacy alias (boot uses it AS the Resend key),
 *  internal whitespace, or a quoted paste can never authenticate to
 *  Resend. Keep in sync. */
function isMalformedMailKey(value) {
  const key = String(value || '').trim();
  if (!key) return false;
  // Mirror email.ts: known other-provider prefixes (wrong dashboard
  // row) can never authenticate to Resend (ops 2232).
  return /\s/.test(key) || /^["']/.test(key)
    || /^(?:SG\.|gsk_|sk-|xai-|AIza|AQ\.)/.test(key);
}

/** Mirror of isPlaceholderEmbeddingKey in knowledge-pipeline
 *  embeddings/provider-from-env.ts (and saas-api
 *  utils/knowledge-indexing.ts): a placeholder embedding key
 *  (sk-or-xxxx… from .env.example) shadows a real fallback,
 *  installs a provider that fails auth per embed, and read
 *  'hybrid' + green preflight. Keep in sync. */
function isPlaceholderEmbeddingKey(value) {
  const key = String(value || '').trim();
  if (!key) return false;
  const lower = key.toLowerCase();
  return ['changeme', 'change-me', 'change_me', 'placeholder',
    'your-', 'your_', 'replace-me', 'replace_me', 'example-secret',
    'do-not-use-in-production'].some((m) => lower.includes(m))
    || /x{4,}/.test(lower)
    || /^(.)\1+$/.test(key);
}

/** Mirror of isMalformedEmbeddingKey: internal whitespace or a
 *  quoted paste can never authenticate. Keep in sync. */
function isMalformedEmbeddingKey(value, provider) {
  const key = String(value || '').trim();
  if (!key) return false;
  if (/\s/.test(key) || /^["']/.test(key)) return true;
  if (!provider) return false;
  // Mirror provider-from-env.ts: wrong-provider paste (ops 2232).
  if (/^(?:gsk_|xai-|AIza|AQ\.|re_|SG\.)/.test(key)) return true;
  if (provider === 'openrouter') return key.startsWith('sk-') && !key.startsWith('sk-or-');
  return key.startsWith('sk-ant-') || key.startsWith('sk-or-');
}

/** Mirror of usableBrainApiKey in conversation-orchestrator
 *  conversation-brain.ts: a placeholder/malformed brain (chat)
 *  provider key resolved as the active provider, occupied one of
 *  the fallback ladder's two configured slots, and evicted a real
 *  provider behind it while preflight never looked at these names
 *  at all. Keep in sync. */
function isPlaceholderBrainKey(value) {
  return isPlaceholderEmbeddingKey(value);
}
const BRAIN_KEY_PROVIDERS = {
  GROQ_API_KEY: 'groq', GROQ_API_KEY_2: 'groq', GROQ_API_KEY_3: 'groq',
  GROQ_API_KEY_4: 'groq', GROQ_API_KEY_5: 'groq',
  GEMINI_API_KEY_1: 'gemini', GEMINI_API_KEY_2: 'gemini',
  ANTHROPIC_API_KEY: 'anthropic', XAI_API_KEY: 'grok', GROK_API_KEY: 'grok',
  // LLM_API_KEY: provider unknown (pipeline), shape-only check.
};
const BRAIN_KEY_PREFIXES = {
  groq: ['gsk_'], anthropic: ['sk-ant-'], openrouter: ['sk-or-'],
  grok: ['xai-'], gemini: ['AIza', 'AQ.'],
};
function isMalformedBrainKey(value, provider) {
  if (isMalformedEmbeddingKey(value)) return true;
  if (!provider) return false;
  // Mirror usableBrainApiKey: known other-provider prefix = copied
  // from the wrong dashboard row, 401 per turn (ops 2232).
  const key = String(value || '').trim();
  const own = BRAIN_KEY_PREFIXES[provider] || [];
  return ['gsk_', 'sk-ant-', 'sk-or-', 'xai-', 'AIza', 'AQ.', 're_', 'SG.']
    .some((prefix) => key.startsWith(prefix) && !own.includes(prefix))
    || (key.startsWith('sk-') && !own.some((prefix) => key.startsWith(prefix)));
}
const BRAIN_KEY_NAMES = [...Object.keys(BRAIN_KEY_PROVIDERS), 'LLM_API_KEY'];

/** Mirror of usableModelName (conversation-brain.ts) /
 *  usableEmbeddingModelName (embedding mirrors), ops 0032: a
 *  placeholder/quoted/spaced model override fails every provider
 *  call while keys read configured. Keep in sync. */
function isUnusableModelName(value) {
  const model = String(value || '').trim();
  if (!model) return false;
  return isPlaceholderBrainKey(model) || /\s/.test(model) || /^["']/.test(model);
}
const MODEL_ENV_NAMES = ['GROQ_MODEL', 'GROK_MODEL', 'OPENROUTER_MODEL', 'EMBEDDING_MODEL',
  'GROQ_MODEL_FAST', 'GROQ_MODEL_QUALITY', 'GROK_MODEL_FAST', 'GROK_MODEL_QUALITY',
  'OPENROUTER_MODEL_FAST', 'OPENROUTER_MODEL_QUALITY', 'ANTHROPIC_MODEL',
  'ANTHROPIC_MODEL_FAST', 'ANTHROPIC_MODEL_QUALITY', 'GEMINI_MODEL',
  'GEMINI_MODEL_FAST', 'GEMINI_MODEL_QUALITY'];
const LLM_PROVIDER_PINS = ['groq', 'grok', 'xai', 'openrouter', 'anthropic', 'gemini'];

/** Mirror of isPublicFrontendHost in saas-api services/frontend-url.ts:
 *  reserved/example names, intranet suffixes, single-label names and
 *  private/loopback/link-local IPs cannot carry customer email
 *  links. Keep in sync. security159: the runtime now delegates the
 *  private/intranet half to the shared isPrivateHostname
 *  (security155/157/158); this copy carries the same classes —
 *  local-only suffixes (.lan/.home/.corp/.localdomain), trailing-dot
 *  spellings, CGNAT/TEST-NET ranges and embedded-IPv4 IPv6 literals
 *  — so preflight and runtime judge the same host. */
const NON_PUBLIC_SUFFIXES = [
  'localhost', 'local', 'internal', 'intranet', 'home.arpa', 'arpa', 'onion',
  'alt', 'example', 'invalid', 'test',
  'lan', 'home', 'corp', 'localdomain',
  'example.com', 'example.org', 'example.net', 'example.co.uk',
];
function isPublicFrontendHost(hostname) {
  const host = String(hostname || '').toLowerCase()
    .replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (NON_PUBLIC_SUFFIXES.some((sfx) => host === sfx || host.endsWith(`.${sfx}`))) {
    return false;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return false;
    const [a, b, c] = parts;
    return !(a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 0 && c === 0)
      || (a === 192 && b === 0 && c === 2)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113)
      || a >= 224);
  }
  if (/^\d+(\.\d+)+$/.test(host)) return false;
  if (host.includes(':')) {
    return !(host === '::1' || host === '::'
      || host.startsWith('::ffff:') || host.startsWith('64:ff9b:')
      || host.startsWith('2001:db8:') || host.startsWith('100::')
      || /^fe[89ab]/.test(host) || /^f[cd]/.test(host)
      || /^ff/.test(host));
  }
  return host.includes('.');
}

/** Valid-shaped but guessable encryption key: all-same-byte or a
 *  monotonic byte sequence. Warning only — the key still decrypts
 *  what it encrypted, so runtime must not reject it and orphan
 *  stored strings; the operator should rotate before first use. */
function isLowEntropyEncryptionKey(value) {
  const v = String(value || '').trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) buf = Buffer.from(v, 'hex');
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    buf = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  }
  if (!buf || buf.length !== 32) return false;
  if (buf.every((b) => b === buf[0])) return true;
  let ascending = true;
  let descending = true;
  for (let i = 1; i < buf.length; i++) {
    if (buf[i] !== (buf[i - 1] + 1) % 256) ascending = false;
    if (buf[i] !== (buf[i - 1] + 255) % 256) descending = false;
  }
  return ascending || descending;
}

/**
 * Mirror of parseEncryptionKey in saas-api services/db-connector.ts
 * exactly (charset + decoded length). The previous Buffer-only check
 * accepted values the runtime rejects (e.g. internal whitespace from a
 * wrapped paste), so preflight passed and connectors failed per-request.
 */
function isValidEncryptionKey(value) {
  const v = String(value || '').trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) buf = Buffer.from(v, 'hex');
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    buf = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  }
  // All-zero is a known placeholder key, not a secret: it parsed as
  // "configured" in health/preflight while anyone could decrypt.
  return !!buf && buf.length === 32 && buf.some((b) => b !== 0);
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
  // Raw comparison: get() trims, so " production " previously slipped
  // past this guard entirely (ops-nodeenv-1832 failing on live base).
  const nodeEnvNearMiss = get('NODE_ENV').toLowerCase();
  if ((env.NODE_ENV || '') !== 'production' && (nodeEnvNearMiss === 'production' || nodeEnvNearMiss === 'prod')) {
    errors.push('NODE_ENV: only the exact value "production" is canonical — this near-miss value (case/whitespace/"prod") is treated as production-like by hardening but is not the exact value other tooling and logs expect; set it to exactly "production"');
  }

  const required = [
    ['JWT_SECRET', 'JWT signing (saas-api + pipeline)', strongSecret(32)],
    ['WIDGET_SECRET', 'widget token signing', strongSecret(32)],
    // Mirror configuredOwnerEmail (saas-api utils/owner-email.ts):
    // one strict mailbox, bare or display-name form, surrounding
    // whitespace trimmed at runtime. The old includes('@') passed
    // "owner@", "@x.com", "a@b", two addresses and CRLF junk —
    // every owner gate then silently never matched (owner lockout)
    // while preflight stayed green.
    ['OWNER_EMAIL', 'owner login email (required unconditionally; single valid mailbox)', (v) => !!parseMailbox(v)],
    // Must be a COMPLETE bcrypt hash, never the plaintext password.
    // Mirror isValidBcryptHash (saas-core auth): prefix-only let a
    // truncated paste, a cost outside 04-31 (bcryptjs compare
    // throws), or junk in the body pass preflight + boot green
    // while owner login could never succeed — silent owner lockout.
    ['OWNER_PASSWORD', 'owner login complete bcrypt HASH (60 chars, $2b$<cost 04-31>$..., not plaintext or a truncated paste)',
      (v) => /^\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$/.test(v)],
  ];
  if (production) {
    required.push(
      ['DATABASE_URL', 'PostgreSQL connection (no SQLite fallback in production)',
        (v) => /^postgres(ql)?:\/\//.test(v)],
      ['APP_URL', 'public frontend URL for email links/redirects (https, publicly reachable host — not localhost/example/private/intranet)',
        // Parseable https URL with a PUBLIC host: the old prefix
        // check let "https://" (no host) pass, and https+host let
        // localhost / app.example.com / private IPs pass while every
        // verify/reset link pointed somewhere no customer can open
        // (runtime now falls back, ops 1432; dashboard value must
        // still be fixed).
        (v) => { try { const u = new URL(v); return u.protocol === 'https:' && isPublicFrontendHost(u.hostname); } catch { return false; } }],
      ['PIPELINE_URL', 'internal pipeline-orchestrator URL', (v) => /^https?:\/\//.test(v)],
      ['INTERNAL_SYNC_KEY', 'saas-api to pipeline sync auth', strongSecret(32)],
    );
    if (!get('OPENROUTER_API_KEY') && !get('OPENAI_API_KEY')) {
      errors.push('OPENROUTER_API_KEY (or OPENAI_API_KEY fallback): required in production for embeddings');
    } else {
      // First non-blank key is the one embedding selection uses;
      // a placeholder/malformed value there shadows a real
      // fallback and fails provider auth on every embed while
      // retrieval claimed hybrid. Error, name + rule only.
      const embeddingKeyName = get('OPENROUTER_API_KEY') ? 'OPENROUTER_API_KEY' : 'OPENAI_API_KEY';
      if (isPlaceholderEmbeddingKey(get(embeddingKeyName))) {
        errors.push(`${embeddingKeyName}: set to a placeholder value — knowledge embeddings will fail provider auth on every embed; set the real API key`);
      } else if (isMalformedEmbeddingKey(get(embeddingKeyName), embeddingKeyName === 'OPENROUTER_API_KEY' ? 'openrouter' : 'openai')) {
        errors.push(`${embeddingKeyName}: set to an unusable value (wrong-provider key shape, internal whitespace or quoted paste) — knowledge embeddings will fail provider auth on every embed; set the real API key`);
      }
    }
    // Split-brain: the saas-api LLM/embedding keys above are
    // checked, but the pipeline-orchestrator reads a DIFFERENT
    // name (LLM_API_KEY, in render.yaml) and only reports
    // 'degraded' on its own health when it is missing — nothing
    // in boot logs said so. Warning, not error: degraded is a
    // designed fallback, but it must not be silent.
    if (!get('LLM_API_KEY')) {
      warnings.push('LLM_API_KEY: not set — pipeline-orchestrator runs degraded (its LLM key is a different env name from the saas-api GROQ/OPENROUTER keys); set it unless degraded pipeline is intended');
    }
    // Brain (chat) provider keys: any SET but placeholder/malformed
    // value is an operator-believes-configured key that fails auth
    // on every turn and (pre-fix) evicted a real provider from the
    // 2-slot fallback ladder. Error by name, like mail/embedding.
    // OPENROUTER_API_KEY is already error-checked above as the
    // chosen embedding key whenever it is set.
    for (const name of BRAIN_KEY_NAMES) {
      if (!get(name)) continue;
      if (isPlaceholderBrainKey(get(name))) {
        errors.push(`${name}: set to a placeholder value — the brain provider will fail auth on every turn; set the real API key or unset it`);
      } else if (isMalformedBrainKey(get(name), BRAIN_KEY_PROVIDERS[name])) {
        errors.push(`${name}: set to an unusable value (wrong-provider key shape, internal whitespace or quoted paste) — the brain provider will fail auth on every turn; set the real API key or unset it`);
      }
    }
    // No usable brain key at all = heuristic answers. Designed
    // fallback, but never silently green (warning, like LLM_API_KEY).
    const usableBrainKey = [...BRAIN_KEY_NAMES, 'OPENROUTER_API_KEY']
      .filter((name) => name !== 'LLM_API_KEY')
      .some((name) => get(name) && !isPlaceholderBrainKey(get(name)) && !isMalformedBrainKey(get(name), name === 'OPENROUTER_API_KEY' ? 'openrouter' : BRAIN_KEY_PROVIDERS[name]));
    if (!usableBrainKey) {
      warnings.push('brain provider keys: no usable GROQ/XAI/GROK/OPENROUTER/ANTHROPIC/GEMINI key — chat answers fall back to heuristics, not the LLM brain; set a real provider key');
    }
    // LLM_PROVIDER pin typo/unknown value silently auto-detected a
    // different provider (cost/latency/quality surprise) with
    // preflight green; groq/gemini pins did nothing at all before
    // ops 0032. Error by name; unset = auto-detect stays valid.
    const llmProviderPin = get('LLM_PROVIDER').trim().toLowerCase();
    if (llmProviderPin && !LLM_PROVIDER_PINS.includes(llmProviderPin)) {
      errors.push('LLM_PROVIDER: set to an unknown provider pin — expected one of groq|grok|xai|openrouter|anthropic|gemini or unset for auto-detect; an unknown value silently serves from a different provider');
    }
    // Model overrides: placeholder/quoted/spaced names fail every
    // provider call while the key reads configured (ops 0032).
    // Runtime falls back to the default model; the dashboard value
    // must still be fixed or unset.
    for (const name of MODEL_ENV_NAMES) {
      if (isUnusableModelName(get(name))) {
        errors.push(`${name}: set to an unusable model name (placeholder, quoted or spaced paste) — provider calls with it fail; set a real model id or unset it for the default`);
      }
    }
    if (!get('RESEND_API_KEY') && !get('SENDGRID_API_KEY')) {
      errors.push('RESEND_API_KEY (or legacy SENDGRID_API_KEY): required in production for auth email');
    } else {
      // First non-blank key is the one boot builds the provider
      // with; a placeholder there (re_xxxx… copied from
      // .env.example) fails provider auth on every send while
      // health/preflight read configured. Error, name + rule only.
      const mailKeyName = get('RESEND_API_KEY') ? 'RESEND_API_KEY' : 'SENDGRID_API_KEY';
      if (isPlaceholderMailKey(get(mailKeyName))) {
        errors.push(`${mailKeyName}: set to a placeholder value — auth email will fail provider auth on every send; set the real Resend API key`);
      } else if (isMalformedMailKey(get(mailKeyName))) {
        // SG.… in the legacy alias, internal whitespace, quoted
        // paste: boot builds the Resend provider with it and every
        // send fails auth while health/preflight read configured.
        errors.push(`${mailKeyName}: set to an unusable value (wrong-provider key shape, internal whitespace, or quoted paste) — it is used as the Resend API key and auth email will fail provider auth on every send; set the real Resend API key`);
      }
    }
    for (const flag of DANGEROUS_PRODUCTION_FLAGS) {
      if (get(flag).toLowerCase() === 'true') {
        errors.push(`${flag}: must not be "true" in production (disables a private-host/SSRF guard)`);
      }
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
  // Surrounding whitespace on DATABASE_URL / mail keys: runtime
  // trims (db select, both mail stacks), preflight already trimmed
  // for its shape checks, so a pasted trailing newline used to
  // crash-loop boot (DATABASE_URL shape check) or fail provider
  // auth per-email while preflight stayed green. Warn to fix the
  // dashboard value; name + rule only, never the value.
  // OWNER_PASSWORD joins the same list: owner-auth boot and the
  // /login parity path trim it, so a wrapped paste works — but the
  // dashboard value should still be the exact hash. The embedding
  // keys join too: selection trims before the Authorization
  // header, so a wrapped paste works — fix the dashboard value.
  for (const key of ['DATABASE_URL', 'RESEND_API_KEY', 'SENDGRID_API_KEY', 'OWNER_PASSWORD', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', ...BRAIN_KEY_NAMES]) {
    const raw = env[key] || '';
    if (raw.trim() && raw !== raw.trim()) {
      warnings.push(`${key}: has surrounding whitespace — the runtime trims it, but fix the dashboard value to the exact value with no leading/trailing whitespace`);
    }
  }
  // Mirror googleConfig (saas-api routes/auth.ts): the pair is
  // trimmed before Google sees it, and a value with internal
  // whitespace (wrapped paste) is treated as not configured so
  // Google sign-in disables instead of failing at Google. Warn so
  // the dashboard value gets fixed; name + rule only.
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    const raw = env[key] || '';
    if (!raw.trim()) continue;
    if (/\s/.test(raw.trim())) {
      warnings.push(`${key}: contains internal whitespace — it is treated as not configured and Google sign-in stays disabled; re-paste the exact value with no spaces or line breaks`);
    } else if (raw !== raw.trim()) {
      warnings.push(`${key}: has surrounding whitespace — the runtime trims it, but fix the dashboard value to the exact credential with no leading/trailing whitespace`);
    }
  }
  // Unset EMAIL_FROM is the same trap as resend.dev: both mail stacks
  // fall back to onboarding@resend.dev (owner-only delivery). Malformed
  // values are rejected by the provider per-email. Warn on all three.
  const deliverableSender = isCustomerDeliverableSender(get('EMAIL_FROM'));
  if (production && !deliverableSender) {
    warnings.push('EMAIL_FROM: unset, malformed, on resend.dev, or on a reserved/example/platform domain that can never be verified — Resend only delivers to the account owner; verify a sending domain and set EMAIL_FROM to an address on it');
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
  const chosenMailKey = get('RESEND_API_KEY') || get('SENDGRID_API_KEY');
  if (production && requireVerification === 'true' && (!deliverableSender || !chosenMailKey || isPlaceholderMailKey(chosenMailKey) || isMalformedMailKey(chosenMailKey))) {
    // Lockout trap: unverified users cannot log in and the fresh
    // verification link cannot reach them. Preflight error, so the
    // flip is blocked until mail delivery on a verified domain works.
    errors.push('REQUIRE_EMAIL_VERIFICATION: "true" while EMAIL_FROM cannot deliver to customers or no RESEND_API_KEY/SENDGRID_API_KEY is set — unverified users would be locked out with no working verification email; verify the sending domain and set the mail key first');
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
  // Heap-cap overrides (scripts/start-prod.js heapCapOptions):
  // decimal digits only, 64..4096, anything else silently falls
  // back to the safe default. Without this warning an extra-zero
  // typo (32000) or junk value left no trace in boot logs — the
  // operator believes their cap is live when the default is.
  // Mirror heapCapOptions exactly; warn, never print the value,
  // and warning not error: boot continues on the safe default.
  for (const key of ['BURFLOW_SAAS_HEAP_MB', 'BURFLOW_ORCHESTRATOR_HEAP_MB', 'BURFLOW_MIGRATION_HEAP_MB']) {
    const value = get(key);
    if (!value) continue;
    const parsed = /^[0-9]+$/.test(value) ? Number(value) : NaN;
    if (!(parsed >= 64 && parsed <= 4096)) {
      warnings.push(`${key}: set but invalid — expected an integer 64-4096 (MB); this value is ignored and the safe default heap cap is used instead`);
    }
  }
  // Migration timeout override (scripts/start-prod.js
  // resolveMigrationTimeoutMs): decimal digits only, 1000..900000,
  // anything else silently falls back to the 240s default. Same
  // silently-ignored class as the heap overrides above: an
  // extra-zero typo (2400000) or seconds-thinking (240) left no
  // trace in boot logs. Mirror the resolver exactly; warn, never
  // print the value, warning not error — boot stays bounded.
  const migrationTimeout = get('BURFLOW_MIGRATION_TIMEOUT_MS');
  if (migrationTimeout) {
    const parsed = /^[0-9]+$/.test(migrationTimeout) ? Number(migrationTimeout) : NaN;
    if (!(parsed >= 1000 && parsed <= 900000)) {
      warnings.push('BURFLOW_MIGRATION_TIMEOUT_MS: set but invalid — expected an integer 1000-900000 (ms); this value is ignored and the default 240000ms migration timeout is used instead');
    }
  }
  // Inspector flags in NODE_OPTIONS: children have them stripped
  // (scripts/start-prod.js heapCapOptions — --inspect-brk would hang
  // every child waiting for a debugger, --inspect makes all three
  // fight for one port), but the supervisor itself still honours
  // them: --inspect-brk hangs boot before anything listens, and
  // --inspect on a non-loopback host is remote code execution for
  // anyone who can reach the port. Warn in production; name + rule
  // only, the value is never echoed.
  if (production && /(?:^|\s)--(?:inspect(?:-brk|-port)?|debug(?:-brk)?)(?:=|\s|$)/.test(get('NODE_OPTIONS'))) {
    warnings.push('NODE_OPTIONS: contains an inspector/debug flag — children have it stripped, but the supervisor honours it (boot can hang waiting for a debugger, a non-loopback inspector is remote code execution); remove it in production');
  }
  // Memory flags in NODE_OPTIONS (--max-heap-size /
  // --max-semi-space-size / --stack-size): children have them
  // stripped (scripts/start-prod.js heapCapOptions — measured:
  // --max-heap-size=8192 beside a 64 MB old-space cap gives a
  // 12352 MB heap limit, --max-semi-space-size=512 gives 1600 MB,
  // so they silently defeat the bounded caps and restore kernel
  // OOM-killer behaviour on the 512 MB container), but the
  // supervisor itself still honours them and its CLI cap does not
  // neutralise them. Warn in production; name + rule only.
  if (production && /(?:^|\s)--(?:max-heap-size|max-semi-space-size|stack-size)(?:=|\s|$)/.test(get('NODE_OPTIONS'))) {
    warnings.push('NODE_OPTIONS: contains a memory flag (--max-heap-size/--max-semi-space-size/--stack-size) — children have it stripped because it defeats the bounded heap caps, but the supervisor honours it; remove it in production and use the BURFLOW_*_HEAP_MB overrides instead');
  }
  // Diagnostic/profiling flags in NODE_OPTIONS: children have them
  // stripped (scripts/start-prod.js heapCapOptions — measured: a
  // --report-uncaught-exception report contains env values
  // verbatim, heap snapshots/core dumps dump memory, profilers
  // write a file on every exit, --trace-env/--trace-tls flood
  // logs), but the supervisor itself still honours them: its own
  // report/core dump would put every container secret on disk,
  // and --abort-on-uncaught-exception aborts it past the graceful
  // child shutdown, orphaning children holding port/DB. Warn in
  // production; name + rule only, the value is never echoed.
  if (production && /(?:^|\s)--(?:abort-on-uncaught-exception|cpu-prof(?:-dir|-interval|-name)?|heap-prof(?:-dir|-interval|-name)?|heapsnapshot-(?:near-heap-limit|signal)|report-(?:uncaught-exception|on-fatalerror|on-signal|signal|directory|dir|filename|compact|exclude-network|exclude-env)|diagnostic-dir|trace-env(?:-js-stack|-native-stack)?|trace-tls)(?:=|\s|$)/.test(get('NODE_OPTIONS'))) {
    warnings.push('NODE_OPTIONS: contains a diagnostic/profiling flag (--report-*/--heapsnapshot-*/--cpu-prof/--heap-prof/--abort-on-uncaught-exception/--trace-env/--trace-tls) — children have it stripped because diagnostic reports and heap snapshots write env values/memory to disk and profilers write a file on every exit, but the supervisor honours it; remove it in production');
  }
  // Runtime/security flags in NODE_OPTIONS: children have them
  // stripped (scripts/start-prod.js heapCapOptions — measured:
  // --tls-keylog writes TLS session keys to disk, --tls-min-*/
  // --openssl-config downgrade outbound TLS, --insecure-http-
  // parser weakens HTTP parsing, --unhandled-rejections=none
  // swallows crashes so nothing restarts, --watch recursively
  // spawns watchers, --permission denies fs/spawn,
  // --max-http-header-size removes the header memory bound,
  // --trace-events-enabled/--perf-* write files), but the
  // supervisor itself still honours them. Warn in production;
  // name + rule only, the value is never echoed.
  if (production && /(?:^|\s)--(?:tls-keylog|tls-cipher-list|tls-(?:min|max)-v1\.[0-3]|openssl-config|enable-fips|force-fips|insecure-http-parser|http-parser|unhandled-rejections|watch(?:-path|-preserve-output)?|permission(?:-audit)?|allow-(?:fs-read|fs-write|child-process|worker|wasi)|max-http-header-size|trace-(?:events-enabled|event-file-pattern|promises|uncaught|sigint|exit)|perf-(?:basic-prof|prof(?:-unwinding-info)?)|redirect-warnings|secure-heap(?:-min)?)(?:=|\s|$)/.test(get('NODE_OPTIONS'))) {
    warnings.push('NODE_OPTIONS: contains a runtime/security flag (--tls-keylog/--tls-min-*/--openssl-config/--insecure-http-parser/--unhandled-rejections/--watch/--permission/--max-http-header-size/--trace-events-enabled/--perf-*) — children have it stripped because it writes TLS session keys to disk, downgrades TLS/HTTP parsing, swallows crashes, recursively spawns watchers or removes memory bounds, but the supervisor honours it; remove it in production');
  }
  // Breakage flags in NODE_OPTIONS: children have them stripped
  // (scripts/start-prod.js heapCapOptions — measured:
  // --throw-deprecation crashes on deprecated API calls in
  // dependencies, --disable-proto throws/drops __proto__
  // assignment, --frozen-intrinsics freezes prototypes so
  // polyfill code throws at load, --conditions=development loads
  // development package builds in prod), but the supervisor
  // itself still honours them. Warn in production; name + rule
  // only, the value is never echoed.
  if (production && /(?:^|\s)--(?:throw-deprecation|disable-proto|frozen-intrinsics|conditions)(?:=|\s|$)/.test(get('NODE_OPTIONS'))) {
    warnings.push('NODE_OPTIONS: contains a breakage flag (--throw-deprecation/--disable-proto/--frozen-intrinsics/--conditions) — children have it stripped because it crashes deprecated-API/polyfill code in dependencies or loads development package builds, but the supervisor honours it; remove it in production');
  }
  for (const key of ['EMAIL_REPLY_TO', 'SALES_NOTIFY_EMAIL']) {
    // Mirror firstValidEmail (saas-api services/email.ts): a single
    // bare or display-name mailbox is honoured as-is; a comma list
    // uses only the first valid address (the rest are dropped, not
    // "silently ignored" wholesale as this warning used to claim);
    // no valid address at all is silently ignored.
    const value = get(key);
    if (!value || parseMailbox(value)) continue;
    const firstValid = value.split(',').map((p) => parseMailbox(p)).find(Boolean);
    if (firstValid) {
      warnings.push(`${key}: set but not a single valid email address — only the first valid address is used at runtime, the rest are ignored`);
    } else {
      warnings.push(`${key}: set but not a single valid email address — it is silently ignored at runtime`);
    }
  }
  // WhatsApp channel (routes/whatsapp.ts + saas-core whatsapp-client
  // + copilot-autopilot): all five names or none. A partial set
  // previously preflighted green while inbound was silently dropped
  // (tenant/phone mismatch), 500-refused (no app secret), 403 on the
  // Meta handshake (no verify token) or outbound failed per message
  // (no token/phone id) — the operator believed the channel live.
  // All-unset is the designed optional-off state and stays silent.
  // Warning, not error: the app boots and other channels work.
  // Names only, never values.
  if (production) {
    const waNames = ['WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET',
      'WHATSAPP_TENANT_ID', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_TOKEN'];
    const waSet = waNames.filter((k) => (env[k] || '') !== '');
    const waMissing = waNames.filter((k) => !get(k));
    if (waSet.length && waMissing.length) {
      warnings.push(`WHATSAPP_*: partially configured — missing ${waMissing.join(', ')}; inbound WhatsApp is dropped/refused and outbound fails until all five WHATSAPP_* values are set, or unset all five to disable the channel`);
    } else if (waSet.length) {
      const waPadded = waNames.filter((k) => env[k] !== get(k));
      if (waPadded.length) {
        warnings.push(`${waPadded.join(', ')}: has surrounding whitespace — the runtime trims it, but fix the dashboard value to the exact value with no leading/trailing whitespace`);
      }
      if (!/^\d+$/.test(get('WHATSAPP_PHONE_NUMBER_ID'))) {
        warnings.push('WHATSAPP_PHONE_NUMBER_ID: set but not numeric — Meta phone_number_id is a numeric id, not the phone number; a phone-number paste never matches inbound payloads and outbound calls fail');
      }
      for (const key of ['WHATSAPP_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN']) {
        if (isPlaceholder(get(key)) || /x{4,}/i.test(get(key))) {
          warnings.push(`${key}: set to a placeholder value — WhatsApp handshake/signature/outbound auth will fail; set the real Meta value`);
        }
      }
      for (const key of ['WHATSAPP_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_TENANT_ID']) {
        if (/\s/.test(get(key))) {
          warnings.push(`${key}: contains internal whitespace — a wrapped paste can never authenticate or match; re-paste the exact value with no spaces or line breaks`);
        }
      }
    }
  }
  if (production) {
    // Mirror MailerService.fromEnv (saas-core mailer.ts) exactly:
    // SMTP is used only with a non-blank MAILER_SMTP_HOST AND a
    // digits-only in-range MAILER_SMTP_PORT (both trimmed). This
    // previously warned "lead-alert mail uses SMTP" on host alone,
    // while host without a valid port silently fell back to
    // Resend/console, parseInt junk ('587abc', '0', '99999') became
    // a per-send-failing transport, and port/user/pass/secure
    // without a host were silently ignored. Names/rules only.
    const smtpHost = get('MAILER_SMTP_HOST');
    const smtpPortRaw = get('MAILER_SMTP_PORT');
    const smtpPortValid = /^\d+$/.test(smtpPortRaw)
      && Number(smtpPortRaw) >= 1 && Number(smtpPortRaw) <= 65535;
    const smtpOthers = ['MAILER_SMTP_PORT', 'MAILER_SMTP_USER',
      'MAILER_SMTP_PASS', 'MAILER_SMTP_SECURE'].filter((k) => get(k));
    if (!smtpHost && smtpOthers.length) {
      warnings.push(`MAILER_SMTP_HOST: missing or blank while ${smtpOthers.join(', ')} set — the partial SMTP set is ignored and lead-alert mail uses Resend/console; set MAILER_SMTP_HOST with a valid MAILER_SMTP_PORT, or unset the MAILER_SMTP_* values`);
    } else if (smtpHost && !smtpPortValid) {
      warnings.push('MAILER_SMTP_PORT: missing or invalid (digits only, 1-65535) while MAILER_SMTP_HOST is set — SMTP is ignored and lead-alert mail falls back to Resend/console; set a valid MAILER_SMTP_PORT or unset MAILER_SMTP_HOST');
    } else if (smtpHost) {
      // MailerService.fromEnv prefers SMTP over Resend for lead
      // alerts, while auth mail always uses Resend — a stale SMTP
      // host silently splits the two stacks after a verified-domain
      // switch.
      warnings.push('MAILER_SMTP_HOST: set — lead-alert mail uses SMTP, not Resend (auth mail still uses Resend); unset it unless SMTP is intended');
      if ((env.MAILER_SMTP_HOST || '') !== smtpHost) {
        warnings.push('MAILER_SMTP_HOST: has surrounding whitespace — the runtime trims it, but fix the dashboard value to the exact host with no leading/trailing whitespace');
      }
      if (isPlaceholder(smtpHost) || /^your[-_]/i.test(smtpHost)) {
        warnings.push('MAILER_SMTP_HOST: set to a placeholder value — SMTP delivery will fail per send; set the real SMTP host or unset the MAILER_SMTP_* values');
      }
      if (get('MAILER_SMTP_USER') && !get('MAILER_SMTP_PASS')) {
        warnings.push('MAILER_SMTP_PASS: missing while MAILER_SMTP_USER is set — SMTP auth will fail per send; set both or neither');
      }
      if (!get('MAILER_SMTP_USER') && get('MAILER_SMTP_PASS')) {
        warnings.push('MAILER_SMTP_USER: missing while MAILER_SMTP_PASS is set — the password is ignored and SMTP sends unauthenticated; set both or neither');
      }
      const secure = env.MAILER_SMTP_SECURE || '';
      if (secure && secure !== 'true' && secure !== 'false') {
        warnings.push('MAILER_SMTP_SECURE: only the exact values "true"/"false" are honoured — this value is treated as false (no implicit TLS); set it to exactly "true" for port 465-style implicit TLS');
      } else if (Number(smtpPortRaw) === 465 && secure !== 'true') {
        warnings.push('MAILER_SMTP_PORT: 465 is the implicit-TLS port but MAILER_SMTP_SECURE is not exactly "true" — the plaintext attempt will fail against an implicit-TLS server; set MAILER_SMTP_SECURE=true or use the STARTTLS port (usually 587)');
      }
    }
  }
  // Dead lead-alert webhook var (ops 1232, 2026-12-26):
  // LEAD_ALERT_WEBHOOK_URL is read nowhere at runtime — lead alerts
  // dispatch only to per-tenant config (Slack/custom webhook/alert
  // emails), deliberately with no global env fallback because a
  // global webhook would receive every tenant's lead PII. An
  // operator setting it believed lead alerts were wired while none
  // ever fired, and preflight stayed silent. Warn by name in every
  // env; the value (a webhook URL is a secret) is never echoed.
  if (get('LEAD_ALERT_WEBHOOK_URL')) {
    warnings.push('LEAD_ALERT_WEBHOOK_URL: set but not read — there is no global lead-alert webhook (it would receive every tenant\'s lead PII); lead alerts go to per-tenant Slack/custom webhook/alert-email config only, so unset it and configure the tenant instead');
  }
  // Scheduler off-switches + LOG_LEVEL (ops1432): runtime honours
  // trimmed case-folded "off" (reminder-dispatch, copilot-autopilot)
  // and normalizes LOG_LEVEL with an "info" fallback (logger
  // resolveLogLevel — raw junk/padded values used to throw inside
  // pino at import time). Mirror exactly: junk scheduler values
  // leave the scheduler ON, junk LOG_LEVEL is ignored, and
  // silent/fatal hide error logs. Names/rules only.
  for (const key of ['REMINDER_SCHEDULER', 'AUTOPILOT_SCHEDULER']) {
    const v = get(key).toLowerCase();
    if (v && v !== 'off' && v !== 'on') {
      warnings.push(`${key}: set but not the exact value "off" — the scheduler stays ON and this value is ignored; set it to exactly "off" to disable, or unset it`);
    }
  }
  const logLevel = get('LOG_LEVEL').toLowerCase();
  if (logLevel && !['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'].includes(logLevel)) {
    warnings.push('LOG_LEVEL: set but not a valid level (trace|debug|info|warn|error|fatal|silent) — it is ignored and "info" is used; set a valid level or unset it');
  } else if (logLevel === 'silent' || logLevel === 'fatal') {
    warnings.push('LOG_LEVEL: set to a level that hides error logs in production — boot/deploy failures will be invisible; set "info" (or "warn") unless silencing is intended');
  }
  // Build-proof values (ops 0232, 2026-12-26): health commit/version
  // are the deploy/rollback proof an operator compares to the
  // expected SHA. Runtime canonicalises (resolveBuildCommit /
  // resolveAppVersion in saas-api env-config): trim + one quote pair
  // stripped, blank = unset, commit must be 7-40 hex or it reads
  // null, version with internal whitespace falls back to 1.0.0.
  // Mirror exactly: warn on junk that loses the proof and on
  // padded/quoted values the runtime has to repair; blank is the
  // correct unset semantics and stays silent. Names/rules only.
  const normalizeProof = (raw) => {
    let v = (raw || '').trim();
    if (v.length >= 2
      && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1).trim();
    }
    return v;
  };
  for (const key of ['RENDER_GIT_COMMIT', 'GIT_COMMIT']) {
    const raw = env[key] || '';
    const v = normalizeProof(raw);
    if (!v) continue;
    if (!/^[0-9a-f]{7,40}$/i.test(v)) {
      warnings.push(`${key}: set but not a git SHA (7-40 hex) — health commit proof ignores it and reads null unless the other commit variable is valid; set the real commit SHA or unset it`);
    } else if (raw !== v) {
      warnings.push(`${key}: normalized at runtime (trimmed/unquoted) for the health commit proof — fix the dashboard value to the exact SHA with no surrounding whitespace or quotes`);
    }
  }
  {
    const raw = env.APP_VERSION || '';
    const v = normalizeProof(raw);
    if (v && /[\s\u0000-\u001f\u007f]/.test(v)) {
      warnings.push('APP_VERSION: contains internal whitespace/control characters — it is ignored and health version falls back to 1.0.0; set a single-token version (e.g. 2.4.1) or unset it');
    } else if (v && raw !== v) {
      warnings.push('APP_VERSION: normalized at runtime (trimmed/unquoted) for the health version proof — fix the dashboard value to the exact version with no surrounding whitespace or quotes');
    }
  }
  // Crawl currency/locale + embedding dimension (ops 1632): runtime
  // normalizes (normalizeCrawlCurrency/normalizeCrawlLocale in
  // saas-core structured-data, resolveEmbeddingDimension in saas-api
  // env-config) — junk currency used to be indexed into product
  // records as the price label, junk locale threw inside fetch
  // Headers, parseInt dimension junk silently skewed the storage
  // quota estimate. Mirror exactly. Names/rules only.
  const crawlCurrencyRaw = env.CRAWL_CURRENCY || '';
  const crawlCurrency = get('CRAWL_CURRENCY').toUpperCase();
  if (crawlCurrency && !/^[A-Z]{3}$/.test(crawlCurrency)) {
    warnings.push('CRAWL_CURRENCY: set but not an ISO currency code (3 letters, e.g. AUD) — it is ignored, crawled prices are labelled "currency unconfirmed" and no cart_currency cookie is sent; set a valid code or unset it');
  } else if (crawlCurrency && crawlCurrencyRaw !== crawlCurrency) {
    warnings.push('CRAWL_CURRENCY: normalized at runtime (trimmed/uppercased) — fix the dashboard value to the exact uppercase ISO code');
  }
  const crawlLocaleRaw = env.CRAWL_LOCALE || '';
  const crawlLocale = get('CRAWL_LOCALE');
  if (crawlLocale && !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(crawlLocale)) {
    warnings.push('CRAWL_LOCALE: set but not a valid locale (e.g. en-AU) — it is ignored and scans send Accept-Language en-US; set a valid locale or unset it');
  } else if (crawlLocale && crawlLocaleRaw !== crawlLocale) {
    warnings.push('CRAWL_LOCALE: normalized at runtime (trimmed) — fix the dashboard value to the exact locale with no surrounding whitespace');
  }
  const embeddingDimension = get('EMBEDDING_DIMENSION');
  if (embeddingDimension) {
    const dimValid = /^\d+$/.test(embeddingDimension)
      && Number(embeddingDimension) >= 16 && Number(embeddingDimension) <= 8192;
    if (!dimValid) {
      warnings.push('EMBEDDING_DIMENSION: set but not a strict integer 16-8192 — it is ignored and 1536 is used for the storage-quota estimate; set the dimension matching EMBEDDING_MODEL or unset it');
    } else if (production && Number(embeddingDimension) !== 1536) {
      // Default model is text-embedding-3-small (1536 native); a
      // different dimension with no model pin is usually the dev
      // compose 128 leaking into production, which under-estimates
      // storage quota ~12x. A pinned non-default model is the
      // operator's choice and stays silent.
      const embeddingModel = get('EMBEDDING_MODEL');
      if (!embeddingModel || embeddingModel.includes('text-embedding-3-small')) {
        warnings.push('EMBEDDING_DIMENSION: does not match the default embedding model text-embedding-3-small (1536) and no EMBEDDING_MODEL pin explains it — the storage-quota estimate will be wrong (a dev 128 leaking into production under-estimates ~12x); set 1536, pin the matching EMBEDDING_MODEL, or unset it');
      }
    }
  }
  // Async pool + HTTP timeouts (ops 1832): the pool is default-ON
  // when DATABASE_URL is present (saas-core db/select
  // isAsyncDbPoolEnabled) but any unrecognised explicit value turns
  // it OFF — the sync-bridge latency bottleneck returns while the
  // operator believes they enabled it. POOL_MAX and the HTTP
  // timeouts are strict digits (junk ignored for the default,
  // out-of-range clamped). Mirror exactly. Names/rules only.
  const poolRaw = env.BURFLOW_ASYNC_DB_POOL || '';
  const poolFlag = get('BURFLOW_ASYNC_DB_POOL').toLowerCase();
  const poolOn = ['1', 'true', 'yes', 'on'];
  const poolOff = ['0', 'false', 'no', 'off'];
  if (poolFlag && !poolOn.includes(poolFlag) && !poolOff.includes(poolFlag)) {
    warnings.push('BURFLOW_ASYNC_DB_POOL: set but not a recognised value (1/true/yes/on or 0/false/no/off) — the async DB pool stays OFF even though it defaults ON when DATABASE_URL is set, so chat runs on the sync bridge only; set a recognised value or unset it');
  } else if (poolFlag && poolRaw !== poolFlag) {
    warnings.push('BURFLOW_ASYNC_DB_POOL: normalized at runtime (trimmed/lowercased) — fix the dashboard value to the exact recognised spelling');
  }
  const strictTuning = (key, def, min, max) => {
    const raw = env[key] || '';
    const v = get(key);
    if (!v) return;
    if (!/^\d+$/.test(v) || Number(v) === 0 && def !== null && min > 0 && key.startsWith('BURFLOW_HTTP')) {
      warnings.push(`${key}: set but not a strict positive integer — it is ignored and ${def} is used; set a plain integer or unset it`);
    } else if (Number(v) < min || Number(v) > max) {
      warnings.push(`${key}: outside the honoured range ${min}-${max} — it is clamped at runtime, so the effective value is not the one set; set a value inside the range or unset it`);
    } else if (raw !== v) {
      warnings.push(`${key}: normalized at runtime (trimmed) — fix the dashboard value to the exact integer with no surrounding whitespace`);
    }
  };
  strictTuning('BURFLOW_ASYNC_DB_POOL_MAX', 5, 1, 10);
  strictTuning('BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS', 65000, 10000, 300000);
  strictTuning('BURFLOW_HTTP_REQUEST_TIMEOUT_MS', 120000, 30000, 600000);

  // SITE_URL / DEBUG_CONVERSATION / BURFLOW_KNOWLEDGE_QUALITY
  // (ops2032): SITE_URL went raw into sitemap <loc> values and the
  // sitemap default host did not match render.yaml/live;
  // DEBUG_CONVERSATION was bare truthiness, so "false"/"0" turned
  // per-turn debug logging ON in production logs; the knowledge-
  // quality dark flag (P0, stays OFF) silently ignored junk.
  // Runtime now canonicalises SITE_URL (resolveSiteUrl) and uses
  // 1/true/yes/on opt-in for DEBUG_CONVERSATION; mirror exactly.
  // Names/rules only, never values.
  const siteRaw = env.SITE_URL || '';
  const siteVal = get('SITE_URL');
  if (siteVal) {
    let siteCanon = null;
    let siteProto = '';
    if (!/\s/.test(siteVal)) {
      try {
        const u = new URL(siteVal);
        if ((u.protocol === 'http:' || u.protocol === 'https:')
          && !u.username && !u.password && !u.search && !u.hash) {
          siteCanon = u.origin + u.pathname.replace(/\/+$/, '');
          siteProto = u.protocol;
        }
      } catch { siteCanon = null; }
    }
    if (siteCanon === null) {
      warnings.push('SITE_URL: set but not an http/https origin (missing scheme, query/hash, userinfo or whitespace) — it is ignored and sitemap locs use the default https://bur-flow.vercel.app; set a plain origin like https://bur-flow.vercel.app or unset it');
    } else if (siteRaw !== siteCanon) {
      warnings.push('SITE_URL: normalized at runtime (trimmed/trailing slash/host case) — fix the dashboard value to the exact canonical origin');
    } else if (production && siteProto === 'http:') {
      warnings.push('SITE_URL: plain http in production — sitemap locs will advertise insecure http URLs; set the https origin');
    }
  }
  const flagOn = ['1', 'true', 'yes', 'on'];
  const flagOff = ['0', 'false', 'no', 'off'];
  const mirrorFlag = (key, junkMsg, prodOnMsg) => {
    const raw = env[key] || '';
    const v = get(key).toLowerCase();
    if (!v) return;
    if (!flagOn.includes(v) && !flagOff.includes(v)) {
      warnings.push(junkMsg);
    } else if (raw !== v) {
      warnings.push(`${key}: normalized at runtime (trimmed/lowercased) — fix the dashboard value to the exact recognised spelling`);
    } else if (prodOnMsg && production && flagOn.includes(v)) {
      warnings.push(prodOnMsg);
    }
  };
  mirrorFlag('DEBUG_CONVERSATION',
    'DEBUG_CONVERSATION: set but not a recognised value (1/true/yes/on or 0/false/no/off) — conversation debug logging stays OFF; set a recognised value or unset it',
    'DEBUG_CONVERSATION: enabled in production — per-turn goal/topic/strategy debug lines are written to production logs; unset it unless that is intended');
  mirrorFlag('BURFLOW_KNOWLEDGE_QUALITY',
    'BURFLOW_KNOWLEDGE_QUALITY: set but not a recognised value (1/true/yes/on or 0/false/no/off) — the knowledge-quality flag stays OFF and no recording/routes mount; set a recognised value or unset it',
    null);
  // BURFLOW_LLM_FIRST (ops0232): default-ON brain route (Burhan
  // 2026-12-27); llmFirstEnabled honours only 1/true/yes/on, so any
  // other non-blank value silently rolls the brain back to the
  // deterministic facet chain — the hijack class the route exists
  // to fix — while preflight stayed green. Same default-ON junk
  // class as BURFLOW_ASYNC_DB_POOL above. Mirror exactly; runtime
  // semantics unchanged (junk stays OFF, the rollback side).
  mirrorFlag('BURFLOW_LLM_FIRST',
    'BURFLOW_LLM_FIRST: set but not a recognised value (1/true/yes/on or 0/false/no/off) — the LLM-first brain route stays OFF and answers fall back to the deterministic chain even though it defaults ON when unset; set a recognised value or unset it',
    null);
  // LLM base-URL family + DB_BACKUP_RETENTION_DAYS (ops2232): the
  // base URLs went raw into `${base}/chat/completions` fetches
  // (trailing slash -> //chat/completions, no-scheme/padded throws,
  // userinfo/query rode along, whitespace LLM_BASE_URL shadowed a
  // valid OPENAI_BASE_URL) and retention was parseInt ("-5"/"0"
  // deleted every backup including the fresh one, "banana" never
  // cleaned). Runtime canonicalises (resolveLlmBaseUrl /
  // resolveBackupRetentionDays in core-types env-values.ts); mirror
  // exactly. Names/rules only, never values.
  const mirrorLlmBaseUrl = (key) => {
    const raw = env[key] || '';
    const v = get(key);
    if (!v) return;
    let canon = null;
    let proto = '';
    let host = '';
    if (!/\s/.test(v)) {
      try {
        const u = new URL(v);
        if ((u.protocol === 'http:' || u.protocol === 'https:')
          && !u.username && !u.password && !u.search && !u.hash) {
          canon = u.origin + u.pathname.replace(/\/+$/, '');
          proto = u.protocol;
          host = u.hostname;
        }
      } catch { canon = null; }
    }
    if (canon === null) {
      warnings.push(`${key}: set but not an http/https base URL (missing scheme, query/hash, userinfo or whitespace) — it is ignored and the provider default/fallback is used; set a plain base like https://api.openai.com/v1 or unset it`);
    } else if (raw !== canon) {
      warnings.push(`${key}: normalized at runtime (trimmed/trailing slash/host case) — fix the dashboard value to the exact canonical base URL`);
    } else if (production && proto === 'http:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
      warnings.push(`${key}: plain http in production — the provider API key and prompts travel in clear text; set the https base URL`);
    }
  };
  mirrorLlmBaseUrl('LLM_BASE_URL');
  mirrorLlmBaseUrl('OPENAI_BASE_URL');
  mirrorLlmBaseUrl('LOCAL_LLM_URL');
  mirrorLlmBaseUrl('AZURE_OPENAI_ENDPOINT');
  const retentionRaw = env.DB_BACKUP_RETENTION_DAYS || '';
  const retentionVal = get('DB_BACKUP_RETENTION_DAYS');
  if (retentionVal) {
    if (!/^\d+$/.test(retentionVal) || Number(retentionVal) < 1) {
      warnings.push('DB_BACKUP_RETENTION_DAYS: set but not a positive whole number of days — it is ignored and backups are kept 30 days; set a plain integer like 30 or unset it');
    } else if (Number(retentionVal) > 3650) {
      warnings.push('DB_BACKUP_RETENTION_DAYS: above the honoured maximum 3650 — it is clamped at runtime, so the effective retention is not the one set; set a value inside 1-3650 or unset it');
    } else if (retentionRaw !== retentionVal) {
      warnings.push('DB_BACKUP_RETENTION_DAYS: normalized at runtime (trimmed) — fix the dashboard value to the exact integer with no surrounding whitespace');
    }
  }
  // SQLite path family (ops0032): DATABASE_PATH / DB_PATH /
  // KNOWLEDGE_DB_PATH / DATA_DIR / DB_BACKUP_DIR went raw into fs
  // paths — whitespace DATABASE_PATH shadowed DB_PATH into a fresh
  // empty DB health called connected, padded/quoted values created
  // sibling files, and backup/migrate/restore ignored DATABASE_PATH
  // entirely (green backups of the wrong database). Runtime resolves
  // via resolveEnvPath/resolveDatabasePath (core-types env-values.ts,
  // mirrored in saas-api env-config.ts); mirror exactly. Blank =
  // unset fall-through stays silent. Names/rules only, never values.
  const canonPath = (key) => {
    let v = (env[key] || '').trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"'))
      || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
    return !v || /[\0\r\n]/.test(v) ? '' : v;
  };
  for (const key of ['DATABASE_PATH', 'DB_PATH', 'KNOWLEDGE_DB_PATH', 'DATA_DIR', 'DB_BACKUP_DIR']) {
    const raw = env[key] || '';
    if (!raw.trim()) continue;
    const canon = canonPath(key);
    if (!canon) {
      warnings.push(`${key}: set but not a usable path (control characters) — it is ignored and the alias/default path is used; set a plain filesystem path or unset it`);
    } else if (production && canon === ':memory:'
      && ['DATABASE_PATH', 'DB_PATH', 'KNOWLEDGE_DB_PATH'].includes(key)) {
      warnings.push(`${key}: ":memory:" in production — health reports connected but every restart wipes the database; set a persistent file path`);
    } else if (raw !== canon) {
      warnings.push(`${key}: normalized at runtime (trimmed/quotes stripped) — fix the dashboard value to the exact path with no surrounding whitespace or quotes`);
    }
  }
  const canonDbPath = canonPath('DATABASE_PATH');
  const canonAliasPath = canonPath('DB_PATH');
  if (canonDbPath && canonAliasPath && canonDbPath !== canonAliasPath) {
    warnings.push('DB_PATH: set to a different path than DATABASE_PATH — DATABASE_PATH wins everywhere (app, backup, migrate, restore) and DB_PATH is ignored; unset one of them');
  }
  const effectiveDbPath = canonDbPath || canonAliasPath;
  const canonKnowledgePath = canonPath('KNOWLEDGE_DB_PATH');
  if (effectiveDbPath && canonKnowledgePath && effectiveDbPath === canonKnowledgePath) {
    warnings.push('KNOWLEDGE_DB_PATH: same file as the app database path — the knowledge-pipeline stores must live in their own SQLite file; set a separate path');
  }
  if (get('DATA_SOURCE_ENCRYPTION_KEY') && !isValidEncryptionKey(get('DATA_SOURCE_ENCRYPTION_KEY'))) {
    errors.push('DATA_SOURCE_ENCRYPTION_KEY: set but invalid — expected base64-encoded 32 bytes or a 64-character hex string');
  } else if (production && isLowEntropyEncryptionKey(get('DATA_SOURCE_ENCRYPTION_KEY'))) {
    // Shape-valid but guessable (all-same-byte / sequential): health
    // reads "configured" and anyone can derive the key. Warning,
    // not error — rejecting at runtime would orphan stored strings.
    warnings.push('DATA_SOURCE_ENCRYPTION_KEY: set but low-entropy (all-same-byte or sequential pattern) — generate a fresh random 32-byte key before storing connector strings; changing it later orphans stored strings');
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
  // PIPELINE_URL is read by exactly one child (saas-api sync-config /
  // sync-key / revoke-key) while start-prod.js pins the orchestrator
  // to loopback:3456 in the same container — and every sync failure
  // is swallowed at runtime, so a near-miss (wrong port, no port,
  // https to plain HTTP, path/query suffix, surrounding whitespace
  // the runtime never trims) silently stops config/key sync,
  // including revocation of a deleted key's pipeline copy. The
  // supervisor now pins the value for the child; warn so a wrong
  // dashboard value is fixed instead of silently ignored. Raw
  // (untrimmed) comparison: " http://localhost:3456 " is broken at
  // runtime and must not preflight as correct. Name + rule only.
  const pipelineUrl = env.PIPELINE_URL || '';
  if (production && pipelineUrl) {
    let ok = pipelineUrl === pipelineUrl.trim();
    if (ok) {
      try {
        const u = new URL(pipelineUrl);
        ok = u.protocol === 'http:'
          && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
          && u.port === '3456'
          && /^\/*$/.test(u.pathname)
          && !u.search && !u.hash && !u.username && !u.password;
      } catch { ok = false; }
    }
    if (!ok) {
      warnings.push('PIPELINE_URL: not the in-container orchestrator origin http://localhost:3456 — start-prod pins this for the saas-api child, so the dashboard value is ignored; fix it so config/key sync (including key revocation) cannot silently miss the orchestrator if the pin is ever removed');
    }
  }

  // Mirror parseCorsOrigin (saas-api utils/env-config.ts) exactly.
  // CORS_ORIGIN is read by exactly one child (the credentialed global
  // cors layer, matched against the Origin header by exact string
  // equality). Preflight previously checked only the exact "*", so
  // entries the runtime throws on at boot (path, missing scheme, "*"
  // inside a list) passed preflight and crash-looped the deploy, and
  // near-miss entries (trailing slash, uppercase host, explicit
  // default port, userinfo) silently never matched any Origin. The
  // runtime now canonicalises to url.origin; error here on what
  // throws at boot, warn in production on non-canonical entries so
  // the dashboard value gets fixed. Name + rule only, never the value.
  // Dead/near-miss var (ops 1432, same class as LEAD_ALERT_WEBHOOK_URL):
  // CORS_ALLOWED_ORIGINS is documented in the repo-root .env.example and
  // read by the legacy root server.js, but neither engine child
  // (saas-api, pipeline-orchestrator) reads it — the credentialed global
  // CORS layer reads CORS_ORIGIN only. Setting it on the engine service
  // silently allowlists nothing. Warn by name in every env, point at the
  // real var, never echo the value; warning, not error (boot unblocked).
  if (get('CORS_ALLOWED_ORIGINS')) {
    warnings.push('CORS_ALLOWED_ORIGINS: set but not read by the engine services — the CORS allowlist is CORS_ORIGIN (comma-separated exact origins, or "false" to block cross-origin); move the value there and unset CORS_ALLOWED_ORIGINS');
  }
  // Dead/near-miss var (ops 1653, same class as above):
  // SCANNER_ALLOW_PRIVATE_HOSTS is documented in the repo-root
  // .env.example and read by the legacy root lib/ssrf-guard.js, but
  // neither engine child reads it — the crawl SSRF escape hatch is
  // ALLOW_LOCALHOST_CRAWL only. Setting it on the engine service
  // silently allows nothing, and "false" there blocks nothing if
  // ALLOW_LOCALHOST_CRAWL=true is left on. Warn by name in every env,
  // point at the real var, never echo the value; warning, not error
  // (boot unblocked). ALLOW_LOCALHOST_CRAWL is local-dev only and
  // already refused as "true" in production above.
  if (get('SCANNER_ALLOW_PRIVATE_HOSTS')) {
    warnings.push('SCANNER_ALLOW_PRIVATE_HOSTS: set but not read by the engine services — the crawl private-host escape hatch is ALLOW_LOCALHOST_CRAWL (local-dev only, refused as "true" in production); unset SCANNER_ALLOW_PRIVATE_HOSTS and check ALLOW_LOCALHOST_CRAWL instead');
  }
  const corsOrigin = get('CORS_ORIGIN');
  if (corsOrigin && corsOrigin.toLowerCase() !== 'false') {
    if (corsOrigin === '*') {
      if (production) {
        errors.push('CORS_ORIGIN: "*" is not allowed in production (reflects any origin with credentials)');
      }
    } else {
      let invalid = false;
      let nonCanonical = false;
      for (const entry of corsOrigin.split(',').map((s) => s.trim()).filter(Boolean)) {
        let url;
        try { url = new URL(entry); } catch { invalid = true; break; }
        if ((url.protocol !== 'http:' && url.protocol !== 'https:')
          || url.pathname !== '/' || url.search || url.hash) {
          invalid = true;
          break;
        }
        if (entry !== url.origin) nonCanonical = true;
      }
      if (invalid) {
        errors.push('CORS_ORIGIN: an entry is not a valid origin (expected scheme://host[:port], no path) — the API refuses to boot on this value');
      } else if (production && nonCanonical) {
        warnings.push('CORS_ORIGIN: an entry is not in canonical origin form (trailing slash, uppercase host, default port or userinfo) — the runtime normalises it, but fix the dashboard value to the exact scheme://host[:port] form');
      }
    }
  }

  // Mirror frontendBaseUrl (saas-api services/frontend-url.ts): the
  // runtime canonicalises APP_URL to url.origin for email/redirect
  // links and ignores an .onrender.com API host entirely (fallback
  // frontend). A near-miss value (path, query, hash, whitespace,
  // userinfo, uppercase host, default port) previously passed the
  // "https://" prefix check and silently broke reset/verify/invite
  // links — userinfo would have leaked into them. Warn in production
  // so the dashboard value gets fixed; a lone trailing slash is
  // normal and stays silent. Name + rule only, never the value.
  if (production && get('APP_URL')) {
    try {
      const url = new URL(get('APP_URL'));
      if (url.protocol === 'https:' && url.hostname) {
        if (url.hostname.replace(/\.$/, '').endsWith('.onrender.com')) {
          warnings.push('APP_URL: points at an .onrender.com API host — the runtime ignores it for email/redirect links and falls back to the default frontend; set it to the public frontend origin');
        } else if ((env.APP_URL || '') !== get('APP_URL')
          || (get('APP_URL') !== url.origin && get('APP_URL') !== `${url.origin}/`)) {
          warnings.push('APP_URL: not in canonical origin form (path, query, hash, whitespace, userinfo, uppercase host or default port) — the runtime normalises it to the origin for email/redirect links, but fix the dashboard value to the exact https://host[:port] form');
        }
      }
    } catch { /* unparseable: the required-check above already errors */ }
  }

  // Mirror googleConfig (saas-api routes/auth.ts): GOOGLE_REDIRECT_URI
  // is sent to Google verbatim (trimmed; empty derives from APP_URL)
  // and Google compares it EXACTLY against the registered URI, while
  // its origin doubles as the token-handoff/frontend fallback origin.
  // Near-misses (whitespace, trailing slash, wrong path, query, hash,
  // userinfo, http, .onrender.com API host, unparseable) previously
  // passed preflight silently and broke Google sign-in at the Google
  // consent screen or landed the handoff on the API host. Warn in
  // production so the dashboard value gets fixed; warning not error
  // (a proxy could legitimately rewrite the callback path). Also warn
  // when Google is configured, APP_URL is the API host and no redirect
  // URI is set: the derived callback then points at the API host,
  // which is almost never the registered URI. Name + rule only.
  if (production) {
    const rawRedirect = env.GOOGLE_REDIRECT_URI || '';
    if (rawRedirect.trim()) {
      let ok = rawRedirect === rawRedirect.trim();
      if (ok) {
        try {
          const u = new URL(rawRedirect);
          ok = u.protocol === 'https:'
            && !u.hostname.replace(/\.$/, '').endsWith('.onrender.com')
            && u.pathname === '/api/auth/google/callback'
            && !u.search && !u.hash && !u.username && !u.password;
        } catch { ok = false; }
      }
      if (!ok) {
        warnings.push('GOOGLE_REDIRECT_URI: not in canonical form (expected https://<frontend-host>/api/auth/google/callback with no whitespace, trailing slash, query, hash or userinfo, and not an .onrender.com API host) — Google compares it exactly against the registered URI, so a near-miss breaks Google sign-in; fix the dashboard value (ignore only if a proxy rewrites the callback path)');
      }
    } else if (get('GOOGLE_CLIENT_ID') && !/\s/.test(get('GOOGLE_CLIENT_ID')) && get('GOOGLE_CLIENT_SECRET') && !/\s/.test(get('GOOGLE_CLIENT_SECRET')) && get('APP_URL')) {
      try {
        if (new URL(get('APP_URL')).hostname.replace(/\.$/, '').endsWith('.onrender.com')) {
          warnings.push('GOOGLE_REDIRECT_URI: not set while APP_URL is an .onrender.com API host — the derived Google callback points at the API host, which is almost never the URI registered with Google; set GOOGLE_REDIRECT_URI to the frontend callback URL');
        }
      } catch { /* unparseable APP_URL: the required-check already errors */ }
    }
  }

  // Numeric tuning vars (ops 1232): preflight never mentioned these
  // names while the runtime parseInt/Number-parsed them — junk
  // either threw at boot after green preflight ('60s' window,
  // PORT=99999, MAX_BODY_SIZE=banana inside express.json), silently
  // truncated ('60000abc'), silently fell back/clamped
  // (CHAT_MAX_IN_FLIGHT, KB_WORKER_*), or silently removed a bound
  // (huge RATE_LIMIT_MAX, MAX_BODY_SIZE=1gb, CHAT_MAX_IN_FLIGHT=1e3).
  // Mirror parseStrictEnvInt / resolveMaxBodySize /
  // resolveChatMaxInFlight / parseWorkerEnvInt exactly: error where
  // boot throws, warning where a value is ignored/clamped or
  // effectively disables the bound. Blank = unset. Names/rules only.
  const strictInt = (key) => {
    const v = get(key);
    if (!v) return undefined;
    return /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null;
  };
  const rateWindow = strictInt('RATE_LIMIT_WINDOW_MS');
  if (rateWindow === null || (rateWindow !== undefined && rateWindow < 1000)) {
    errors.push('RATE_LIMIT_WINDOW_MS: set but invalid — expected digits only, an integer >= 1000 (ms); the API refuses to boot on this value');
  } else if (rateWindow !== undefined && rateWindow > 86400000) {
    warnings.push('RATE_LIMIT_WINDOW_MS: over 24h — visitors who hit RATE_LIMIT_MAX stay locked out for the whole window; set a window in ms (default 60000) unless a day-long lockout is intended');
  }
  // Dead/near-miss var (ops 1832, same class as REQUEST_BODY_LIMIT):
  // PUBLIC_WRITE_RATE_LIMIT_MAX is documented in the repo-root
  // .env.example and read by the legacy root server.js as a stricter
  // limiter for public write-only intake endpoints, but neither
  // engine child (saas-api, pipeline-orchestrator) reads it — the
  // only engine rate vars are RATE_LIMIT_MAX (general per-window
  // cap, default 100) and RATE_LIMIT_WINDOW_MS (default 60000);
  // there is no separate public-write limiter var. Setting it on
  // the engine service silently tightens nothing. Warn by name in
  // every env, point at the real vars, never echo the value;
  // warning, not error (boot unblocked).
  if (get('PUBLIC_WRITE_RATE_LIMIT_MAX')) {
    warnings.push('PUBLIC_WRITE_RATE_LIMIT_MAX: set but not read by the engine services — there is no separate public-write limiter; the general rate cap is RATE_LIMIT_MAX (per RATE_LIMIT_WINDOW_MS window, defaults 100 per 60000ms); tune those and unset PUBLIC_WRITE_RATE_LIMIT_MAX');
  }
  // Dead/near-miss var (ops 2032, same class as above):
  // LEGACY_ADMIN_TOKEN is documented in the repo-root .env.example
  // as the shared secret required on every protected route and read
  // only by the legacy root server.js (lib/admin-auth.js), but
  // neither engine child (saas-api, pipeline-orchestrator) reads it
  // — engine admin/owner auth is JWT_SECRET (signing) plus
  // OWNER_EMAIL / OWNER_PASSWORD (owner login). Setting it on the
  // engine service silently gates nothing while looking like admin
  // protection. Warn by name in every env, point at the real vars,
  // never echo the value (it is a secret); warning, not error
  // (boot unblocked).
  if (get('LEGACY_ADMIN_TOKEN')) {
    warnings.push('LEGACY_ADMIN_TOKEN: set but not read by the engine services — it only gates the legacy root server and protects nothing here; engine admin/owner auth is JWT_SECRET plus OWNER_EMAIL / OWNER_PASSWORD; verify those and unset LEGACY_ADMIN_TOKEN');
  }
  // Dead/near-miss var (ops 2232, same class as above):
  // LEGACY_ADMIN_ALLOW_INSECURE is documented in the repo-root
  // .env.example as a local-demo escape hatch and read only by the
  // legacy root server.js (lib/admin-auth.js), where the exact value
  // "true" leaves admin routes OPEN when no legacy admin token is
  // set, but neither engine child (saas-api, pipeline-orchestrator)
  // reads it — engine admin/owner auth is JWT_SECRET (signing) plus
  // OWNER_EMAIL / OWNER_PASSWORD (owner login). Setting it on the
  // engine service silently does nothing either way: "true" does not
  // open the engine for a local demo and "false" does not harden it,
  // while the same value in a shared env would open the legacy
  // server. Warn by name in every env, point at the real vars,
  // never echo the value; warning, not error (boot unblocked).
  if (get('LEGACY_ADMIN_ALLOW_INSECURE')) {
    warnings.push('LEGACY_ADMIN_ALLOW_INSECURE: set but not read by the engine services — it neither opens nor hardens engine admin/owner auth (JWT_SECRET plus OWNER_EMAIL / OWNER_PASSWORD); it only affects the legacy root server, where "true" leaves admin routes open when no legacy admin token is set; unset it here and never set it on a reachable host');
  }
  // Dead/near-miss var (ops 2353, same class as above): AGENCY_SEED
  // is documented in the repo-root .env.example as the demo-seed
  // switch and read only by the legacy root server.js, where the
  // exact value "true" seeds demo agency data at boot, but neither
  // engine child (saas-api, pipeline-orchestrator) reads it — engine
  // demo seeding is ALLOW_DEMO_SEED (saas-api) and SEED_DEMO
  // (pipeline-orchestrator, development/test only), both already
  // warned on in production above. Setting it on the engine service
  // silently does nothing either way: "true" seeds no engine demo
  // data and "false" does not prove engine demo seeding is off,
  // while the same "true" in a shared env would seed the legacy
  // server. Warn by name in every env, point at the real vars,
  // never echo the value; warning, not error (boot unblocked).
  if (get('AGENCY_SEED')) {
    warnings.push('AGENCY_SEED: set but not read by the engine services — it seeds no engine demo data and does not prove engine demo seeding is off (that is ALLOW_DEMO_SEED for saas-api and SEED_DEMO for the pipeline-orchestrator); it only affects the legacy root server, where "true" seeds demo agency data at boot; unset it here');
  }
  // Dead/near-miss var (ops sup0032, same class as above):
  // AGENCY_DB_PATH is documented in the repo-root .env.example as
  // the agency CRM SQLite file and read only by the legacy root
  // lib/agency/db.js, but neither engine child (saas-api,
  // pipeline-orchestrator) reads it — the engine database is
  // DATABASE_URL (PostgreSQL in production) or, for the SQLite
  // fallback, DATABASE_PATH (DB_PATH alias) defaulting to
  // engine/data/saas.db. Setting it on the engine service silently
  // moves nothing: an operator pointing it at a persistent volume
  // believes the engine data lives there while the engine keeps
  // using DATABASE_URL / its default file, and the same value in a
  // shared env would move the legacy server's agency.db. Warn by
  // name in every env, point at the real vars, never echo the
  // value; warning, not error (boot unblocked).
  if (get('AGENCY_DB_PATH')) {
    warnings.push('AGENCY_DB_PATH: set but not read by the engine services — it moves no engine data and the path it names holds no engine database (that is DATABASE_URL in production, or DATABASE_PATH for the SQLite fallback); it only affects the legacy root server, where it sets the agency CRM SQLite file; unset it here');
  }
  // Dead/near-miss var (ops sup0232, same class as above):
  // WEBSITE_SCANNER_DB_PATH is documented in the repo-root
  // .env.example as the website-scanner SQLite file and read only
  // by the legacy root lib/website-scanner.js, but neither engine
  // child (saas-api, pipeline-orchestrator) reads it — engine scan
  // data lives in the engine database: DATABASE_URL (PostgreSQL in
  // production) or, for the SQLite fallback, DATABASE_PATH
  // (DB_PATH alias) defaulting to engine/data/saas.db. Setting it
  // on the engine service silently moves nothing: an operator
  // pointing it at a persistent volume believes scan history lives
  // there while the engine keeps using DATABASE_URL / its default
  // file, and the same value in a shared env would move the legacy
  // server's website-scanner.sqlite. Last silent engine-dead var
  // in the root example (audit sup0232). Warn by name in every env,
  // point at the real vars, never echo the value; warning, not
  // error (boot unblocked).
  if (get('WEBSITE_SCANNER_DB_PATH')) {
    warnings.push('WEBSITE_SCANNER_DB_PATH: set but not read by the engine services — it moves no engine scan data and the path it names holds no engine scanner database (that is DATABASE_URL in production, or DATABASE_PATH for the SQLite fallback); it only affects the legacy root server, where it sets the website-scanner SQLite file; unset it here');
  }
  const rateMax = strictInt('RATE_LIMIT_MAX');
  if (rateMax === null || rateMax === 0) {
    errors.push('RATE_LIMIT_MAX: set but invalid — expected digits only, an integer >= 1; the API refuses to boot on this value');
  } else if (rateMax !== undefined && rateMax > 100000) {
    warnings.push('RATE_LIMIT_MAX: so large the general rate limit is effectively disabled — set a realistic per-window maximum (default 100) or unset it');
  }
  const port = strictInt('PORT');
  if (port === null || (port !== undefined && (port < 1 || port > 65535))) {
    errors.push('PORT: set but invalid — expected digits only, an integer 1-65535; the API refuses to boot on this value');
  } else if (port === 3456) {
    // 3456 is the pinned in-container pipeline-orchestrator port
    // (start-prod ORCHESTRATOR_PORT); PORT is the SaaS API port and
    // the supervisor throws on the collision before either child
    // starts. Preflight passed it green (ops 0832) — .env.example
    // documents 3456 as the orchestrator's internal port, so this
    // is an easy dashboard copy-paste crash-loop.
    errors.push('PORT: 3456 collides with the pinned pipeline-orchestrator port — PORT is the SaaS API port; set PORT to a different value (or unset it for the default)');
  }
  // Dead/near-miss var (ops 1632, same class as CORS_ALLOWED_ORIGINS):
  // REQUEST_BODY_LIMIT is documented in the repo-root .env.example and
  // read by the legacy root server.js, but neither engine child
  // (saas-api, pipeline-orchestrator) reads it — the saas-api global
  // JSON body cap is MAX_BODY_SIZE (default 10mb). Setting it on the
  // engine service silently tightens nothing. Warn by name in every
  // env, point at the real var, never echo the value; warning, not
  // error (boot unblocked).
  if (get('REQUEST_BODY_LIMIT')) {
    warnings.push('REQUEST_BODY_LIMIT: set but not read by the engine services — the request body cap is MAX_BODY_SIZE (a size like 512kb/10mb, 1kb-50mb, default 10mb); move the value there and unset REQUEST_BODY_LIMIT');
  }
  const maxBody = get('MAX_BODY_SIZE');
  if (maxBody) {
    const m = maxBody.match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i);
    const mult = m ? { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[(m[2] || 'b').toLowerCase()] : 0;
    const bytes = m ? Number(m[1]) * mult : NaN;
    if (!(bytes >= 1024 && bytes <= 50 * 1024 * 1024)) {
      warnings.push('MAX_BODY_SIZE: set but invalid (expected a size like 512kb/10mb, 1kb-50mb; a bare number means bytes) — it is ignored and the 10mb default body cap is used; fix the dashboard value or unset it');
    }
  }
  const chatCap = strictInt('CHAT_MAX_IN_FLIGHT');
  if (chatCap === null || (chatCap !== undefined && (chatCap < 1 || chatCap > 200))) {
    warnings.push('CHAT_MAX_IN_FLIGHT: set but invalid — expected digits only, an integer 1-200; it is ignored and the default cap of 20 simultaneous chat turns is used');
  }
  for (const [key, fallback, min, max] of [
    ['KB_WORKER_POLL_INTERVAL_MS', 15000, 1000, 300000],
    ['KB_WORKER_MAX_CONCURRENCY', 2, 1, 16],
    ['KB_WORKER_JOB_TIMEOUT_MS', 180000, 10000, 1800000],
  ]) {
    const v = get(key);
    if (!v) continue;
    if (!/^-?\d+$/.test(v) || !Number.isSafeInteger(Number(v))) {
      warnings.push(`${key}: set but invalid — expected an integer ${min}-${max}; it is ignored and the default ${fallback} is used`);
    } else if (Number(v) < min || Number(v) > max) {
      const clamped = Math.min(Math.max(Number(v), min), max);
      warnings.push(`${key}: outside ${min}-${max} — it is clamped to ${clamped} at runtime; set a value inside the range or unset it for the default ${fallback}`);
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

module.exports = { validateEnv, DANGEROUS_PRODUCTION_FLAGS, isCustomerDeliverableSender, isValidEncryptionKey };
