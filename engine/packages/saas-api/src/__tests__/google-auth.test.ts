import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { createPasswordResetRoutes } from '../routes/auth-password-reset';
import { generateToken, comparePassword } from '@conversation-engine/saas-core';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import http from 'http';

const TEST_DB = join(__dirname, '__test_google_auth__.db');
const JWT_SECRET = 'google-auth-test-secret-at-least-32-chars';

let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let refreshTokenRepo: RefreshTokenRepository;
let app: express.Express;
let profile: any;

function fakeFetch(url: string) {
  if (String(url).includes('oauth2.googleapis.com/token')) {
    return Promise.resolve({ ok: true, json: async () => ({ access_token: 'google-access-token' }) });
  }
  return Promise.resolve({ ok: true, json: async () => profile });
}

function request(path: string, cookie?: string, opts?: { method?: string; headers?: Record<string, string>; body?: any }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = { ...(cookie ? { Cookie: cookie } : {}), ...(opts?.headers || {}) };
      const payload = opts?.body ? JSON.stringify(opts.body) : undefined;
      if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(Buffer.byteLength(payload)); }
      const req = http.request({ hostname: '127.0.0.1', port, path, headers, method: opts?.method || 'GET' }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          let body: any = null;
          try { body = data ? JSON.parse(data) : null; } catch { body = data; }
          resolve({ status: res.statusCode || 0, headers: res.headers, body });
        });
      });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

async function googleCallback() {
  const { state, cookie } = await startFlow();
  return request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
}

