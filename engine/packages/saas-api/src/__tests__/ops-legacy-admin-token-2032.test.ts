/**
 * Ops 2032 (2026-12-26): dead/near-miss env var hunt, same pattern as
 * PUBLIC_WRITE_RATE_LIMIT_MAX (1832) / REQUEST_BODY_LIMIT (1632),
 * neither repeated. LEGACY_ADMIN_TOKEN is documented in the repo-root
 * .env.example as the shared secret required on every protected route
 * and read only by the legacy root server.js (lib/admin-auth.js), but
 * the engine deploy (saas-api + pipeline-orchestrator, what
 * validate-env preflights) never reads it — engine admin/owner auth
 * is JWT_SECRET (signing) plus OWNER_EMAIL / OWNER_PASSWORD (owner
 * login). An operator who copies the root example onto the engine
 * service and sets LEGACY_ADMIN_TOKEN believes admin routes are
 * gated by that token while it gates nothing there — preflight
 * stayed silent. Fix: warn by name in every env when the var is set
 * non-blank, point at JWT_SECRET / OWNER_EMAIL / OWNER_PASSWORD,
 * never echo the value (it is a secret), warning not error so boot
 * is not blocked.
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
  validateEnv(env).warnings.filter((w: string) => w.includes('LEGACY_ADMIN_TOKEN'));

describe('validate-env LEGACY_ADMIN_TOKEN dead-var warning', () => {
  it('warns by name when set, pointing at JWT_SECRET, without echoing the value', () => {
    const env = { ...cleanProd, LEGACY_ADMIN_TOKEN: 'legacy-secret-marker' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/JWT_SECRET/);
    expect(warnings[0]).toMatch(/OWNER_EMAIL/);
    expect(warnings[0]).not.toContain('legacy-secret-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n')).not.toMatch(/LEGACY_ADMIN_TOKEN/);
  });

  it('warns even when the real engine auth vars are also set (token still gates nothing)', () => {
    const env = { ...cleanProd, LEGACY_ADMIN_TOKEN: 'anything' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = { ...cleanProd, NODE_ENV: 'development', LEGACY_ADMIN_TOKEN: 'anything' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, LEGACY_ADMIN_TOKEN: '' })).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, LEGACY_ADMIN_TOKEN: '   ' })).toHaveLength(0);
  });
});
