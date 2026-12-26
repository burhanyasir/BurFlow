/**
 * Team 7 ops (2026-12-26 16:32): dead/near-miss env var hunt, same
 * pattern as LEAD_ALERT_WEBHOOK_URL (sup1232) and CORS_ALLOWED_ORIGINS
 * (sup1432). REQUEST_BODY_LIMIT is documented in the repo-root
 * .env.example (1mb) and read by the legacy root server.js, but the
 * engine deploy (saas-api + pipeline-orchestrator, what validate-env
 * preflights) never reads it — the saas-api global JSON body cap is
 * MAX_BODY_SIZE (default 10mb). An operator who sets
 * REQUEST_BODY_LIMIT=1mb on the engine service believes the body cap
 * was tightened while the 10mb default silently stays in force, and
 * preflight stayed silent. Fix: warn by name in every env when the var
 * is set non-blank, point at MAX_BODY_SIZE, never echo the value,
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
  validateEnv(env).warnings.filter((w: string) => w.includes('REQUEST_BODY_LIMIT'));

describe('validate-env REQUEST_BODY_LIMIT dead-var warning', () => {
  it('warns by name when set, pointing at MAX_BODY_SIZE, without echoing the value', () => {
    const env = { ...cleanProd, REQUEST_BODY_LIMIT: '777kb-secret-marker' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/MAX_BODY_SIZE/);
    expect(warnings[0]).not.toContain('777kb-secret-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n')).not.toMatch(/REQUEST_BODY_LIMIT/);
  });

  it('warns even when MAX_BODY_SIZE is also set (the dead var still does nothing)', () => {
    const env = { ...cleanProd, MAX_BODY_SIZE: '2mb', REQUEST_BODY_LIMIT: '1mb' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = { ...cleanProd, NODE_ENV: 'development', REQUEST_BODY_LIMIT: '1mb' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, REQUEST_BODY_LIMIT: '' })).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, REQUEST_BODY_LIMIT: '   ' })).toHaveLength(0);
  });
});
