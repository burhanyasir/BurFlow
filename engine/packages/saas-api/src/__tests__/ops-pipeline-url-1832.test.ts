/**
 * Team 7 ops (2026-12-23 18:32): PIPELINE_URL is read by exactly one
 * child (saas-api: routes/auth.ts sync-config, services/
 * pipeline-key-sync.ts sync-key/revoke-key) while start-prod.js pins
 * the orchestrator to port 3456 in the same container. Preflight only
 * shape-checked /^https?:\/\//, so a near-miss value (wrong port, no
 * port, https to the plain-HTTP loopback, a path/query suffix,
 * surrounding whitespace) passed silently — and every sync failure is
 * swallowed (catch {}), so config/key sync (including revocation of a
 * deleted key's pipeline copy) silently never arrived. Fix: the
 * supervisor pins PIPELINE_URL for the saas-api child exactly like it
 * pins both PORTs, and preflight warns in production when the
 * dashboard value is not the loopback orchestrator origin, so the
 * wrong dashboard value is visible instead of silently ignored.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuvzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  DATABASE_URL: 'postgres://u:p@host/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'x',
  RESEND_API_KEY: 'x',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'x',
};

const pipelineWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('PIPELINE_URL'));

describe('validate-env PIPELINE_URL near-miss', () => {
  it('warns on values that can never reach the pinned orchestrator', () => {
    for (const bad of [
      'http://localhost:3457', // wrong port
      'http://localhost:3000', // the saas-api itself
      'http://localhost', // port 80
      'https://localhost:3456', // TLS to plain HTTP
      'http://localhost:3456/api', // path -> /api/api/internal/...
      'http://localhost:3456?x=1', // query swallows the appended path
      'http://localhost:3456#frag',
      ' http://localhost:3456 ', // runtime never trims; fetch throws
      'http://user:pass@localhost:3456',
      'https://pipeline.example.com', // not the in-container orchestrator
    ]) {
      expect(pipelineWarnings({ ...cleanProd, PIPELINE_URL: bad }), bad).toHaveLength(1);
    }
  });

  it('is silent on loopback origins the runtime honours verbatim', () => {
    for (const good of [
      'http://localhost:3456',
      'http://localhost:3456/', // runtime strips trailing slashes
      'http://127.0.0.1:3456',
      'http://[::1]:3456',
    ]) {
      expect(pipelineWarnings({ ...cleanProd, PIPELINE_URL: good }), good).toEqual([]);
    }
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });

  it('does not warn outside production (standalone dev pipeline)', () => {
    expect(pipelineWarnings({ ...cleanProd, NODE_ENV: 'development', PIPELINE_URL: 'http://localhost:9999' }))
      .toEqual([]);
  });

  it('never echoes the value', () => {
    const warnings = pipelineWarnings({ ...cleanProd, PIPELINE_URL: 'http://user:sekretpw@localhost:3457' });
    expect(warnings.join('\n')).not.toContain('sekretpw');
  });
});

describe('start-prod pins PIPELINE_URL for the saas-api child', () => {
  it('exports the pinned loopback origin matching the orchestrator port', () => {
    expect(startProd.ORCHESTRATOR_PORT).toBe('3456');
    expect(startProd.PIPELINE_URL).toBe(`http://localhost:${startProd.ORCHESTRATOR_PORT}`);
  });
});
