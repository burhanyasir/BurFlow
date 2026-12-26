/**
 * Ops 1653 (2026-12-26): dead/near-miss env var hunt, same pattern as
 * CORS_ALLOWED_ORIGINS (1432) / LEAD_ALERT_WEBHOOK_URL (1232), neither
 * repeated. SCANNER_ALLOW_PRIVATE_HOSTS is documented in the repo-root
 * .env.example and read by the legacy root lib/ssrf-guard.js, but the
 * engine deploy (saas-api + pipeline-orchestrator, what validate-env
 * preflights) never reads it — the crawl SSRF escape hatch is
 * ALLOW_LOCALHOST_CRAWL only (knowledge routes, kb-index-worker,
 * knowledge-pipeline parsers). An operator who sets
 * SCANNER_ALLOW_PRIVATE_HOSTS=true on the engine service believes
 * local/private crawl targets are allowed while scans keep failing,
 * and one who sets it to "false" believes private targets are blocked
 * even if ALLOW_LOCALHOST_CRAWL=true is left on — preflight stayed
 * silent either way. Fix: warn by name in every env when the var is
 * set non-blank, point at ALLOW_LOCALHOST_CRAWL (local-dev only,
 * refused in production), never echo the value, warning not error so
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
  validateEnv(env).warnings.filter((w: string) => w.includes('SCANNER_ALLOW_PRIVATE_HOSTS'));

describe('validate-env SCANNER_ALLOW_PRIVATE_HOSTS dead-var warning', () => {
  it('warns by name when set, pointing at ALLOW_LOCALHOST_CRAWL, without echoing the value', () => {
    const env = { ...cleanProd, SCANNER_ALLOW_PRIVATE_HOSTS: 'true-secret-marker' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/ALLOW_LOCALHOST_CRAWL/);
    expect(warnings[0]).not.toContain('true-secret-marker');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n')).not.toMatch(/SCANNER_ALLOW_PRIVATE_HOSTS/);
  });

  it('warns even when set to "false" alongside ALLOW_LOCALHOST_CRAWL (false here blocks nothing)', () => {
    const env = {
      ...cleanProd,
      NODE_ENV: 'development',
      ALLOW_LOCALHOST_CRAWL: 'true',
      SCANNER_ALLOW_PRIVATE_HOSTS: 'false',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = { ...cleanProd, NODE_ENV: 'development', SCANNER_ALLOW_PRIVATE_HOSTS: 'true' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, SCANNER_ALLOW_PRIVATE_HOSTS: '' })).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, SCANNER_ALLOW_PRIVATE_HOSTS: '   ' })).toHaveLength(0);
  });
});
