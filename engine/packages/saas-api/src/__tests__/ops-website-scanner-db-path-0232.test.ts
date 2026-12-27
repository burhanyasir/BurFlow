/**
 * Ops sup0232 (2026-12-27): dead/near-miss env var hunt, same pattern
 * as AGENCY_DB_PATH (sup0032), not repeated. WEBSITE_SCANNER_DB_PATH
 * is documented in the repo-root .env.example ("Website-scanner
 * SQLite file (default: data/website-scanner.sqlite)") and read only
 * by the legacy root lib/website-scanner.js. The engine deploy
 * (saas-api + pipeline-orchestrator, what validate-env preflights)
 * never reads it — engine scan/knowledge data lives in the engine
 * database: DATABASE_URL (PostgreSQL in production) or, for the
 * SQLite fallback, DATABASE_PATH (DB_PATH alias) defaulting to
 * engine/data/saas.db. An operator who copies the root example onto
 * the engine service and points WEBSITE_SCANNER_DB_PATH at a
 * persistent volume gets a silent no-op: no engine scanner database
 * is created there and scan data keeps living in DATABASE_URL / the
 * default file, so the "persistent" path they think protects scan
 * history holds nothing — while the same value in a shared env
 * would move the legacy server's website-scanner.sqlite. Audit of
 * the root .env.example (17 vars) against engine runtime + this
 * preflight: every other engine-dead var (LEGACY_ADMIN_TOKEN,
 * CORS_ALLOWED_ORIGINS, REQUEST_BODY_LIMIT, PUBLIC_WRITE_RATE_LIMIT_MAX,
 * AGENCY_SEED, AGENCY_DB_PATH, SCANNER_ALLOW_PRIVATE_HOSTS,
 * LEGACY_ADMIN_ALLOW_INSECURE) already warns; this was the last one
 * silent. engine/.env.example (55 vars): none absent from both
 * engine runtime and preflight. Preflight stayed silent. Fix: warn
 * by name in every env when the var is set non-blank, point at
 * DATABASE_URL / DATABASE_PATH, never echo the value, warning not
 * error so boot is not blocked.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: strong,
  DATABASE_URL: 'postgres://user:pass@host:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: strong,
  RESEND_API_KEY: strong,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

const deadWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) =>
    w.includes('WEBSITE_SCANNER_DB_PATH'));

describe('validate-env WEBSITE_SCANNER_DB_PATH dead-var warning', () => {
  it('warns by name when set, pointing at DATABASE_URL/DATABASE_PATH, without echoing the value', () => {
    const env = { ...cleanProd, WEBSITE_SCANNER_DB_PATH: '/mnt/volume/scanner-marker.sqlite' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/DATABASE_URL/);
    expect(warnings[0]).toMatch(/DATABASE_PATH/);
    expect(warnings[0]).toMatch(/legacy/i);
    expect(warnings[0]).not.toContain('scanner-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n'))
      .not.toMatch(/WEBSITE_SCANNER_DB_PATH/);
  });

  it('warns even when the real DATABASE_PATH is also set', () => {
    const env = {
      ...cleanProd,
      DATABASE_PATH: '/mnt/volume/saas.db',
      WEBSITE_SCANNER_DB_PATH: '/mnt/volume/website-scanner.sqlite',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns on a relative path too (any non-blank value is dead)', () => {
    const env = { ...cleanProd, WEBSITE_SCANNER_DB_PATH: 'data/website-scanner.sqlite' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = {
      ...cleanProd,
      NODE_ENV: 'development',
      WEBSITE_SCANNER_DB_PATH: '/tmp/website-scanner.sqlite',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, WEBSITE_SCANNER_DB_PATH: '' }))
      .toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, WEBSITE_SCANNER_DB_PATH: '   ' }))
      .toHaveLength(0);
  });
});
