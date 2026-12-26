/**
 * Team 7 ops (2026-12-26 14:32): dead/near-miss env var hunt, same
 * pattern as LEAD_ALERT_WEBHOOK_URL (sup1232). CORS_ALLOWED_ORIGINS is
 * documented in the repo-root .env.example and read by the legacy root
 * server.js, but the engine deploy (saas-api + pipeline-orchestrator,
 * what validate-env preflights) never reads it — the credentialed
 * global CORS layer reads CORS_ORIGIN only. An operator who sets
 * CORS_ALLOWED_ORIGINS on the engine service believes the dashboard
 * origin is allowlisted while cross-origin requests stay blocked, and
 * preflight stayed silent. Fix: warn by name in every env when the var
 * is set non-blank, point at CORS_ORIGIN, never echo the value,
 * warning not error so boot is not blocked.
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
  validateEnv(env).warnings.filter((w: string) => w.includes('CORS_ALLOWED_ORIGINS'));

describe('validate-env CORS_ALLOWED_ORIGINS dead-var warning', () => {
  it('warns by name when set, pointing at CORS_ORIGIN, without echoing the value', () => {
    const env = { ...cleanProd, CORS_ALLOWED_ORIGINS: 'https://secret-dashboard.example.org' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/CORS_ORIGIN/);
    expect(warnings[0]).not.toContain('secret-dashboard.example.org');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n')).not.toMatch(/CORS_ALLOWED_ORIGINS/);
  });

  it('warns even when CORS_ORIGIN is also set (the dead var still does nothing)', () => {
    const env = {
      ...cleanProd,
      CORS_ORIGIN: 'https://bur-flow.vercel.app',
      CORS_ALLOWED_ORIGINS: 'https://other.example.org',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = { ...cleanProd, NODE_ENV: 'development', CORS_ALLOWED_ORIGINS: 'https://app.example.org' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, CORS_ALLOWED_ORIGINS: '' })).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, CORS_ALLOWED_ORIGINS: '   ' })).toHaveLength(0);
  });
});
