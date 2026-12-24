/**
 * Team 7 ops (2026-12-23 20:32): CORS_ORIGIN is read by exactly one
 * child (saas-api credentialed global cors). parseCorsOrigin returned
 * entries VERBATIM and the cors package matches the Origin header by
 * exact string equality, so a near-miss entry — trailing slash
 * ("https://app.example.com/"), uppercase host, explicit default port
 * (":443"), or userinfo — passed both preflight and runtime yet could
 * NEVER match a real Origin header: credentialed dashboard CORS
 * silently blocked, nothing in boot logs. Preflight also only checked
 * the exact "*", so entries the runtime throws on at boot (path,
 * missing scheme, "*" inside a list) passed preflight and crash-looped
 * the deploy instead of failing preflight with a clear name+rule.
 * Fix: runtime returns the canonical url.origin (normal config
 * unchanged), preflight mirrors the runtime parse — error on entries
 * that throw at boot, warn in production on non-canonical entries the
 * runtime now normalizes. Values are never echoed.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { parseCorsOrigin } from '../utils/env-config';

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

const corsErrors = (env: any) =>
  validateEnv(env).errors.filter((e: string) => e.includes('CORS_ORIGIN'));
const corsWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('CORS_ORIGIN'));

describe('parseCorsOrigin canonicalisation', () => {
  it('normalises near-miss entries to the exact Origin-header form', () => {
    expect(parseCorsOrigin('https://app.example.com/', 'production'))
      .toEqual(['https://app.example.com']);
    expect(parseCorsOrigin('https://APP.Example.COM', 'production'))
      .toEqual(['https://app.example.com']);
    expect(parseCorsOrigin('https://app.example.com:443', 'production'))
      .toEqual(['https://app.example.com']);
    expect(parseCorsOrigin('http://localhost:80', 'production'))
      .toEqual(['http://localhost']);
    expect(parseCorsOrigin('https://user@app.example.com', 'production'))
      .toEqual(['https://app.example.com']);
  });

  it('leaves normal config untouched, keeps non-default ports', () => {
    expect(parseCorsOrigin('https://app.example.com, https://www.example.com:8443', 'production'))
      .toEqual(['https://app.example.com', 'https://www.example.com:8443']);
    expect(parseCorsOrigin(undefined, 'production')).toBe(false);
    expect(parseCorsOrigin('false', 'production')).toBe(false);
    expect(parseCorsOrigin('*', 'development')).toBe(true);
  });

  it('still refuses non-origins and "*" in production, without echoing the value', () => {
    for (const bad of ['app.example.com', 'https://app.example.com/path',
      'https://app.example.com?x=1', 'ftp://app.example.com', '*']) {
      let message = '';
      try { parseCorsOrigin(bad, 'production'); } catch (e: any) { message = e.message; }
      expect(message, bad).toMatch(/CORS_ORIGIN/);
      expect(message, bad).not.toContain('app.example.com');
    }
  });
});

describe('validate-env CORS_ORIGIN mirror', () => {
  it('errors on entries the runtime throws on at boot', () => {
    for (const bad of [
      'https://app.example.com/path',
      'app.example.com',
      'https://app.example.com?x=1',
      'ftp://app.example.com',
      '*,https://app.example.com',
      '*',
    ]) {
      expect(corsErrors({ ...cleanProd, CORS_ORIGIN: bad }), bad).toHaveLength(1);
    }
  });

  it('warns in production on non-canonical entries the runtime normalises', () => {
    for (const nearMiss of [
      'https://app.example.com/',
      'https://APP.example.com',
      'https://app.example.com:443',
      'https://user@app.example.com',
    ]) {
      const env = { ...cleanProd, CORS_ORIGIN: nearMiss };
      expect(corsErrors(env), nearMiss).toHaveLength(0);
      expect(corsWarnings(env), nearMiss).toHaveLength(1);
      expect(corsWarnings(env)[0]).not.toContain('app.example.com');
    }
  });

  it('stays silent on canonical config, unset, and "false"', () => {
    for (const good of ['https://app.example.com', 'https://app.example.com,https://www.example.com:8443', 'false', undefined]) {
      const env = { ...cleanProd, CORS_ORIGIN: good };
      expect(corsErrors(env), String(good)).toHaveLength(0);
      expect(corsWarnings(env), String(good)).toHaveLength(0);
    }
  });
});