function fragmentToken(location: string): string {
  return new URLSearchParams(location.split('#')[1]).get('token')!;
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
  refreshTokenRepo = new RefreshTokenRepository(db);
  const widgetConfigRepo = new WidgetConfigRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/auth', createPasswordResetRoutes(userRepo, refreshTokenRepo));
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
    profile = { sub: 'google-sub-new', email: 'New@Gmail.com', email_verified: true, name: 'New Person', picture: 'https://example.com/a.png' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('https://bur-flow.vercel.app/auth/google/callback#');
    expect(res.headers.location).toContain('token=');
    const user = userRepo.findByEmail('new@gmail.com');
    expect(user).not.toBeNull();
    expect(user!.emailVerified).toBe(true);
    expect(user!.googleSub).toBe('google-sub-new');
    expect(tenantRepo.findByOwner(user!.id)).toHaveLength(1);
  });

  it('callback links to the existing account with the same verified email', async () => {
    const existing = userRepo.create({ email: 'owner@company.com', password: 'password123', name: 'Owner' });
    const tenant = tenantRepo.create({ name: 'Owner Co', ownerId: existing.id });
    profile = { sub: 'google-sub-owner', email: 'owner@company.com', email_verified: true, name: 'Owner' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/auth/google/callback#');
    const after = userRepo.findByEmail('owner@company.com');
    expect(after!.id).toBe(existing.id);
    expect(after!.emailVerified).toBe(true);
    expect(after!.googleSub).toBe('google-sub-owner');
    expect(tenantRepo.findByOwner(existing.id).map((t) => t.id)).toEqual([tenant.id]);
  });

  it('callback to a pre-registered unverified account rotates its password (pre-hijacking guard)', async () => {
    const squatter = userRepo.create({ email: 'squatted@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    expect(squatter.emailVerified).toBeFalsy();
    const beforeHash = userRepo.findByEmail('squatted@company.com')!.passwordHash;
    profile = { sub: 'google-sub-squatted', email: 'squatted@company.com', email_verified: true, name: 'Real Owner' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.status).toBe(302);
    const after = userRepo.findByEmail('squatted@company.com')!;
    expect(after.id).toBe(squatter.id);
    expect(after.emailVerified).toBe(true);
    expect(after.passwordHash).not.toBe(beforeHash);
  });

  it('callback rejects an unverified Google email', async () => {
    profile = { sub: 'google-sub-attacker', email: 'victim@company.com', email_verified: false, name: 'Attacker' };
    const { state, cookie } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, cookie);
    expect(res.headers.location).toContain('error=google_email_unverified');
    expect(userRepo.findByEmail('victim@company.com')).toBeNull();
  });

  it('callback rejects a state that does not match the cookie', async () => {
    profile = { sub: 'google-sub-new', email: 'new@gmail.com', email_verified: true, name: 'New Person' };
    const { state } = await startFlow();
    const res = await request(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`, 'burflow_google_state=forged');
    expect(res.headers.location).toContain('error=google_state_mismatch');
  });

  it('repeat Google sign-in with the same sub creates no duplicate user or workspace', async () => {
    profile = { sub: 'google-sub-repeat', email: 'repeat@gmail.com', email_verified: true, name: 'Repeat' };
    const first = await googleCallback();
    expect(first.headers.location).toContain('/auth/google/callback#');
    const user = userRepo.findByEmail('repeat@gmail.com')!;
    const second = await googleCallback();
    expect(second.headers.location).toContain('/auth/google/callback#');
    expect(userRepo.findByEmail('repeat@gmail.com')!.id).toBe(user.id);
    expect(tenantRepo.findByOwner(user.id)).toHaveLength(1);
  });

  it('same email with a different Google sub must not silently link', async () => {
    const existing = userRepo.create({ email: 'bound@company.com', password: 'password123', name: 'Bound' });
    userRepo.update(existing.id, { emailVerified: true, googleSub: 'google-sub-original' });
    profile = { sub: 'google-sub-different', email: 'bound@company.com', email_verified: true, name: 'Impostor' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('error=google_account_mismatch');
    expect(res.headers.location).not.toContain('token=');
    expect(userRepo.findByEmail('bound@company.com')!.googleSub).toBe('google-sub-original');
  });

  it('sub bound to one account with the email of another is a conflict, not a merge', async () => {
    const a = userRepo.create({ email: 'a@company.com', password: 'password123', name: 'A' });
    userRepo.update(a.id, { emailVerified: true, googleSub: 'google-sub-a' });
    userRepo.create({ email: 'b@company.com', password: 'password123', name: 'B' });
    profile = { sub: 'google-sub-a', email: 'b@company.com', email_verified: true, name: 'A' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('error=google_account_conflict');
    expect(res.headers.location).not.toContain('token=');
  });

  it('bound sub signs in even after the Google email changed, without rewriting the stored email', async () => {
    const existing = userRepo.create({ email: 'old@company.com', password: 'password123', name: 'Moved' });
    const tenant = tenantRepo.create({ name: 'Moved Co', ownerId: existing.id });
    userRepo.update(existing.id, { emailVerified: true, googleSub: 'google-sub-moved' });
    profile = { sub: 'google-sub-moved', email: 'new-address@gmail.com', email_verified: true, name: 'Moved' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('/auth/google/callback#');
    expect(userRepo.findByEmail('old@company.com')!.id).toBe(existing.id);
    expect(userRepo.findByEmail('new-address@gmail.com')).toBeNull();
    expect(tenantRepo.findByOwner(existing.id).map((t) => t.id)).toEqual([tenant.id]);
  });

  it('callback rejects a profile without a Google sub', async () => {
    profile = { email: 'nosub@gmail.com', email_verified: true, name: 'No Sub' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('error=google_profile_failed');
    expect(userRepo.findByEmail('nosub@gmail.com')).toBeNull();
  });

  it('linking to a verified account keeps its password and sessions', async () => {
    const existing = userRepo.create({ email: 'verified@company.com', password: 'keep-this-password', name: 'Verified' });
    userRepo.update(existing.id, { emailVerified: true });
    tenantRepo.create({ name: 'Verified Co', ownerId: existing.id });
    const before = userRepo.findByEmail('verified@company.com')!;
    profile = { sub: 'google-sub-verified', email: 'verified@company.com', email_verified: true, name: 'Verified' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('/auth/google/callback#');
    const after = userRepo.findByEmail('verified@company.com')!;
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(comparePassword('keep-this-password', after.passwordHash)).toBe(true);
    expect(after.tokenVersion).toBe(before.tokenVersion);
  });

  it('unverified link revokes refresh sessions AND outstanding access JWTs', async () => {
    const squatter = userRepo.create({ email: 'hijack@company.com', password: 'attacker-chosen-1', name: 'Squatter' });
    tenantRepo.create({ name: 'Hijack Co', ownerId: squatter.id });
    // Attacker session issued before the real owner links via Google.
    const attackerToken = generateToken({ sub: squatter.id, email: squatter.email, name: squatter.name, tv: squatter.tokenVersion }, JWT_SECRET);
    refreshTokenRepo.create(squatter.id, 'attacker-refresh-token', new Date(Date.now() + 86400000).toISOString());
    const meBefore = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${attackerToken}` } });
    expect(meBefore.status).toBe(200);

    profile = { sub: 'google-sub-hijack', email: 'hijack@company.com', email_verified: true, name: 'Real Owner' };
    const res = await googleCallback();
    expect(res.headers.location).toContain('/auth/google/callback#');

    const meAfter = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${attackerToken}` } });
    expect(meAfter.status).toBe(401);
    const refresh = await request('/api/auth/refresh', undefined, { method: 'POST', body: { refreshToken: 'attacker-refresh-token' } });
    expect(refresh.status).toBe(401);
    // The Google-issued session at the new token version works.
    const ownerToken = fragmentToken(res.headers.location as string);
    const meOwner = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${ownerToken}` } });
    expect(meOwner.status).toBe(200);
    expect(meOwner.body.user.email).toBe('hijack@company.com');
  }, 30000);
});

