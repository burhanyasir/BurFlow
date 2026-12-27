import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes, GOOGLE_OAUTH_FETCH_TIMEOUT_MS } from '../routes/auth';
import type Database from 'better-sqlite3';

/**
 * lat1153: server-side one-shot fetch bounds audit. Mailer (Resend 10s /
 * SMTP phases), WhatsApp (10s/chunk), Stripe (15s), pipeline sync (5s),
 * Whop billing (15s) and embedding (30s) were already bounded; the one
 * unbounded server class left was the Google OAuth callback: the token
 * exchange and userinfo fetches were awaited with no signal, so a hung
 * Google endpoint held the sign-in request (and its socket) forever.
 * Both fetches must carry an abort bound; a timeout rejects into the
 * existing catch -> ?error=google_failed redirect, exactly like a
 * network failure today.
 */
const TEST_DB = join(__dirname, '__test_lat1153_google_bound__.db');
const JWT_SECRET = 'lat1153-test-secret';

let db: Database.Database;
let app: express.Express;
let calls: Array<{ url: string; init: any }> = [];
let mode: 'ok' | 'hang-token' = 'ok';

function fakeFetch(url: string, init: any) {
  calls.push({ url: String(url), init });
  if (mode === 'hang-token' && String(url).includes('oauth2.googleapis.com/token')) {
    // Hung socket: only settles when the caller's signal aborts.
    return new Promise((_resolve, reject) => {
      const signal: AbortSignal | undefined = init?.signal;
      if (!signal) return; // unbounded: never settles (the bug)
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }
  if (String(url).includes('oauth2.googleapis.com/token')) {
    return Promise.resolve({ ok: true, json: async () => ({ access_token: 'google-access-token' }) });
  }
  return Promise.resolve({
    ok: true,
    json: async () => ({ sub: 'lat1153-sub', email: 'lat1153@gmail.com', email_verified: true, name: 'Lat' }),
  });
}

function request(path: string, cookie?: string) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const req = http.request(
        { hostname: '127.0.0.1', port, path, headers: cookie ? { Cookie: cookie } : {} },
        (res) => {
          res.on('data', () => {});
          res.on('end', () => { server.close(); resolve({ status: res.statusCode || 0, headers: res.headers }); });
        },
      );
      req.on('error', (err) => { server.close(); reject(err); });
      req.end();
    });
  });
}

async function callback() {
  const start = await request('/api/auth/google?next=/dashboard');
  const state = new URL(start.headers.location as string).searchParams.get('state')!;
  const cookie = ((start.headers['set-cookie'] || [])[0] || '').split(';')[0];
  return request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    new UserRepository(db), new TenantRepository(db), new RefreshTokenRepository(db),
    JWT_SECRET, new WidgetConfigRepository(db), undefined, undefined,
    {
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      redirectUri: 'https://bur-flow.vercel.app/api/auth/google/callback',
      appUrl: 'https://bur-flow.vercel.app',
      fetchFn: fakeFetch as any,
    },
  ));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('lat1153 Google OAuth fetch bound', () => {
  it('exports a finite positive bound in line with sibling one-shot fetches', () => {
    expect(Number.isFinite(GOOGLE_OAUTH_FETCH_TIMEOUT_MS)).toBe(true);
    expect(GOOGLE_OAUTH_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(GOOGLE_OAUTH_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it('passes a live AbortSignal to BOTH token and userinfo fetches, success unchanged', async () => {
    mode = 'ok';
    calls = [];
    const res = await callback();
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/auth/google/callback#');
    expect(res.headers.location).toContain('token=');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('oauth2.googleapis.com/token');
    expect(calls[1].url).toContain('openidconnect.googleapis.com/v1/userinfo');
    for (const call of calls) {
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.signal.aborted).toBe(false);
    }
    // Distinct signals: each fetch gets its own bound, so a slow token
    // exchange cannot eat the userinfo budget (or vice versa).
    expect(calls[0].init.signal).not.toBe(calls[1].init.signal);
  });

  it('a hung token endpoint settles via the bound into google_failed, not forever', async () => {
    mode = 'hang-token';
    calls = [];
    const started = Date.now();
    const res = await callback();
    const elapsed = Date.now() - started;
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('error=google_failed');
    // Settled by the bound (10s), with generous CI slack — and crucially
    // it settled at all, which the unbounded fetch never did.
    expect(elapsed).toBeGreaterThanOrEqual(GOOGLE_OAUTH_FETCH_TIMEOUT_MS - 1_000);
    expect(elapsed).toBeLessThan(GOOGLE_OAUTH_FETCH_TIMEOUT_MS + 10_000);
    expect(calls).toHaveLength(1);
  }, 30_000);
});
