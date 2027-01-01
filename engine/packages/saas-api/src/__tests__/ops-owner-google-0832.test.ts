/**
 * Team 7 ops (2026-12-24 08:32): OWNER_EMAIL + GOOGLE_CLIENT_ID/SECRET
 * near-miss class (the 06:32 report's named next hunt).
 *  - OWNER_EMAIL was compared raw (case only) at eight sites, so a
 *    pasted surrounding-whitespace or display-name value
 *    (" Owner <owner@…> ") locked the platform owner out of every
 *    owner surface while preflight (trim + includes('@')) passed it;
 *    malformed shapes ("owner@", "@x.com", "a@b", two addresses,
 *    CRLF) also passed preflight, and a whitespace-only value booted
 *    (truthy) instead of failing closed like an unset one.
 *  - GOOGLE_CLIENT_ID/SECRET were sent to Google raw: surrounding
 *    whitespace broke the exact client_id/secret match, and a
 *    whitespace-only pair read enabled:true on /google/status and
 *    redirected to Google with a blank client_id. Internal
 *    whitespace (wrapped paste) likewise failed only at Google.
 *    Preflight trimmed before checking, so it said nothing.
 * Fix at the real wiring; preflight mirrors runtime. No env flip.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { hashPassword, MailerService, createPrimaryDatabase } from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { createOwnerAuthRoutes } from '../routes/owner-auth';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuuVzvzvzvzvzvzvzvzvzvzvzvzvzvzvzz',
  DATABASE_URL: 'postgres://u:p@host.example.com:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-test',
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'sk-test',
};

const OWNER_HASH = hashPassword('owner-pass-123');
const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ['OWNER_EMAIL', 'OWNER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function request(app: express.Express, method: string, path: string, body?: any) {
  return new Promise<{ status: number; location: string; json: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request(
        { hostname: '127.0.0.1', port, path, method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
        (res) => {
          let buf = '';
          res.on('data', (c) => { buf += c; });
          res.on('end', () => {
            server.close();
            let json: any = null;
            try { json = JSON.parse(buf); } catch { /* redirect */ }
            resolve({ status: res.statusCode || 0, location: res.headers.location || '', json });
          });
        });
      if (data) req.write(data);
      req.end();
    });
  });
}

function ownerApp(ownerEmailEnv: string) {
  process.env.OWNER_EMAIL = ownerEmailEnv;
  process.env.OWNER_PASSWORD = OWNER_HASH;
  const user = {
    id: 'owner-1', email: 'owner@example.com', name: 'Owner',
    passwordHash: OWNER_HASH, tokenVersion: 0,
  };
  const userRepo = { findByEmail: (e: string) => (e === user.email ? user : null) };
  const app = express();
  app.use(express.json());
  app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo as any, {} as any, 'test-secret-at-least-32-characters-long'));
  return app;
}

describe('OWNER_EMAIL runtime near-misses', () => {
  it('canonical value still logs in', async () => {
    const r = await request(ownerApp('owner@example.com'), 'POST', '/api/owner/auth/login',
      { email: 'owner@example.com', password: 'owner-pass-123' });
    expect(r.status).toBe(200);
  });

  it('surrounding whitespace / display-name / uppercase env still logs in', async () => {
    for (const v of [
      '  owner@example.com\n',
      'BurFlow Owner <owner@example.com>',
      'OWNER@EXAMPLE.COM',
    ]) {
      const r = await request(ownerApp(v), 'POST', '/api/owner/auth/login',
        { email: 'owner@example.com', password: 'owner-pass-123' });
      expect(r.status, v).toBe(200);
    }
  }, 30_000);

  it('whitespace-only OWNER_EMAIL fails closed at boot like unset', () => {
    process.env.OWNER_PASSWORD = OWNER_HASH;
    process.env.OWNER_EMAIL = '   ';
    expect(() => createOwnerAuthRoutes({} as any, {} as any, 'test-secret-at-least-32-characters-long'))
      .toThrow(/OWNER_EMAIL/);
  });

  it('malformed OWNER_EMAIL never matches a login (fail closed, no partial parse)', async () => {
    for (const v of ['owner@example.com, other@example.com', 'owner@example.com\r\nBcc: x@y.burflow.co']) {
      const r = await request(ownerApp(v), 'POST', '/api/owner/auth/login',
        { email: 'owner@example.com', password: 'owner-pass-123' });
      // security-ops jan1: uniform 401 (fail closed, no owner-mailbox oracle).
      expect(r.status, v).toBe(401);
    }
  }, 30_000);
});

function googleApp(googleOptions: any) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    {} as any, {} as any, {} as any, 'test-secret-at-least-32-characters-long',
    undefined, undefined, undefined, googleOptions,
  ));
  return app;
}

