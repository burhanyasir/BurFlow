/**
 * Ops 1832 (2026-12-26): dead/near-miss env var hunt, same pattern as
 * REQUEST_BODY_LIMIT (1632) / SCANNER_ALLOW_PRIVATE_HOSTS (1653),
 * neither repeated. PUBLIC_WRITE_RATE_LIMIT_MAX is documented in the
 * repo-root .env.example (=60) and read by the legacy root server.js
 * as a stricter limiter for public write-only intake endpoints, but
 * the engine deploy (saas-api + pipeline-orchestrator, what
 * validate-env preflights) never reads it — the only engine rate
 * vars are RATE_LIMIT_MAX (general per-window cap, default 100) and
 * RATE_LIMIT_WINDOW_MS (default 60000); there is no separate
 * public-write limiter var. An operator who sets
 * PUBLIC_WRITE_RATE_LIMIT_MAX=10 on the engine service believes
 * public writes are tightened while the general 100/min default
 * keeps running — preflight stayed silent. Fix: warn by name in
 * every env when the var is set non-blank, point at RATE_LIMIT_MAX /
 * RATE_LIMIT_WINDOW_MS, never echo the value, warning not error so
 * boot is not blocked.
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
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuvzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  DATABASE_URL: 'postgres://db.example.com/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-test',
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'sk-test',
};

const deadWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('PUBLIC_WRITE_RATE_LIMIT_MAX'));

describe('validate-env PUBLIC_WRITE_RATE_LIMIT_MAX dead-var warning', () => {
  it('warns by name when set, pointing at RATE_LIMIT_MAX, without echoing the value', () => {
    const env = { ...cleanProd, PUBLIC_WRITE_RATE_LIMIT_MAX: '10-secret-marker' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/RATE_LIMIT_MAX/);
    expect(warnings[0]).not.toContain('10-secret-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n')).not.toMatch(/PUBLIC_WRITE_RATE_LIMIT_MAX/);
  });

  it('warns even when RATE_LIMIT_MAX is also set (no separate public-write cap exists)', () => {
    const env = { ...cleanProd, RATE_LIMIT_MAX: '100', PUBLIC_WRITE_RATE_LIMIT_MAX: '10' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = { ...cleanProd, NODE_ENV: 'development', PUBLIC_WRITE_RATE_LIMIT_MAX: '10' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, PUBLIC_WRITE_RATE_LIMIT_MAX: '' })).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, PUBLIC_WRITE_RATE_LIMIT_MAX: '   ' })).toHaveLength(0);
  });
});