describe('access JWT revocation on password rotation', () => {
  it('password change kills the old access token and returns a working fresh session', async () => {
    const user = userRepo.create({ email: 'rotate@company.com', password: 'old-password-1', name: 'Rotate' });
    userRepo.update(user.id, { emailVerified: true });
    tenantRepo.create({ name: 'Rotate Co', ownerId: user.id });
    const login = await request('/api/auth/login', undefined, { method: 'POST', body: { email: 'rotate@company.com', password: 'old-password-1' } });
    expect(login.status).toBe(200);
    const oldToken = login.body.token;

    const change = await request('/api/auth/password', undefined, {
      method: 'PUT', headers: { Authorization: `Bearer ${oldToken}` },
      body: { currentPassword: 'old-password-1', newPassword: 'new-password-2' },
    });
    expect(change.status).toBe(200);
    expect(change.body.token).toBeTruthy();

    const meOld = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${oldToken}` } });
    expect(meOld.status).toBe(401);
    const meNew = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${change.body.token}` } });
    expect(meNew.status).toBe(200);
    const refreshOld = await request('/api/auth/refresh', undefined, { method: 'POST', body: { refreshToken: login.body.refreshToken } });
    expect(refreshOld.status).toBe(401);
  }, 30000);

  it('password reset kills outstanding access tokens', async () => {
    const user = userRepo.create({ email: 'reset@company.com', password: 'old-password-1', name: 'Reset' });
    userRepo.update(user.id, { emailVerified: true, resetToken: 'raw-reset-token', resetTokenExpiry: new Date(Date.now() + 3600000).toISOString() });
    tenantRepo.create({ name: 'Reset Co', ownerId: user.id });
    const token = generateToken({ sub: user.id, email: user.email, name: user.name, tv: user.tokenVersion }, JWT_SECRET);
    const reset = await request('/api/auth/reset-password', undefined, { method: 'POST', body: { token: 'raw-reset-token', password: 'brand-new-password' } });
    expect(reset.status).toBe(200);
    const me = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
  }, 30000);

  it('logout kills the access token, not just the refresh token', async () => {
    const user = userRepo.create({ email: 'logout@company.com', password: 'password-123', name: 'Logout' });
    userRepo.update(user.id, { emailVerified: true });
    tenantRepo.create({ name: 'Logout Co', ownerId: user.id });
    const login = await request('/api/auth/login', undefined, { method: 'POST', body: { email: 'logout@company.com', password: 'password-123' } });
    const out = await request('/api/auth/logout', undefined, { method: 'POST', headers: { Authorization: `Bearer ${login.body.token}` }, body: {} });
    expect(out.status).toBe(200);
    const me = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${login.body.token}` } });
    expect(me.status).toBe(401);
  }, 30000);
});

describe('multi-workspace primary selection (WagBreeze/Dantal 2027-01-01)', () => {
  it('Google sign-in lands in the paid established workspace, not a newer free one, and rescope can switch', async () => {
    const owner = userRepo.create({ email: 'multi@company.com', password: 'password123', name: 'Multi' });
    userRepo.update(owner.id, { emailVerified: true });
    const main = tenantRepo.create({ name: 'Main Store', ownerId: owner.id });
    tenantRepo.update(main.id, { plan: 'advanced', subscriptionStatus: 'active' } as any);
    const side = tenantRepo.create({ name: 'Side Test', ownerId: owner.id });
    profile = { sub: 'google-sub-multi', email: 'multi@company.com', email_verified: true, name: 'Multi' };
    const res = await googleCallback();
    expect(res.status).toBe(302);
    const token = fragmentToken(res.headers.location as string);
    const me = await request('/api/auth/me', undefined, { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    // Both workspaces still exist (no merge/delete) and are listed.
    expect(me.body.tenants.map((t: any) => t.id).sort()).toEqual([main.id, side.id].sort());
    expect(me.body.currentTenantId).toBe(main.id);
    // Switcher path: rescope to the other owned workspace and back.
    const switched = await request('/api/auth/rescope', undefined, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: { tenantId: side.id },
    });
    expect(switched.status).toBe(200);
    expect(switched.body.tenant.id).toBe(side.id);
    const back = await request('/api/auth/rescope', undefined, {
      method: 'POST', headers: { Authorization: `Bearer ${switched.body.token}` }, body: { tenantId: main.id },
    });
    expect(back.status).toBe(200);
    expect(back.body.tenant.id).toBe(main.id);
    // Password login agrees on the primary workspace.
    const login = await request('/api/auth/login', undefined, { method: 'POST', body: { email: 'multi@company.com', password: 'password123' } });
    expect(login.status).toBe(200);
    expect(login.body.tenant.id).toBe(main.id);
  }, 30000);
});
