/**
 * Team 7 ops (2026-12-24 04:32): GOOGLE_REDIRECT_URI near-miss class
 * (the 02:32 APP_URL report's named next hunt). googleConfig used the
 * raw env value verbatim: an empty string (docker-compose sets
 * GOOGLE_REDIRECT_URI=${...:-}) defeated the ?? fallback and sent
 * redirect_uri="" to Google, surrounding whitespace went to Google
 * untrimmed (exact-match mismatch), and APP_URL=<api host> with no
 * redirect URI derived an .onrender.com callback AND landed the token
 * handoff on the API host (no frontend route). frontendBaseUrl's
 * redirect-origin fallback also accepted non-http(s) origins (ftp://).
 * Preflight said nothing about any of it. Fix: runtime trims, treats
 * empty as unset (derive from APP_URL origin), handoff falls back to
 * the production frontend when the redirect origin is also the API
 * host / unusable, frontend fallback requires http(s); preflight
 * warns in production on near-miss values. Values never echoed.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createAuthRoutes } from '../routes/auth';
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
  EMAIL_FROM: 'BurFlow <hello@mail.example.com>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: strong,
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
};

const redirectWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('GOOGLE_REDIRECT_URI'));

afterEach(() => { delete process.env.GOOGLE_REDIRECT_URI; });

function googleApp(googleOptions: any) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    {} as any, {} as any, {} as any, 'test-secret-at-least-32-characters-long',
    undefined, undefined, undefined,
    { clientId: 'cid', clientSecret: 'csecret', ...googleOptions },
  ));
  return app;
}

function getLocation(app: express.Express, path: string): Promise<string> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      http.get({ hostname: '127.0.0.1', port, path }, (res) => {
        res.resume();
        res.on('end', () => { server.close(); resolve(res.headers.location || ''); });
      });
    });
  });
}

describe('googleConfig GOOGLE_REDIRECT_URI near-misses', () => {
  it('empty redirect URI derives from the APP_URL origin instead of sending ""', async () => {
    const loc = await getLocation(
      googleApp({ appUrl: 'https://bur-flow.vercel.app', redirectUri: '' }),
      '/api/auth/google');
    expect(new URL(loc).searchParams.get('redirect_uri'))
      .toBe('https://bur-flow.vercel.app/api/auth/google/callback');
  });

  it('whitespace-padded redirect URI is trimmed before it reaches Google', async () => {
    const loc = await getLocation(
      googleApp({
        appUrl: 'https://bur-flow.vercel.app',
        redirectUri: '  https://bur-flow.vercel.app/api/auth/google/callback  ',
      }),
      '/api/auth/google');
    expect(new URL(loc).searchParams.get('redirect_uri'))
      .toBe('https://bur-flow.vercel.app/api/auth/google/callback');
  });

  it('normal explicit redirect URI is unchanged', async () => {
    const loc = await getLocation(
      googleApp({
        appUrl: 'https://app.example.com',
        redirectUri: 'https://app.example.com/api/auth/google/callback',
      }),
      '/api/auth/google');
    expect(new URL(loc).searchParams.get('redirect_uri'))
      .toBe('https://app.example.com/api/auth/google/callback');
  });

  it('API-host APP_URL with no redirect URI: handoff lands on the frontend, not the API host', async () => {
    delete process.env.GOOGLE_REDIRECT_URI;
    const loc = await getLocation(
      googleApp({ appUrl: 'https://burflow.onrender.com' }),
      '/api/auth/google/callback');
    expect(loc).toBe('https://bur-flow.vercel.app/login?error=google_state_mismatch');
  });

  it('frontendBaseUrl redirect fallback requires an http(s) origin', () => {
    process.env.GOOGLE_REDIRECT_URI = 'ftp://files.example.com/api/auth/google/callback';
    expect(frontendBaseUrl('https://burflow.onrender.com'))
      .toBe('https://bur-flow.vercel.app');
    process.env.GOOGLE_REDIRECT_URI = 'https://user:secret@app.example.com/api/auth/google/callback';
    expect(frontendBaseUrl('https://burflow.onrender.com'))
      .toBe('https://app.example.com');
  });
});

describe('validate-env GOOGLE_REDIRECT_URI preflight mirror', () => {
  it('canonical redirect URI is silent', () => {
    expect(redirectWarnings({
      ...cleanProd,
      GOOGLE_REDIRECT_URI: 'https://bur-flow.vercel.app/api/auth/google/callback',
    })).toEqual([]);
  });

  it('warns on near-miss values, without echoing them', () => {
    for (const near of [
      ' https://bur-flow.vercel.app/api/auth/google/callback ',
      'https://bur-flow.vercel.app/api/auth/google/callback/',
      'https://bur-flow.vercel.app/auth/callback',
      'https://bur-flow.vercel.app/api/auth/google/callback?x=1',
      'https://bur-flow.vercel.app/api/auth/google/callback#frag',
      'https://user:secret@bur-flow.vercel.app/api/auth/google/callback',
      'http://bur-flow.vercel.app/api/auth/google/callback',
      'https://burflow.onrender.com/api/auth/google/callback',
      'not-a-url',
    ]) {
      const warnings = redirectWarnings({ ...cleanProd, GOOGLE_REDIRECT_URI: near });
      expect(warnings.length, near).toBeGreaterThan(0);
      expect(warnings.join(' ')).not.toContain('secret');
      expect(warnings.join(' ')).not.toContain('bur-flow.vercel.app');
    }
  });

  it('warns when Google is configured, APP_URL is the API host and no redirect URI is set', () => {
    const warnings = redirectWarnings({
      ...cleanProd, APP_URL: 'https://burflow.onrender.com',
    });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).not.toContain('burflow.onrender.com');
  });

  it('unset redirect URI with a frontend APP_URL stays silent (derived)', () => {
    expect(redirectWarnings(cleanProd)).toEqual([]);
  });
});
