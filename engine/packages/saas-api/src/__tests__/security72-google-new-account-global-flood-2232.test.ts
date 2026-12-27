/**
 * Security72 (supervisor Team 6, 2026-12-26 22:32 PKT): the Google
 * OAuth callback created brand-new accounts bounded only per source
 * IP (30/15min on /api/auth/google in index.ts), so rotating IPs with
 * many real Google accounts drove unbounded account creation — the
 * same class security71 capped for email signup, left open on the
 * Google channel. Each accepted new Google account burns a bcrypt
 * hash (userRepo.create hashes a random password that is then
 * replaced by the unusable sentinel) plus user + tenant +
 * widget-config + signup-event + refresh-token rows and two outbound
 * Google API calls.
 * Fix: new-account creation on BOTH channels consumes one shared
 * global account-creation bucket (120/15min, the security71 ceiling),
 * so alternating email signup and Google sign-in cannot double it.
 * The bucket is consumed inside the callback only after Google has
 * verified the profile AND identity resolution found no existing
 * account: junk callbacks (bad state/code) never consume it, and an
 * existing Google user signing in during a flood is never locked
 * out — a naive global middleware cap on /google/callback would have
 * let 120 junk GETs from rotating IPs lock out every Google login.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createAuthRoutes } from '../routes/auth';
import { createRateLimit, signupGlobalRateLimit } from '../middleware/rate-limit';
import * as rateLimitModule from '../middleware/rate-limit';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

const JWT_SECRET = 'security72-test-secret';
const CAP =
  (rateLimitModule as any).SIGNUP_GLOBAL_MAX_PER_15MIN ?? 120;

let server: http.Server;
let port = 0;
let ipCounter = 0;
let usersCreated = 0;

const usersByEmail = new Map<string, any>();
const usersBySub = new Map<string, any>();
const tenantsByOwner = new Map<string, any[]>();

function nextIp(): string {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

function request(
  path: string,
  opts: { cookie?: string; method?: string; body?: any } = {},
): Promise<{ status: number; location: string; cookie: string }> {
  const payload = opts.body ? JSON.stringify(opts.body) : undefined;
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: opts.method || 'GET',
        headers: {
          // Rotating source IPs: the per-IP limiter must not be the bound.
          'X-Forwarded-For': nextIp(),
          ...(opts.cookie ? { Cookie: opts.cookie } : {}),
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {}),
        },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({
          status: res.statusCode || 0,
          location: String(res.headers.location || ''),
          cookie: ((res.headers['set-cookie'] || [])[0] || '').split(';')[0],
        }));
      },
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

/** Full Google flow for synthetic identity `i` (code carries the id). */
async function googleFlow(i: number): Promise<string> {
  const start = await request('/api/auth/google?next=/dashboard');
  const state = new URL(start.location).searchParams.get('state')!;
  const cb = await request(
    `/api/auth/google/callback?code=code-${i}&state=${encodeURIComponent(state)}`,
    { cookie: start.cookie },
  );
  return cb.location;
}

