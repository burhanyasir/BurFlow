/**
 * Ops sup0032 (2026-12-27): dead/near-miss env var hunt, same pattern
 * as AGENCY_SEED (2353), not repeated. AGENCY_DB_PATH is documented
 * in the repo-root .env.example ("Agency CRM SQLite file (default:
 * agency.db in the repo root)") and read only by the legacy root
 * lib/agency/db.js. The engine deploy (saas-api +
 * pipeline-orchestrator, what validate-env preflights) never reads
 * it — the engine database is DATABASE_URL (PostgreSQL in
 * production) or, for the SQLite fallback, DATABASE_PATH (DB_PATH
 * alias) defaulting to engine/data/saas.db. An operator who copies
 * the root example onto the engine service and points
 * AGENCY_DB_PATH at a persistent volume gets a silent no-op: the
 * engine keeps using DATABASE_URL / its default SQLite file, so the
 * "persistent" path they think protects the data holds nothing —
 * while the same value in a shared env would move the legacy
 * server's agency.db. Preflight stayed silent. Fix: warn by name in
 * every env when the var is set non-blank, point at DATABASE_URL /
 * DATABASE_PATH, never echo the value, warning not error so boot is
 * not blocked.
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
  OPENROUTER_API_KEY: 'sk-or-test',
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

const deadWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) =>
    w.includes('AGENCY_DB_PATH'));

describe('validate-env AGENCY_DB_PATH dead-var warning', () => {
  it('warns by name when set, pointing at DATABASE_URL/DATABASE_PATH, without echoing the value', () => {
    const env = { ...cleanProd, AGENCY_DB_PATH: '/mnt/volume/agency-marker.db' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/DATABASE_URL/);
    expect(warnings[0]).toMatch(/DATABASE_PATH/);
    expect(warnings[0]).toMatch(/legacy/i);
    expect(warnings[0]).not.toContain('agency-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n'))
      .not.toMatch(/AGENCY_DB_PATH/);
  });

  it('warns even when the real DATABASE_PATH is also set', () => {
    const env = {
      ...cleanProd,
      DATABASE_PATH: '/mnt/volume/saas.db',
      AGENCY_DB_PATH: '/mnt/volume/agency.db',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns on a relative path too (any non-blank value is dead)', () => {
    const env = { ...cleanProd, AGENCY_DB_PATH: 'agency.db' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = {
      ...cleanProd,
      NODE_ENV: 'development',
      AGENCY_DB_PATH: '/tmp/agency.db',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, AGENCY_DB_PATH: '' }))
      .toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, AGENCY_DB_PATH: '   ' }))
      .toHaveLength(0);
  });
});
