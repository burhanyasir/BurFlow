/**
 * Team 7 ops (2026-12-24 02:32): APP_URL near-miss class. Every
 * human-opened link is built as `${frontendBaseUrl()}/reset-password…`
 * (reset, verify, invite, lead alert), but frontendBaseUrl returned the
 * configured value VERBATIM apart from trailing slashes. A near-miss
 * APP_URL — path ("…/dashboard"), query, hash, surrounding whitespace,
 * or userinfo — passed the production preflight (it only checked the
 * "https://" prefix) and then produced broken email links
 * ("…/dashboard/reset-password", "…?x=1/reset-password") or, with
 * userinfo, leaked the embedded credential into every emailed link.
 * "https://" with no host also passed preflight while the runtime
 * silently fell back to the default frontend. Fix: runtime returns the
 * canonical url.origin (normal config unchanged, non-default port
 * kept, same model as the widget snippet + CORS_ORIGIN fixes),
 * preflight requires a parseable https URL with a host and warns in
 * production on non-canonical / .onrender.com values the runtime
 * normalises or ignores. Values are never echoed.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { frontendBaseUrl } from '../services/frontend-url';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$12$abcdefghijklmnopqrstuuVZp6Q8m0yJ0e0e0e0e0e0e0e0e0e0e0e',
  DATABASE_URL: 'postgres://u:p@db.example.com:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: strong,
  RESEND_API_KEY: strong,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: strong,
};

const appUrlErrors = (env: any) =>
  validateEnv(env).errors.filter((e: string) => e.includes('APP_URL'));
const appUrlWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('APP_URL'));

afterEach(() => { delete process.env.GOOGLE_REDIRECT_URI; });

describe('frontendBaseUrl canonicalisation', () => {
  it('normalises near-miss APP_URL values to the origin', () => {
    expect(frontendBaseUrl('https://app.example.com/dashboard'))
      .toBe('https://app.example.com');
    expect(frontendBaseUrl('https://app.example.com?x=1'))
      .toBe('https://app.example.com');
    expect(frontendBaseUrl('https://app.example.com#frag'))
      .toBe('https://app.example.com');
    expect(frontendBaseUrl(' https://app.example.com '))
      .toBe('https://app.example.com');
    expect(frontendBaseUrl('https://user:secret@app.example.com'))
      .toBe('https://app.example.com');
    expect(frontendBaseUrl('https://APP.Example.COM:443'))
      .toBe('https://app.example.com');
  });

  it('leaves normal config untouched, keeps non-default ports + local dev', () => {
    expect(frontendBaseUrl('https://bur-flow.vercel.app'))
      .toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('https://bur-flow.vercel.app/'))
      .toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('https://app.example.com:8443'))
      .toBe('https://app.example.com:8443');
    expect(frontendBaseUrl('http://localhost:5178'))
      .toBe('http://localhost:5178');
  });

  it('still falls back for API host, malformed and non-http values', () => {
    expect(frontendBaseUrl('https://burflow.onrender.com'))
      .toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('https://')).toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('not a url')).toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('ftp://app.example.com'))
      .toBe('https://bur-flow.vercel.app');
  });
});

describe('validate-env APP_URL preflight mirror', () => {
  it('canonical APP_URL is silent', () => {
    expect(appUrlErrors(cleanProd)).toEqual([]);
    expect(appUrlWarnings(cleanProd)).toEqual([]);
    expect(appUrlWarnings({ ...cleanProd, APP_URL: 'https://bur-flow.vercel.app/' }))
      .toEqual([]);
  });

  it('hostless / unparseable https APP_URL is an error, not a silent fallback', () => {
    for (const bad of ['https://', 'https://exa mple.com', 'http://app.example.com']) {
      expect(appUrlErrors({ ...cleanProd, APP_URL: bad }).length, bad)
        .toBeGreaterThan(0);
    }
  });

  it('warns on non-canonical values the runtime normalises, without echoing', () => {
    // Public host: app.example.com is now an APP_URL error outright
    // (ops 1432 non-public host), so near-miss warnings pin on a
    // verifiable fixture domain.
    for (const near of [
      'https://app.burflow.co/dashboard',
      'https://app.burflow.co?x=1',
      ' https://app.burflow.co ',
      'https://user:secret@app.burflow.co',
    ]) {
      const warnings = appUrlWarnings({ ...cleanProd, APP_URL: near });
      expect(warnings.length, near).toBeGreaterThan(0);
      expect(warnings.join(' ')).not.toContain('secret');
      expect(warnings.join(' ')).not.toContain('app.burflow.co');
      expect(appUrlErrors({ ...cleanProd, APP_URL: near })).toEqual([]);
    }
  });

  it('warns when APP_URL is the API host the runtime ignores for email links', () => {
    const warnings = appUrlWarnings(
      { ...cleanProd, APP_URL: 'https://burflow.onrender.com' });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).not.toContain('burflow.onrender.com');
  });
});