beforeAll(async () => {
  setEmailProvider({ send: async () => true } as any);
  const userRepo = {
    findByEmail: (email: string) => usersByEmail.get(email.trim().toLowerCase()) || null,
    findByGoogleSub: (sub: string) => usersBySub.get(sub) || null,
    create: (input: any) => {
      usersCreated += 1;
      const user = {
        id: `00000000-0000-4000-8000-${String(usersCreated).padStart(12, '0')}`,
        email: input.email.trim().toLowerCase(), name: input.name,
        emailVerified: false, tokenVersion: 0, googleSub: undefined as string | undefined,
        avatarUrl: undefined as string | undefined,
      };
      usersByEmail.set(user.email, user);
      return user;
    },
    update: (id: string, patch: any) => {
      const user = [...usersByEmail.values()].find((u) => u.id === id);
      if (!user) return null;
      Object.assign(user, patch);
      if (user.googleSub) usersBySub.set(user.googleSub, user);
      return user;
    },
    incrementTokenVersion: (id: string) => {
      const user = [...usersByEmail.values()].find((u) => u.id === id);
      if (user) user.tokenVersion += 1;
      return user || null;
    },
  };
  const tenantRepo = {
    create: (input: any) => {
      const tenant = { id: `tenant-${input.ownerId}`, name: input.name, ownerId: input.ownerId, slug: 't', plan: 'free' };
      tenantsByOwner.set(input.ownerId, [tenant]);
      return tenant;
    },
    createIdempotent: (input: any) => {
      const existing = tenantsByOwner.get(input.ownerId)?.[0];
      if (existing) return { tenant: existing, created: false };
      const tenant = { id: input.id, name: input.name, ownerId: input.ownerId, slug: 't', plan: 'free' };
      tenantsByOwner.set(input.ownerId, [tenant]);
      return { tenant, created: true };
    },
    findByOwner: (ownerId: string) => tenantsByOwner.get(ownerId) || [],
    findByMember: () => [],
    roleForUser: () => 'owner',
  };
  const refreshTokenRepo = { create: () => ({}), revokeAllForUser: () => {} };
  const widgetConfigRepo = { upsert: () => ({}) };
  const signupEventRepo = { create: () => ({}) };

  // Synthetic Google: token endpoint echoes the code's identity id,
  // userinfo returns that identity's verified profile.
  const fakeFetch = async (url: string, init?: any) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      const code = new URLSearchParams(String(init?.body || '')).get('code') || '';
      return { ok: true, json: async () => ({ access_token: `tok-${code.replace('code-', '')}` }) };
    }
    const i = String(init?.headers?.Authorization || '').replace('Bearer tok-', '');
    return {
      ok: true,
      json: async () => ({
        sub: `google-sub-${i}`, email: `flood-${i}@sec72.test`,
        email_verified: true, name: 'Sec72 Founder',
      }),
    };
  };

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  // Mirror index.ts mounts: per-IP Google cap + shared signup ceiling.
  app.use('/api/auth/google', createRateLimit({ windowMs: 900000, max: 30 }));
  app.use('/api/auth/signup', signupGlobalRateLimit);
  app.use('/api/auth/register', signupGlobalRateLimit);
  app.use('/api/auth', createAuthRoutes(
    userRepo as any, tenantRepo as any, refreshTokenRepo as any, JWT_SECRET,
    widgetConfigRepo as any, undefined, signupEventRepo as any,
    {
      clientId: 'test-client-id', clientSecret: 'test-client-secret',
      redirectUri: 'https://bur-flow.vercel.app/api/auth/google/callback',
      appUrl: 'https://bur-flow.vercel.app', fetchFn: fakeFetch as any,
    },
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  setEmailProvider(new ConsoleEmailProvider());
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security72 google new-account global flood ceiling', () => {
  it('junk callbacks do not consume the ceiling (no cheap Google-login lockout)', async () => {
    for (let i = 0; i < CAP + 30; i += 1) {
      const res = await request(
        '/api/auth/google/callback?code=junk&state=forged',
        { cookie: 'burflow_google_state=forged' },
      );
      expect(res.location).toContain('error=google_state_mismatch');
    }
    expect(usersCreated).toBe(0);
  });

  it('caps rotating-IP new Google accounts at the shared ceiling', async () => {
    const locations: string[] = [];
    for (let i = 0; i < CAP + 5; i += 1) locations.push(await googleFlow(i));
    expect(locations.filter((l) => l.includes('/auth/google/callback#'))).toHaveLength(CAP);
    expect(locations.filter((l) => l.includes('error=google_signup_rate_limited'))).toHaveLength(5);
    expect(usersCreated).toBe(CAP);
  });

  it('does not lock existing Google users out after the flood', async () => {
    const location = await googleFlow(0);
    expect(location).toContain('/auth/google/callback#');
    expect(usersCreated).toBe(CAP);
  });

  it('alternating channels cannot double the ceiling: email signup is capped too', async () => {
    const res = await request('/api/auth/signup', {
      method: 'POST',
      body: { email: 'late@sec72.test', password: 'password123', name: 'Late Founder' },
    });
    expect(res.status).toBe(429);
    expect(usersCreated).toBe(CAP);
  });
});
