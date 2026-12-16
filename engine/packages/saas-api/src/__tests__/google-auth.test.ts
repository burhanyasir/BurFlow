import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import http from 'http';

const TEST_DB = join(__dirname, '__test_google_auth__.db');
const JWT_SECRET = 'google-auth-test-secret-at-least-32-chars';

let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let app: express.Express;
let profile: any;

function fakeFetch(url: string) {
  if (String(url).includes('oauth2.googleapis.com/token')) {
    return Promise.resolve({ ok: true, json: async () => ({ access_token: 'google-access-token' }) });
  }
  return Promise.resolve({ ok: true, json: async () => profile });
}

function request(path: string, cookie?: string) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = cookie ? { Cookie: cookie } : {};
      http.get({ hostname: '127.0.0.1', port, path, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          let body: any = null;
          try { body = data ? JSON.parse(data) : null; } catch { body = data; }
          resolve({ status: res.statusCode || 0, headers: res.headers, body });
        });
      });
    });
  });
}

async function startFlow() {
  const res = await request('/api/auth/google?next=/dashboard');
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get('state')!;
  const setCookie = (res.headers['set-cookie'] || [])[0] || '';
  return { res, location, state, cookie: setCookie.split(';')[0] };
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, widgetConfigRepo, undefined, undefined, {
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    redirectUri: 'https://bur-flow.vercel.app/api/auth/google/callback',
    // Regression: production APP_URL pointed at the API host and the
    // token handoff landed there with Cannot GET. Frontend origin wins.
    appUrl: 'https://burflow.onrender.com',
    fetchFn: fakeFetch as any,
  }));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('Google sign-in', () => {
  it('status reports enabled when credentials are configured', async () => {
    const res = await request('/api/auth/google/status');
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
  });

  it('start redirects to Google with state cookie', async () => {
    const { res, location, cookie } = await startFlow();
    expect(res.status).toBe(302);
    expect(location).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location).toContain('scope=openid+email+profile');
    expect(cookie).toContain('burflow_google_state=');
  });

  it('callback creates a verified account and workspace for a new Google user', async () => {
    profile = { email: 'New@Gmail.com', email_verified: true, name: 'New Person', picture: 'https://example.com/a.png' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('https://bur-flow.vercel.app/auth/google/callback#');
    expect(res.headers.location).toContain('token=');
    const user = userRepo.findByEmail('new@gmail.com');
    expect(user).not.toBeNull();
    expect(user!.emailVerified).toBe(true);
    expect(tenantRepo.findByOwner(user!.id)).toHaveLength(1);
  });

  it('callback links to the existing account with the same verified email', async () => {
    const existing = userRepo.create({ email: 'owner@company.com', password: 'password123', name: 'Owner' });
    const tenant = tenantRepo.create({ name: 'Owner Co', ownerId: existing.id });
    profile = { email: 'owner@company.com', email_verified: true, name: 'Owner' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/auth/google/callback#');
    const after = userRepo.findByEmail('owner@company.com');
    expect(after!.id).toBe(existing.id);
    expect(after!.emailVerified).toBe(true);
    expect(tenantRepo.findByOwner(existing.id).map((t) => t.id)).toEqual([tenant.id]);
  });

  it('callback to a pre-registered unverified account rotates its password (pre-hijacking guard)', async () => {
    const squatter = userRepo.create({ email: 'squatted@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    expect(squatter.emailVerified).toBeFalsy();
    const beforeHash = userRepo.findByEmail('squatted@company.com')!.passwordHash;
    profile = { email: 'squatted@company.com', email_verified: true, name: 'Real Owner' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    const after = userRepo.findByEmail('squatted@company.com')!;
    expect(after.id).toBe(squatter.id);
    expect(after.emailVerified).toBe(true);
    expect(after.passwordHash).not.toBe(beforeHash);
  });

  it('callback rejects an unverified Google email', async () => {
    profile = { email: 'victim@company.com', email_verified: false, name: 'Attacker' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.headers.location).toContain('error=google_email_unverified');
    expect(userRepo.findByEmail('victim@company.com')).toBeNull();
  });

  it('callback rejects a state that does not match the cookie', async () => {
    profile = { email: 'new@gmail.com', email_verified: true, name: 'New Person' };
    const { state } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, 'burflow_google_state=forged');
    expect(res.headers.location).toContain('error=google_state_mismatch');
  });
});