describe('GOOGLE_CLIENT_ID/SECRET runtime near-misses', () => {
  it('surrounding whitespace is trimmed before Google sees it', async () => {
    const app = googleApp({ clientId: '  cid-123\n', clientSecret: ' csecret ' });
    const status = await request(app, 'GET', '/api/auth/google/status');
    expect(status.json.enabled).toBe(true);
    const r = await request(app, 'GET', '/api/auth/google');
    expect(new URL(r.location).searchParams.get('client_id')).toBe('cid-123');
  });

  it('whitespace-only pair reads disabled, not enabled-with-blank-id', async () => {
    const app = googleApp({ clientId: '   ', clientSecret: ' \n' });
    const status = await request(app, 'GET', '/api/auth/google/status');
    expect(status.json.enabled).toBe(false);
    const r = await request(app, 'GET', '/api/auth/google');
    expect(r.location).toContain('google_not_configured');
  });

  it('internal whitespace (wrapped paste) disables instead of failing at Google', async () => {
    const app = googleApp({ clientId: 'cid 123', clientSecret: 'csecret' });
    const status = await request(app, 'GET', '/api/auth/google/status');
    expect(status.json.enabled).toBe(false);
  });

  it('half pair stays disabled', async () => {
    const app = googleApp({ clientId: 'cid-123', clientSecret: '' });
    const status = await request(app, 'GET', '/api/auth/google/status');
    expect(status.json.enabled).toBe(false);
  });
});

describe('preflight mirrors OWNER_EMAIL / Google runtime', () => {
  it('clean prod env has no OWNER_EMAIL/Google error', () => {
    const { errors } = validateEnv({ ...cleanProd, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs' });
    expect(errors.filter((e: string) => /OWNER_EMAIL|GOOGLE/.test(e))).toEqual([]);
  });

  it('malformed OWNER_EMAIL shapes are preflight errors', () => {
    for (const v of ['owner@', '@example.com', 'owner@localhost', 'owner@@example.com',
      'owner@example.com, other@example.com', 'owner @example.com', 'not-an-email']) {
      const { errors } = validateEnv({ ...cleanProd, OWNER_EMAIL: v });
      expect(errors.some((e: string) => e.includes('OWNER_EMAIL')), v).toBe(true);
    }
  });

  it('whitespace/display/uppercase OWNER_EMAIL is not an error (runtime normalises)', () => {
    for (const v of ['  owner@example.com\n', 'Owner <owner@example.com>', 'OWNER@EXAMPLE.COM']) {
      const { errors } = validateEnv({ ...cleanProd, OWNER_EMAIL: v });
      expect(errors.some((e: string) => e.includes('OWNER_EMAIL')), v).toBe(false);
    }
  });

  it('Google surrounding whitespace warns; internal whitespace warns as ignored', () => {
    const around = validateEnv({ ...cleanProd, GOOGLE_CLIENT_ID: ' cid ', GOOGLE_CLIENT_SECRET: 'cs' });
    expect(around.warnings.some((w: string) => w.includes('GOOGLE_CLIENT_ID'))).toBe(true);
    const inside = validateEnv({ ...cleanProd, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'c secret' });
    expect(inside.warnings.some((w: string) => w.includes('GOOGLE_CLIENT_SECRET'))).toBe(true);
  });

  it('whitespace-only Google value warns as not set', () => {
    const { warnings } = validateEnv({ ...cleanProd, GOOGLE_CLIENT_ID: '   ', GOOGLE_CLIENT_SECRET: 'cs' });
    expect(warnings.some((w: string) => w.includes('GOOGLE_CLIENT_ID'))).toBe(true);
  });
});

describe('boot fail-closed whitespace near-misses (DATABASE_URL / Resend key)', () => {
  it('DATABASE_URL surrounding whitespace is trimmed, not a boot crash preflight missed', () => {
    let seen = '';
    const fake = { close() {} } as any;
    createPrimaryDatabase({
      databaseUrl: '  postgres://u:p@host.example.com:5432/db\n',
      sqlitePath: ':memory:', nodeEnv: 'production',
      pgFactory: (url: string) => { seen = url; return fake; },
    });
    expect(seen).toBe('postgres://u:p@host.example.com:5432/db');
  });

  it('whitespace-only DATABASE_URL is missing in production (fail closed, no SQLite)', () => {
    expect(() => createPrimaryDatabase({
      databaseUrl: '   ', sqlitePath: ':memory:', nodeEnv: 'production',
    })).toThrow(/DATABASE_URL is required/);
  });

  it('blank RESEND_API_KEY does not shadow the SENDGRID alias in the mailer', async () => {
    const mailer = MailerService.fromEnv({
      RESEND_API_KEY: '   ', SENDGRID_API_KEY: ' re_fallback ',
      EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
    } as any);
    let auth = '';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      auth = init.headers.Authorization;
      return { ok: true, json: async () => ({}) };
    }) as any;
    try {
      await mailer.send({ to: 'a@mail.burflow.co', subject: 's', text: 't' } as any);
    } finally { globalThis.fetch = realFetch; }
    expect(auth).toBe('Bearer re_fallback');
  });

  it('preflight warns on surrounding whitespace in DATABASE_URL / RESEND_API_KEY', () => {
    const { warnings } = validateEnv({
      ...cleanProd,
      DATABASE_URL: ' postgres://u:p@host.example.com:5432/db ',
      RESEND_API_KEY: ' re_test\n',
    });
    expect(warnings.some((w: string) => w.includes('DATABASE_URL'))).toBe(true);
    expect(warnings.some((w: string) => w.includes('RESEND_API_KEY'))).toBe(true);
  });
});
