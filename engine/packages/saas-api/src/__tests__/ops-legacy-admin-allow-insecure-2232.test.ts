/**
 * Ops 2232 (2026-12-26): dead/near-miss env var hunt, same pattern as
 * LEGACY_ADMIN_TOKEN (2032) / PUBLIC_WRITE_RATE_LIMIT_MAX (1832),
 * neither repeated. LEGACY_ADMIN_ALLOW_INSECURE is documented in the
 * repo-root .env.example as a local-demo escape hatch and read only by
 * the legacy root server.js (lib/admin-auth.js), where the exact value
 * "true" leaves admin routes OPEN when no legacy admin token is set.
 * The engine deploy (saas-api + pipeline-orchestrator, what
 * validate-env preflights) never reads it — engine admin/owner auth
 * is JWT_SECRET (signing) plus OWNER_EMAIL / OWNER_PASSWORD (owner
 * login). An operator who copies the root example onto the engine
 * service gets a silent no-op either way: "true" does not open the
 * engine for a local demo, and "false" does not harden it — while
 * the same value in a shared env would open the legacy server.
 * Preflight stayed silent. Fix: warn by name in every env when the
 * var is set non-blank, say it neither opens nor hardens the engine
 * and point at JWT_SECRET / OWNER_EMAIL / OWNER_PASSWORD, never echo
 * the value, warning not error so boot is not blocked.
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
  LLM_API_KEY: strong,
};

const deadWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) =>
    w.includes('LEGACY_ADMIN_ALLOW_INSECURE'));

describe('validate-env LEGACY_ADMIN_ALLOW_INSECURE dead-var warning', () => {
  it('warns by name when set to true, pointing at JWT_SECRET, without echoing the value', () => {
    const env = { ...cleanProd, LEGACY_ADMIN_ALLOW_INSECURE: 'insecure-marker-value' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/JWT_SECRET/);
    expect(warnings[0]).toMatch(/OWNER_EMAIL/);
    expect(warnings[0]).toMatch(/legacy/i);
    expect(warnings[0]).not.toContain('insecure-marker-value');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n'))
      .not.toMatch(/LEGACY_ADMIN_ALLOW_INSECURE/);
  });

  it('warns on true even when the real engine auth vars are also set (it opens nothing here)', () => {
    const env = { ...cleanProd, LEGACY_ADMIN_ALLOW_INSECURE: 'true' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns on false too (it hardens nothing here either)', () => {
    const env = { ...cleanProd, LEGACY_ADMIN_ALLOW_INSECURE: 'false' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = {
      ...cleanProd,
      NODE_ENV: 'development',
      LEGACY_ADMIN_ALLOW_INSECURE: 'true',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, LEGACY_ADMIN_ALLOW_INSECURE: '' }))
      .toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, LEGACY_ADMIN_ALLOW_INSECURE: '   ' }))
      .toHaveLength(0);
  });
});
